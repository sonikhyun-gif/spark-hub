package com.sparkhub.cloudnote;

import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.jcraft.jsch.ChannelSftp;
import com.jcraft.jsch.HostKey;
import com.jcraft.jsch.HostKeyRepository;
import com.jcraft.jsch.JSch;
import com.jcraft.jsch.Session;
import com.jcraft.jsch.SftpATTRS;
import com.jcraft.jsch.UIKeyboardInteractive;
import com.jcraft.jsch.UserInfo;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Iterator;
import java.util.List;
import java.util.Vector;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * 웹 화면이 직접 못 하는 두 가지를 대신한다: SFTP 접속, 브라우저 제약(CORS) 없는 HTTPS 요청.
 * PC판(desktop/src-tauri/src/main.rs)의 http, sftp 명령과 입력·출력 모양이 같다.
 */
@CapacitorPlugin(name = "CloudBridge")
public class CloudBridgePlugin extends Plugin {

    // 앱이 실제로 쓰는 서비스에만 요청을 보낸다.
    private static final List<String> ALLOWED_HOSTS = Arrays.asList("www.googleapis.com", "oauth2.googleapis.com", "api.notion.com");
    private static final String MISMATCH = "FINGERPRINT_MISMATCH: 서버 호스트 키가 지난번과 다릅니다. 설정에서 연결 테스트로 확인해 주세요.";
    private final ExecutorService pool = Executors.newCachedThreadPool();

    // 접속 암호 같은 비밀값은 Android Keystore 의 키(AES-GCM)로 암호화해 둔다. 키는 기기 밖으로 나가지 않는다.
    private static final String SECRET_KEY = "cloudnote-secret";

    private javax.crypto.SecretKey secretKey() throws Exception {
        java.security.KeyStore ks = java.security.KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        java.security.Key k = ks.getKey(SECRET_KEY, null);
        if (k != null) return (javax.crypto.SecretKey) k;
        javax.crypto.KeyGenerator g = javax.crypto.KeyGenerator.getInstance(android.security.keystore.KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        g.init(new android.security.keystore.KeyGenParameterSpec.Builder(SECRET_KEY,
                android.security.keystore.KeyProperties.PURPOSE_ENCRYPT | android.security.keystore.KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(android.security.keystore.KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(android.security.keystore.KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build());
        return g.generateKey();
    }

    /** { text } -> { data }: 암호화한 값(base64, 앞 12바이트는 IV) */
    @PluginMethod
    public void seal(PluginCall call) {
        try {
            javax.crypto.Cipher c = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding");
            c.init(javax.crypto.Cipher.ENCRYPT_MODE, secretKey());
            byte[] iv = c.getIV(), ct = c.doFinal(call.getString("text", "").getBytes(StandardCharsets.UTF_8));
            byte[] out = new byte[iv.length + ct.length];
            System.arraycopy(iv, 0, out, 0, iv.length);
            System.arraycopy(ct, 0, out, iv.length, ct.length);
            call.resolve(new JSObject().put("data", Base64.encodeToString(out, Base64.NO_WRAP)));
        } catch (Exception e) {
            call.reject("암호화하지 못했습니다: " + e.getMessage());
        }
    }

    /** { data } -> { text } */
    @PluginMethod
    public void open(PluginCall call) {
        try {
            byte[] in = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
            javax.crypto.Cipher c = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding");
            c.init(javax.crypto.Cipher.DECRYPT_MODE, secretKey(), new javax.crypto.spec.GCMParameterSpec(128, in, 0, 12));
            call.resolve(new JSObject().put("text", new String(c.doFinal(in, 12, in.length - 12), StandardCharsets.UTF_8)));
        } catch (Exception e) {
            call.reject("이 기기에서 암호를 풀 수 없습니다. 설정에서 접속 암호를 다시 넣어 주세요.");
        }
    }

    @PluginMethod
    public void http(final PluginCall call) {
        pool.execute(() -> {
            HttpURLConnection c = null;
            try {
                URL url = new URL(call.getString("url", ""));
                // AI 중계 서버는 내 도메인의 서브도메인에 둔다(예: api.sonic.pe.kr).
                if (!"https".equals(url.getProtocol()) || !(ALLOWED_HOSTS.contains(url.getHost()) || url.getHost().endsWith(".sonic.pe.kr"))) {
                    call.reject("허용하지 않은 주소입니다.");
                    return;
                }
                c = (HttpURLConnection) url.openConnection();
                c.setRequestMethod(call.getString("method", "GET"));
                c.setConnectTimeout(20000);
                c.setReadTimeout(90000);
                JSObject headers = call.getObject("headers", new JSObject());
                for (Iterator<String> it = headers.keys(); it.hasNext();) {
                    String k = it.next();
                    c.setRequestProperty(k, headers.getString(k));
                }
                byte[] body = null;
                if (call.getString("bodyB64") != null) body = Base64.decode(call.getString("bodyB64"), Base64.DEFAULT);
                else if (call.getString("body") != null) body = call.getString("body").getBytes(StandardCharsets.UTF_8);
                if (body != null) {
                    c.setDoOutput(true);
                    c.setFixedLengthStreamingMode(body.length);
                    try (OutputStream out = c.getOutputStream()) {
                        out.write(body);
                    }
                }
                int status = c.getResponseCode();
                InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
                JSObject ret = new JSObject();
                ret.put("status", status);
                ret.put("body", in == null ? "" : new String(readAll(in), StandardCharsets.UTF_8));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("네트워크 오류: " + e.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
        });
    }

    /** 한 번 접속해서 여러 작업(list/get/put/del)을 차례로 처리한다. */
    @PluginMethod
    public void sftp(final PluginCall call) {
        pool.execute(() -> {
            Session session = null;
            final String expected = call.getString("fingerprint", "");
            final String[] seen = new String[1];
            try {
                final String password = call.getString("password", "");
                String key = call.getString("key", "").trim();
                JSch jsch = new JSch();
                if (!key.isEmpty()) {
                    jsch.addIdentity("cloudnote", key.getBytes(StandardCharsets.UTF_8), null, password.isEmpty() ? null : password.getBytes(StandardCharsets.UTF_8));
                }
                // 서버 호스트 키 지문. 처음에는 기억만 하고, 그다음부터 달라지면 비밀번호를 보내기 전에 끊는다.
                jsch.setHostKeyRepository(new HostKeyRepository() {
                    public int check(String host, byte[] hostKey) {
                        seen[0] = sha256(hostKey);
                        return expected.isEmpty() || expected.equals(seen[0]) ? OK : CHANGED;
                    }
                    public void add(HostKey hostkey, UserInfo ui) {}
                    public void remove(String host, String type) {}
                    public void remove(String host, String type, byte[] k) {}
                    public String getKnownHostsRepositoryID() { return "cloudnote"; }
                    public HostKey[] getHostKey() { return new HostKey[0]; }
                    public HostKey[] getHostKey(String host, String type) { return new HostKey[0]; }
                });
                session = jsch.getSession(call.getString("user", ""), call.getString("host", ""), call.getInt("port", 22));
                session.setConfig("StrictHostKeyChecking", "yes");
                session.setConfig("PreferredAuthentications", "publickey,password,keyboard-interactive");
                if (key.isEmpty()) {
                    session.setPassword(password);
                    session.setUserInfo(new PasswordOnly(password));
                }
                session.connect(15000);
                session.setTimeout(30000);
                ChannelSftp ch = (ChannelSftp) session.openChannel("sftp");
                ch.connect(15000);

                // 서버 폴더가 없으면 만든다 (이미 있으면 실패하지만 무시).
                String dir = call.getString("dir", "cloudnote").replaceAll("/+$", "");
                StringBuilder cur = new StringBuilder();
                String[] parts = dir.split("/", -1);
                for (int i = 0; i < parts.length; i++) {
                    if (i > 0) cur.append('/');
                    cur.append(parts[i]);
                    if (!parts[i].isEmpty() && !parts[i].equals(".") && !parts[i].equals("~")) {
                        try { ch.mkdir(cur.toString()); } catch (Exception ignored) {}
                    }
                }

                JSArray results = new JSArray();
                JSArray ops = call.getArray("ops", new JSArray());
                for (int i = 0; i < ops.length(); i++) {
                    JSONObject op = ops.getJSONObject(i);
                    String kind = op.getString("op");
                    JSObject item = new JSObject();
                    if (kind.equals("list")) {
                        JSArray files = new JSArray();
                        Vector<?> entries = ch.ls(dir);
                        for (Object o : entries) {
                            ChannelSftp.LsEntry en = (ChannelSftp.LsEntry) o;
                            SftpATTRS a = en.getAttrs();
                            if (!a.isReg()) continue;
                            JSObject f = new JSObject();
                            f.put("name", en.getFilename());
                            f.put("mtime", a.getMTime());
                            f.put("size", a.getSize());
                            files.put(f);
                        }
                        item.put("files", files);
                    } else {
                        String name = op.optString("name", "");
                        if (!name.matches("[A-Za-z0-9_-][A-Za-z0-9._-]*")) throw new Exception("파일 이름이 올바르지 않습니다.");
                        String path = dir + "/" + name;
                        if (kind.equals("get")) {
                            ByteArrayOutputStream out = new ByteArrayOutputStream();
                            ch.get(path, out);
                            item.put("data", new String(out.toByteArray(), StandardCharsets.UTF_8));
                        } else if (kind.equals("put")) {
                            ch.put(new ByteArrayInputStream(op.optString("data", "").getBytes(StandardCharsets.UTF_8)), path);
                            SftpATTRS a = ch.stat(path);
                            item.put("mtime", a.getMTime());
                            item.put("size", a.getSize());
                        } else if (kind.equals("del")) {
                            try { ch.rm(path); } catch (Exception ignored) {}
                        } else {
                            throw new Exception("알 수 없는 작업: " + kind);
                        }
                    }
                    results.put(item);
                }
                JSObject ret = new JSObject();
                ret.put("fingerprint", seen[0] == null ? "" : seen[0]);
                ret.put("results", results);
                call.resolve(ret);
            } catch (Exception e) {
                boolean changed = seen[0] != null && !expected.isEmpty() && !expected.equals(seen[0]);
                call.reject(changed ? MISMATCH : "SFTP 오류: " + e.getMessage());
            } finally {
                if (session != null) session.disconnect();
            }
        });
    }

    private static byte[] readAll(InputStream in) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        for (int n; (n = in.read(buf)) > 0;) out.write(buf, 0, n);
        return out.toByteArray();
    }

    private static String sha256(byte[] data) {
        try {
            StringBuilder sb = new StringBuilder();
            for (byte b : MessageDigest.getInstance("SHA-256").digest(data)) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    /** 비밀번호를 "키보드 입력" 방식으로만 받는 서버를 위해 같은 비밀번호로 답한다. */
    private static class PasswordOnly implements UserInfo, UIKeyboardInteractive {
        private final String password;
        PasswordOnly(String password) { this.password = password; }
        public String getPassphrase() { return null; }
        public String getPassword() { return password; }
        public boolean promptPassword(String message) { return true; }
        public boolean promptPassphrase(String message) { return false; }
        public boolean promptYesNo(String message) { return false; }
        public void showMessage(String message) {}
        public String[] promptKeyboardInteractive(String destination, String name, String instruction, String[] prompt, boolean[] echo) {
            String[] answers = new String[prompt.length];
            Arrays.fill(answers, password);
            return answers;
        }
    }
}
