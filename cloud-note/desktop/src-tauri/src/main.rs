// 클라우드 노트 PC판. 화면은 ../../app 의 웹 코드이고, 여기서는 웹 화면이 직접 못 하는
// 두 가지(SFTP 접속, 브라우저 제약 없는 HTTPS 요청)만 대신해 준다.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::Path;
use std::time::Duration;

// 앱이 실제로 쓰는 서비스에만 요청을 보낸다.
const ALLOWED_HOSTS: [&str; 3] = ["www.googleapis.com", "oauth2.googleapis.com", "api.notion.com"];
const MAX_BODY: u64 = 64 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HttpReq {
    method: String,
    url: String,
    #[serde(default)]
    headers: HashMap<String, String>,
    body: Option<String>,
    body_b64: Option<String>,
}

#[derive(Serialize)]
struct HttpRes {
    status: u16,
    body: String,
}

#[tauri::command(async)]
fn http(req: HttpReq) -> Result<HttpRes, String> {
    let url = tauri::Url::parse(&req.url).map_err(|e| e.to_string())?;
    if url.scheme() != "https" || !ALLOWED_HOSTS.contains(&url.host_str().unwrap_or("")) {
        return Err("허용하지 않은 주소입니다.".into());
    }
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(90)).try_proxy_from_env(true).build();
    let mut r = agent.request(&req.method, &req.url);
    for (k, v) in &req.headers {
        r = r.set(k, v);
    }
    let sent = if let Some(b64) = &req.body_b64 {
        let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|e| e.to_string())?;
        r.send_bytes(&bytes)
    } else if let Some(body) = &req.body {
        r.send_bytes(body.as_bytes())
    } else {
        r.call()
    };
    let resp = match sent {
        Ok(r) | Err(ureq::Error::Status(_, r)) => r,
        Err(e) => return Err(format!("네트워크 오류: {e}")),
    };
    let status = resp.status();
    let mut buf = Vec::new();
    resp.into_reader().take(MAX_BODY).read_to_end(&mut buf).map_err(|e| e.to_string())?;
    Ok(HttpRes { status, body: String::from_utf8_lossy(&buf).into_owned() })
}

#[derive(Deserialize)]
struct SftpOp {
    op: String,
    name: Option<String>,
    data: Option<String>,
}

#[derive(Deserialize)]
struct SftpReq {
    host: String,
    port: Option<u16>,
    user: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    key: String,
    #[serde(default)]
    fingerprint: String,
    dir: String,
    ops: Vec<SftpOp>,
}

#[derive(Serialize)]
struct FileInfo {
    name: String,
    mtime: u64,
    size: u64,
}

#[derive(Serialize, Default)]
struct SftpItem {
    #[serde(skip_serializing_if = "Option::is_none")]
    files: Option<Vec<FileInfo>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mtime: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    size: Option<u64>,
}

#[derive(Serialize)]
struct SftpRes {
    fingerprint: String,
    results: Vec<SftpItem>,
}

fn safe_name(name: &Option<String>) -> Result<&str, String> {
    match name.as_deref() {
        Some(n) if !n.is_empty() && !n.starts_with('.') && n.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) => Ok(n),
        _ => Err("파일 이름이 올바르지 않습니다.".into()),
    }
}

// 한 번 접속해서 여러 작업(list/get/put/del)을 차례로 처리한다.
#[tauri::command(async)]
fn sftp(req: SftpReq) -> Result<SftpRes, String> {
    let e = |what: &str, err: &dyn std::fmt::Display| format!("{what}: {err}");
    let addr = (req.host.as_str(), req.port.unwrap_or(22))
        .to_socket_addrs()
        .ok()
        .and_then(|mut a| a.next())
        .ok_or("서버 주소를 찾지 못했습니다.")?;
    let tcp = TcpStream::connect_timeout(&addr, Duration::from_secs(15)).map_err(|x| e("서버에 연결하지 못했습니다", &x))?;
    let mut sess = ssh2::Session::new().map_err(|x| x.to_string())?;
    sess.set_timeout(30_000);
    sess.set_tcp_stream(tcp);
    sess.handshake().map_err(|x| e("SSH 연결 실패", &x))?;

    // 서버 호스트 키 지문. 처음에는 기억만 하고, 그다음부터 달라지면 비밀번호를 보내기 전에 끊는다.
    let fingerprint: String = sess
        .host_key_hash(ssh2::HashType::Sha256)
        .ok_or("서버 호스트 키를 읽지 못했습니다.")?
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if !req.fingerprint.is_empty() && req.fingerprint != fingerprint {
        return Err("FINGERPRINT_MISMATCH: 서버 호스트 키가 지난번과 다릅니다. 설정에서 연결 테스트로 확인해 주세요.".into());
    }
    if req.key.trim().is_empty() {
        sess.userauth_password(&req.user, &req.password)
    } else {
        let pass = if req.password.is_empty() { None } else { Some(req.password.as_str()) };
        sess.userauth_pubkey_memory(&req.user, None, req.key.trim(), pass)
    }
    .map_err(|x| e("로그인 실패", &x))?;
    let sftp = sess.sftp().map_err(|x| e("SFTP를 열지 못했습니다", &x))?;

    // 서버 폴더가 없으면 만든다 (이미 있으면 실패하지만 무시).
    let dir = req.dir.trim_end_matches('/').to_string();
    let mut cur = String::new();
    for (i, part) in dir.split('/').enumerate() {
        if i > 0 {
            cur.push('/');
        }
        cur.push_str(part);
        if !part.is_empty() && part != "." && part != "~" {
            let _ = sftp.mkdir(Path::new(&cur), 0o755);
        }
    }
    let path = |name: &str| format!("{dir}/{name}");

    let mut results = Vec::with_capacity(req.ops.len());
    for op in &req.ops {
        let mut item = SftpItem::default();
        match op.op.as_str() {
            "list" => {
                let entries = sftp.readdir(Path::new(&dir)).map_err(|x| e("폴더를 읽지 못했습니다", &x))?;
                item.files = Some(
                    entries
                        .into_iter()
                        .filter(|(_, st)| st.is_file())
                        .filter_map(|(p, st)| {
                            Some(FileInfo { name: p.file_name()?.to_str()?.to_string(), mtime: st.mtime.unwrap_or(0), size: st.size.unwrap_or(0) })
                        })
                        .collect(),
                );
            }
            "get" => {
                let mut s = String::new();
                let mut f = sftp.open(Path::new(&path(safe_name(&op.name)?))).map_err(|x| e("파일을 받지 못했습니다", &x))?;
                f.read_to_string(&mut s).map_err(|x| e("파일을 받지 못했습니다", &x))?;
                item.data = Some(s);
            }
            "put" => {
                let p = path(safe_name(&op.name)?);
                let data = op.data.as_deref().unwrap_or("");
                let mut f = sftp.create(Path::new(&p)).map_err(|x| e("파일을 올리지 못했습니다", &x))?;
                f.write_all(data.as_bytes()).map_err(|x| e("파일을 올리지 못했습니다", &x))?;
                drop(f);
                let st = sftp.stat(Path::new(&p)).map_err(|x| e("올린 파일을 확인하지 못했습니다", &x))?;
                item.mtime = Some(st.mtime.unwrap_or(0));
                item.size = Some(st.size.unwrap_or(0));
            }
            "del" => {
                let _ = sftp.unlink(Path::new(&path(safe_name(&op.name)?)));
            }
            other => return Err(format!("알 수 없는 작업: {other}")),
        }
        results.push(item);
    }
    Ok(SftpRes { fingerprint, results })
}

// 기본 브라우저로 주소를 연다 (Google 로그인 코드 입력, Notion 페이지 보기).
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let parsed = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
    if parsed.scheme() != "https" {
        return Err("https 주소만 열 수 있습니다.".into());
    }
    let mut cmd;
    #[cfg(target_os = "windows")]
    {
        cmd = std::process::Command::new("rundll32");
        cmd.args(["url.dll,FileProtocolHandler", parsed.as_str()]);
    }
    #[cfg(target_os = "macos")]
    {
        cmd = std::process::Command::new("open");
        cmd.arg(parsed.as_str());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        cmd = std::process::Command::new("xdg-open");
        cmd.arg(parsed.as_str());
    }
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![http, sftp, open_url])
        .run(tauri::generate_context!())
        .expect("앱을 시작하지 못했습니다");
}

#[cfg(test)]
mod tests {
    use super::*;

    // 실제 SSH 서버가 필요하다. 예: SFTP_TEST=127.0.0.1:2222:user:password cargo test
    #[test]
    fn sftp_roundtrip() {
        let Ok(spec) = std::env::var("SFTP_TEST") else { return };
        let v: Vec<&str> = spec.splitn(4, ':').collect();
        let key = std::env::var("SFTP_TEST_KEY").unwrap_or_default();
        let run = |fingerprint: &str, ops: Vec<SftpOp>| {
            sftp(SftpReq { host: v[0].into(), port: v[1].parse().ok(), user: v[2].into(), password: v[3].into(), key: key.clone(), fingerprint: fingerprint.into(), dir: "cloudnote-test/sub".into(), ops })
        };
        let op = |op: &str, name: Option<&str>, data: Option<&str>| SftpOp { op: op.into(), name: name.map(Into::into), data: data.map(Into::into) };
        let body = "{\"title\":\"한글 노트\"}";
        let r = run("", vec![op("put", Some("a1.json"), Some(body)), op("list", None, None), op("get", Some("a1.json"), None)]).unwrap();
        assert_eq!(r.fingerprint.len(), 64);
        assert_eq!(r.results[0].size, Some(body.len() as u64));
        assert!(r.results[1].files.as_ref().unwrap().iter().any(|f| f.name == "a1.json" && f.size == body.len() as u64));
        assert_eq!(r.results[2].data.as_deref(), Some(body));
        // 짧게 덮어쓰면 예전 내용이 남지 않아야 한다.
        let r2 = run(&r.fingerprint, vec![op("put", Some("a1.json"), Some("{}")), op("get", Some("a1.json"), None), op("del", Some("a1.json"), None), op("list", None, None)]).unwrap();
        assert_eq!(r2.results[1].data.as_deref(), Some("{}"));
        assert!(r2.results[3].files.as_ref().unwrap().is_empty());
        assert!(run("deadbeef", vec![]).err().unwrap().starts_with("FINGERPRINT_MISMATCH"));
        assert!(run("", vec![op("get", Some("../etc/passwd"), None)]).is_err());
    }

    // 인터넷이 필요하다. 예: HTTP_TEST=1 cargo test
    #[test]
    fn http_reaches_google() {
        if std::env::var("HTTP_TEST").is_err() {
            return;
        }
        let headers = HashMap::from([("Content-Type".to_string(), "application/x-www-form-urlencoded".to_string())]);
        let r = http(HttpReq { method: "POST".into(), url: "https://oauth2.googleapis.com/device/code".into(), headers, body: Some("client_id=x&scope=email".into()), body_b64: None }).unwrap();
        assert!(r.status >= 400 && r.body.contains("error"), "{} {}", r.status, r.body);
    }

    #[test]
    fn http_rejects_other_hosts() {
        let r = http(HttpReq { method: "GET".into(), url: "https://example.com/".into(), headers: HashMap::new(), body: None, body_b64: None });
        assert!(r.is_err());
    }
}
