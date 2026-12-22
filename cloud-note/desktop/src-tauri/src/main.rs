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
    let host = url.host_str().unwrap_or("");
    // AI 중계 서버는 내 도메인의 서브도메인에 둔다(예: api.sonic.pe.kr).
    if url.scheme() != "https" || !(ALLOWED_HOSTS.contains(&host) || host.ends_with(".sonic.pe.kr")) {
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

// 내보낸 그림·첨부 파일을 다운로드 폴더에 저장하고 그 경로를 돌려준다.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoogleLoginReq {
    client_id: String,
    scope: String,
    challenge: String,
    state: String,
}

/// Google 로그인: 기본 브라우저에서 계정을 고르면 이 PC의 임시 주소(127.0.0.1)로 승인 코드가 돌아온다.
/// 코드를 토큰으로 바꾸는 일은 화면 쪽이 한다. 3분 안에 끝나지 않으면 그만둔다.
#[tauri::command(async)]
fn google_login(req: GoogleLoginReq) -> Result<serde_json::Value, String> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let redirect = format!("http://127.0.0.1:{}", listener.local_addr().map_err(|e| e.to_string())?.port());
    let mut url = tauri::Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap();
    url.query_pairs_mut()
        .append_pair("client_id", &req.client_id)
        .append_pair("redirect_uri", &redirect)
        .append_pair("response_type", "code")
        .append_pair("scope", &req.scope)
        .append_pair("code_challenge", &req.challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("state", &req.state)
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent");
    open_url(url.into())?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let until = std::time::Instant::now() + Duration::from_secs(180);
    loop {
        if std::time::Instant::now() > until {
            return Err("시간이 지나 로그인을 그만뒀습니다. 다시 시도하세요.".into());
        }
        let mut stream = match listener.accept() {
            Ok((s, _)) => s,
            Err(_) => {
                std::thread::sleep(Duration::from_millis(150));
                continue;
            }
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut buf = [0u8; 8192];
        let n = stream.read(&mut buf).unwrap_or(0);
        let head = String::from_utf8_lossy(&buf[..n]);
        let path = head.split_whitespace().nth(1).unwrap_or("/");
        let q: HashMap<String, String> = tauri::Url::parse(&format!("http://127.0.0.1{path}"))
            .map(|u| u.query_pairs().into_owned().collect())
            .unwrap_or_default();
        let result = if q.get("state") != Some(&req.state) {
            None // 파비콘 요청이나 다른 프로그램의 접속은 건너뛴다.
        } else if let Some(code) = q.get("code") {
            Some(Ok(serde_json::json!({ "code": code, "redirectUri": redirect })))
        } else {
            Some(Err(match q.get("error").map(String::as_str) {
                Some("access_denied") => "Google 로그인 화면에서 취소했습니다.".to_string(),
                Some(e) => format!("Google 로그인 실패: {e}"),
                None => "Google 로그인 실패".to_string(),
            }))
        };
        let text = match &result {
            Some(Ok(_)) => "연결했습니다. 이 창을 닫고 클라우드 노트로 돌아가세요.",
            Some(Err(_)) => "연결하지 못했습니다. 클라우드 노트에서 다시 시도하세요.",
            None => "",
        };
        let body = format!("<!doctype html><meta charset=utf-8><title>클라우드 노트</title><body style=\"font-family:sans-serif;padding:48px;text-align:center\"><h2>{text}</h2>");
        let status = if result.is_some() { "200 OK" } else { "404 Not Found" };
        let _ = write!(stream, "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        let _ = stream.flush();
        if let Some(r) = result {
            return r;
        }
    }
}

#[derive(Deserialize)]
struct InkReq {
    lang: String,
    lines: Vec<Vec<Vec<f32>>>,
}

/// 손글씨를 글자로 읽는다. Windows에 설치된 필기 인식기를 쓴다 (언어 팩에 들어 있다).
#[cfg(windows)]
mod hand {
    use windows::core::Result;
    use windows::Foundation::Point;
    use windows::UI::Input::Inking::{InkRecognitionTarget, InkRecognizer, InkRecognizerContainer, InkStrokeBuilder, InkStrokeContainer};
    use windows_collections::IIterable;

    // 인식기 이름은 Windows 표시 언어로 나온다. 언어를 가리키는 낱말이 들어 있는 것을 고른다.
    fn words(lang: &str) -> &'static [&'static str] {
        match lang {
            "ko" => &["한국어", "korean", "韓国語", "韩语", "朝鲜语"],
            "ja" => &["일본어", "japanese", "日本語", "日语"],
            "zh" => &["중국어", "chinese", "中国語", "中文"],
            _ => &["영어", "english", "英語", "英语"],
        }
    }
    pub fn find(container: &InkRecognizerContainer, lang: &str) -> Result<Option<InkRecognizer>> {
        for r in container.GetRecognizers()? {
            let name = r.Name()?.to_string().to_lowercase();
            if words(lang).iter().any(|w| name.contains(w)) {
                return Ok(Some(r));
            }
        }
        Ok(None)
    }
    pub fn ready(lang: &str) -> bool {
        InkRecognizerContainer::new().and_then(|c| find(&c, lang)).map(|r| r.is_some()).unwrap_or(false)
    }
    pub fn recognize(lang: &str, lines: &[Vec<Vec<f32>>]) -> Result<Vec<String>> {
        let container = InkRecognizerContainer::new()?;
        match find(&container, lang)? {
            Some(r) => container.SetDefaultRecognizer(&r)?,
            None => return Err(windows::core::Error::new(windows::core::HRESULT(-2147467259), "NO_RECOGNIZER")),
        }
        let builder = InkStrokeBuilder::new()?;
        let mut out = Vec::new();
        for line in lines {
            let strokes = InkStrokeContainer::new()?;
            for s in line {
                let pts: Vec<Point> = s.chunks_exact(2).map(|p| Point { X: p[0], Y: p[1] }).collect();
                if pts.is_empty() {
                    continue;
                }
                strokes.AddStroke(&builder.CreateStroke(&IIterable::<Point>::from(pts))?)?;
            }
            let results = container.RecognizeAsync(&strokes, InkRecognitionTarget::All)?.join()?;
            let mut words = Vec::new();
            for r in results {
                if let Some(first) = r.GetTextCandidates()?.into_iter().next() {
                    words.push(first.to_string());
                }
            }
            out.push(words.join(if matches!(lang, "ja" | "zh") { "" } else { " " }));
        }
        Ok(out)
    }
}

#[tauri::command(async)]
fn ink_ready(lang: String) -> bool {
    #[cfg(windows)]
    return hand::ready(&lang);
    #[cfg(not(windows))]
    {
        let _ = lang;
        false
    }
}

#[tauri::command(async)]
fn ink_recognize(req: InkReq) -> Result<Vec<String>, String> {
    #[cfg(windows)]
    return hand::recognize(&req.lang, &req.lines).map_err(|e| {
        if e.message().contains("NO_RECOGNIZER") {
            "이 PC에 해당 언어의 필기 인식기가 없습니다. Windows 설정 > 시간 및 언어 > 언어에서 그 언어의 '필기' 기능을 설치하세요.".to_string()
        } else {
            format!("손글씨를 읽지 못했습니다: {}", e.message())
        }
    });
    #[cfg(not(windows))]
    {
        let _ = (&req.lang, &req.lines);
        Err("이 운영체제에서는 손글씨 인식을 쓸 수 없습니다.".into())
    }
}

// 접속 암호 같은 비밀값을 Windows 계정에 묶어 암호화한다(DPAPI). 다른 계정이나 다른 PC에서는 풀 수 없다.
#[cfg(windows)]
fn dpapi(data: &[u8], protect: bool) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB};
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let mut out = CRYPT_INTEGER_BLOB::default();
    unsafe {
        if protect {
            CryptProtectData(&input, windows::core::PCWSTR::null(), None, None, None, 0, &mut out)
        } else {
            CryptUnprotectData(&input, None, None, None, None, 0, &mut out)
        }
        .map_err(|_| "이 PC에서 암호를 풀 수 없습니다. 설정에서 접속 암호를 다시 넣어 주세요.".to_string())?;
        let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(out.pbData as *mut core::ffi::c_void)));
        Ok(v)
    }
}

#[tauri::command]
fn secret_seal(text: String) -> Result<String, String> {
    #[cfg(windows)]
    return Ok(base64::engine::general_purpose::STANDARD.encode(dpapi(text.as_bytes(), true)?));
    #[cfg(not(windows))]
    {
        let _ = text;
        Err("이 운영체제에서는 암호화 저장을 쓸 수 없습니다.".into())
    }
}

#[tauri::command]
fn secret_open(data: String) -> Result<String, String> {
    #[cfg(windows)]
    {
        let raw = base64::engine::general_purpose::STANDARD.decode(data.trim()).map_err(|e| e.to_string())?;
        return String::from_utf8(dpapi(&raw, false)?).map_err(|e| e.to_string());
    }
    #[cfg(not(windows))]
    {
        let _ = data;
        Err("이 운영체제에서는 암호화 저장을 쓸 수 없습니다.".into())
    }
}

#[tauri::command(async)]
fn save_file(app: tauri::AppHandle, name: String, b64: String) -> Result<String, String> {
    use tauri::Manager;
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64.trim()).map_err(|e| e.to_string())?;
    // 폴더를 벗어나거나 Windows에서 못 쓰는 글자는 바꾼다.
    let clean: String = name.chars().map(|c| if c.is_control() || "\\/:*?\"<>|".contains(c) { '_' } else { c }).collect();
    let clean = clean.trim().trim_start_matches('.').to_string();
    let clean = if clean.is_empty() { "cloudnote".to_string() } else { clean };
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let (stem, ext) = match clean.rfind('.') {
        Some(i) if i > 0 => (clean[..i].to_string(), clean[i..].to_string()),
        _ => (clean.clone(), String::new()),
    };
    let mut path = dir.join(&clean);
    let mut n = 1;
    while path.exists() {
        n += 1;
        path = dir.join(format!("{stem} ({n}){ext}"));
    }
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

// ---------- 오류 접수용 기기 키 ----------
// 키 쌍은 Windows 키 저장소(CNG, 이 계정)에 내보낼 수 없게 만든다. 화면 쪽(fix.js)이 등록 요청서와 신고를 만들고,
// 여기서는 공개키를 알려 주고 서명만 한다.
#[cfg(windows)]
mod fixkey {
    use windows::core::{w, PCWSTR};
    use windows::Win32::Security::Cryptography::*;

    const NAME: PCWSTR = w!("SparkFix-cloudnote-pc");

    pub struct Key(NCRYPT_KEY_HANDLE);
    impl Drop for Key {
        fn drop(&mut self) {
            unsafe {
                let _ = NCryptFreeObject(NCRYPT_HANDLE(self.0 .0));
            }
        }
    }

    // 키를 연다. 없으면 create 일 때 새로 만든다(내보내기 정책을 주지 않으면 꺼낼 수 없는 키가 된다).
    pub fn open(reset: bool, create: bool) -> Result<Key, String> {
        unsafe {
            let mut prov = NCRYPT_PROV_HANDLE::default();
            NCryptOpenStorageProvider(&mut prov, MS_KEY_STORAGE_PROVIDER, 0).map_err(|e| e.to_string())?;
            let mut key = NCRYPT_KEY_HANDLE::default();
            let mut found = NCryptOpenKey(prov, &mut key, NAME, CERT_KEY_SPEC(0), NCRYPT_SILENT_FLAG).is_ok();
            if found && reset {
                let _ = NCryptDeleteKey(key, 0); // 지우면 핸들도 함께 닫힌다
                found = false;
            }
            let r = if found {
                Ok(())
            } else if create {
                NCryptCreatePersistedKey(prov, &mut key, BCRYPT_ECDSA_P256_ALGORITHM, NAME, CERT_KEY_SPEC(0), NCRYPT_FLAGS(0)).and_then(|_| NCryptFinalizeKey(key, NCRYPT_SILENT_FLAG)).map_err(|e| e.to_string())
            } else {
                Err("키가 없습니다.".to_string())
            };
            let _ = NCryptFreeObject(NCRYPT_HANDLE(prov.0));
            r.map(|_| Key(key))
        }
    }

    // 공개키: 04 ‖ X ‖ Y (65바이트)
    pub fn public(key: &Key) -> Result<Vec<u8>, String> {
        let mut blob = [0u8; 72]; // 머리 8바이트(종류, 길이) + X 32 + Y 32
        let mut n = 0u32;
        unsafe { NCryptExportKey(key.0, None, BCRYPT_ECCPUBLIC_BLOB, None, Some(&mut blob), &mut n, NCRYPT_FLAGS(0)) }.map_err(|e| e.to_string())?;
        if n != 72 {
            return Err("공개키 형식이 다릅니다.".into());
        }
        let mut out = vec![4u8];
        out.extend_from_slice(&blob[8..]);
        Ok(out)
    }

    // SHA-256 값에 ECDSA 서명: r ‖ s (64바이트)
    pub fn sign(key: &Key, hash: &[u8]) -> Result<Vec<u8>, String> {
        let mut sig = [0u8; 64];
        let mut n = 0u32;
        unsafe { NCryptSignHash(key.0, None, hash, Some(&mut sig), &mut n, NCRYPT_SILENT_FLAG) }.map_err(|e| e.to_string())?;
        if n != 64 {
            return Err("서명 형식이 다릅니다.".into());
        }
        Ok(sig.to_vec())
    }
}

#[tauri::command]
fn fix_key(reset: bool) -> Result<String, String> {
    #[cfg(windows)]
    return Ok(base64::engine::general_purpose::STANDARD.encode(fixkey::public(&fixkey::open(reset, true)?)?));
    #[cfg(not(windows))]
    {
        let _ = reset;
        Err("이 운영체제에서는 쓸 수 없습니다.".into())
    }
}

#[tauri::command]
fn fix_sign(data: String) -> Result<String, String> {
    #[cfg(windows)]
    {
        use sha2::{Digest, Sha256};
        let raw = base64::engine::general_purpose::STANDARD.decode(data.trim()).map_err(|e| e.to_string())?;
        let sig = fixkey::sign(&fixkey::open(false, false)?, &Sha256::digest(&raw))?;
        return Ok(base64::engine::general_purpose::STANDARD.encode(sig));
    }
    #[cfg(not(windows))]
    {
        let _ = data;
        Err("이 운영체제에서는 쓸 수 없습니다.".into())
    }
}

// 프로그램이 예상 못 한 오류로 죽을 때 남긴 기록. 다음 실행 때 화면 쪽이 읽어 신고에 넣는다(읽으면 지운다).
fn crash_file() -> std::path::PathBuf {
    let base = std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from).unwrap_or_else(std::env::temp_dir);
    base.join("com.sparkhub.cloudnote").join("fix-crash.txt")
}

#[tauri::command]
fn fix_crash() -> String {
    let f = crash_file();
    let text = std::fs::read_to_string(&f).unwrap_or_default();
    let _ = std::fs::remove_file(&f);
    text
}

#[tauri::command]
fn fix_info() -> serde_json::Value {
    serde_json::json!({ "os": format!("Windows ({})", std::env::consts::ARCH), "machine": std::env::var("COMPUTERNAME").unwrap_or_default() })
}

// ---------- 업데이트 ----------
// 포털에 최신 버전을 묻고, 새 설치 파일을 받아 SHA-256을 확인한 뒤 실행한다. 주소는 고정이다.
const UPDATE_HOST: &str = "update.sonic.pe.kr";
const UPDATE_APP_ID: &str = "cloudnote-pc";

// 포털과 같은 규칙: 주*10000 + 부*100 + 수 (0.1.1 -> 101)
fn version_code(v: &str) -> u64 {
    let mut n = v.split('.').map(|x| x.parse::<u64>().unwrap_or(0));
    n.next().unwrap_or(0) * 10000 + n.next().unwrap_or(0) * 100 + n.next().unwrap_or(0)
}

fn update_agent(secs: u64) -> ureq::Agent {
    ureq::AgentBuilder::new().timeout(Duration::from_secs(secs)).try_proxy_from_env(true).build()
}

fn fetch_latest() -> Result<serde_json::Value, String> {
    let cur = version_code(env!("CARGO_PKG_VERSION"));
    let url = format!("https://{UPDATE_HOST}/api/apps/{UPDATE_APP_ID}/latest?current={cur}");
    // 확인은 짧게 기다린다(연결 4초, 읽기 6초). 닿지 않으면 화면 쪽이 조용히 넘어간다.
    let agent = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(4)).timeout_read(Duration::from_secs(6)).try_proxy_from_env(true).build();
    let resp = agent.get(&url).call().map_err(|_| "업데이트 서버에 연결하지 못했습니다.".to_string())?;
    let mut v: serde_json::Value = serde_json::from_reader(resp.into_reader().take(1024 * 1024)).map_err(|e| e.to_string())?;
    let newer = v["versionCode"].as_u64().unwrap_or(0) > cur;
    // 서버가 update: true 라고 해도 버전이 실제로 더 높을 때만 업데이트로 본다.
    v["update"] = serde_json::Value::Bool(newer && v["update"].as_bool().unwrap_or(true));
    Ok(v)
}

#[tauri::command]
fn update_info() -> serde_json::Value {
    serde_json::json!({ "versionName": env!("CARGO_PKG_VERSION"), "samsung": false })
}

#[tauri::command(async)]
fn update_check() -> Result<serde_json::Value, String> {
    fetch_latest()
}

#[tauri::command(async)]
fn update_install(app: tauri::AppHandle) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    let l = fetch_latest()?;
    if !l["update"].as_bool().unwrap_or(false) {
        return Err("이미 최신 버전입니다.".into());
    }
    let want = l["sha256"].as_str().unwrap_or("").to_lowercase();
    if want.is_empty() {
        return Err("업데이트 정보에 SHA-256 값이 없어 설치하지 않았습니다.".into());
    }
    let url = tauri::Url::parse(l["latestUrl"].as_str().or(l["url"].as_str()).unwrap_or("")).map_err(|_| "내려받을 주소가 올바르지 않습니다.".to_string())?;
    if url.scheme() != "https" || url.host_str() != Some(UPDATE_HOST) {
        return Err("내려받을 주소가 올바르지 않습니다.".into());
    }
    let resp = update_agent(600).get(url.as_str()).call().map_err(|e| format!("내려받기 실패: {e}"))?;
    let mut data = Vec::new();
    resp.into_reader().take(512 * 1024 * 1024).read_to_end(&mut data).map_err(|e| e.to_string())?;
    let got: String = Sha256::digest(&data).iter().map(|b| format!("{b:02x}")).collect();
    if got != want {
        return Err("내려받은 파일의 SHA-256이 맞지 않습니다. 다시 시도하세요.".into());
    }
    let dir = std::env::temp_dir().join("CloudNote-update");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let ver = l["versionName"].as_str().unwrap_or("new").replace(|c: char| !(c.is_ascii_alphanumeric() || c == '.'), "");
    let file = dir.join(format!("CloudNote-Setup-{ver}.exe"));
    std::fs::write(&file, &data).map_err(|e| e.to_string())?;
    // /P: 진행 표시만 하고 묻지 않음, /R: 끝나면 앱을 다시 실행. 설치 프로그램이 덮어쓸 수 있게 이 앱은 끝낸다.
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new(&file).args(["/P", "/R"]).spawn().map_err(|e| format!("설치 프로그램을 실행하지 못했습니다: {e}"))?;
        app.exit(0);
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        Err("자동 설치는 Windows에서만 됩니다.".into())
    }
}

fn main() {
    std::panic::set_hook(Box::new(|info| {
        let f = crash_file();
        if let Some(dir) = f.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(&f, format!("panic: {info}"));
    }));
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![http, sftp, open_url, google_login, ink_ready, ink_recognize, save_file, secret_seal, secret_open, fix_key, fix_sign, fix_crash, fix_info, update_info, update_check, update_install])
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
    fn version_code_matches_portal_rule() {
        assert_eq!(version_code("0.1.1"), 101);
        assert_eq!(version_code("1.2.0"), 10200);
    }

    #[test]
    fn http_rejects_other_hosts() {
        let r = http(HttpReq { method: "GET".into(), url: "https://example.com/".into(), headers: HashMap::new(), body: None, body_b64: None });
        assert!(r.is_err());
    }
}
