package com.sparkhub.cloudnote;

import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * 앱 스스로 업데이트: 포털에 최신 버전을 묻고, 새 APK를 받아 해시를 확인한 뒤 시스템 설치 화면을 띄운다.
 * 삼성 「자동 차단」이 설치를 막을 때 끌 수 있도록 보안 설정 화면도 연다.
 */
@CapacitorPlugin(name = "AppUpdate")
public class UpdatePlugin extends Plugin {

    static final String ACTION_INSTALL = "com.sparkhub.cloudnote.INSTALL_STATUS";
    // 업데이트 주소는 공개 도메인으로 고정한다(최신 버전 정보와 설치 파일만 열려 있다).
    private static final String UPDATE_BASE = "https://update.sonic.pe.kr";
    private static final String APP_ID = "cloudnote";
    private final ExecutorService pool = Executors.newSingleThreadExecutor();
    private JSONObject latest;

    private PackageInfo pkg() throws Exception {
        return getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
    }

    private long versionCode() throws Exception {
        PackageInfo p = pkg();
        return Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode;
    }

    private static void copy(InputStream in, OutputStream out) throws Exception {
        byte[] buf = new byte[1 << 16];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
    }

    private JSONObject fetchLatest() throws Exception {
        long cur = versionCode();
        HttpURLConnection c = (HttpURLConnection) new URL(UPDATE_BASE + "/api/apps/" + APP_ID + "/latest?current=" + cur).openConnection();
        c.setConnectTimeout(4000);
        c.setReadTimeout(6000);
        try (InputStream in = c.getInputStream()) {
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            copy(in, bo);
            JSONObject o = new JSONObject(bo.toString("UTF-8"));
            if (!o.has("update")) o.put("update", o.optLong("versionCode", 0) > cur);
            return o;
        } finally {
            c.disconnect();
        }
    }

    @PluginMethod
    public void info(PluginCall call) {
        try {
            JSObject r = new JSObject();
            r.put("versionName", pkg().versionName);
            r.put("versionCode", versionCode());
            r.put("samsung", "samsung".equalsIgnoreCase(Build.MANUFACTURER));
            // 「이 출처 허용」이 꺼져 있으면 내려받기 전에 안내하고 설정으로 보낸다.
            r.put("canInstall", Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls());
            call.resolve(r);
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    @PluginMethod
    public void check(final PluginCall call) {
        pool.execute(() -> {
            try {
                latest = fetchLatest();
                call.resolve(JSObject.fromJSONObject(latest));
            } catch (Exception e) {
                call.reject("업데이트 서버에 연결하지 못했습니다.");
            }
        });
    }

    @PluginMethod
    public void install(final PluginCall call) {
        pool.execute(() -> {
            File apk = new File(getContext().getCacheDir(), "update.apk");
            try {
                JSONObject l = latest != null ? latest : fetchLatest();
                URL url = new URL(l.optString("latestUrl", l.optString("url", "")));
                // 설치 파일은 정해 둔 업데이트 서버에서만 받는다.
                if (!"https".equals(url.getProtocol()) || !new URL(UPDATE_BASE).getHost().equals(url.getHost())) throw new Exception("내려받을 주소가 올바르지 않습니다.");
                HttpURLConnection c = (HttpURLConnection) url.openConnection();
                c.setConnectTimeout(5000);
                c.setReadTimeout(30000);
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(apk)) {
                    byte[] buf = new byte[1 << 16];
                    int n;
                    while ((n = in.read(buf)) > 0) { out.write(buf, 0, n); md.update(buf, 0, n); }
                } finally {
                    c.disconnect();
                }
                StringBuilder hex = new StringBuilder();
                for (byte x : md.digest()) hex.append(String.format("%02x", x));
                String want = l.optString("sha256", "");
                if (want.isEmpty() || !want.equalsIgnoreCase(hex.toString())) throw new Exception("내려받은 파일이 손상되었습니다.");

                PackageInstaller pi = getContext().getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                sp.setAppPackageName(getContext().getPackageName());
                int sid = pi.createSession(sp);
                try (PackageInstaller.Session session = pi.openSession(sid)) {
                    try (OutputStream out = session.openWrite("update", 0, apk.length()); InputStream in = new FileInputStream(apk)) {
                        copy(in, out);
                        session.fsync(out);
                    }
                    Intent cb = new Intent(getContext(), MainActivity.class).setAction(ACTION_INSTALL);
                    int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                    session.commit(PendingIntent.getActivity(getContext(), sid, cb, flags).getIntentSender());
                }
                call.resolve(new JSObject().put("started", true));
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()));
            } finally {
                apk.delete();
            }
        });
    }

    /** 설치 진행 상황을 받는다. 사용자 확인이 필요하면 시스템 설치 화면을 띄우고, 실패하면 화면에 알린다. */
    void onInstallStatus(Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) {
                try { getActivity().startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Exception ignored) { }
            }
        } else if (status != PackageInstaller.STATUS_SUCCESS) {
            JSObject d = new JSObject();
            String m = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
            d.put("message", m == null ? "" : m);
            bridge.triggerWindowJSEvent("appInstallFailed", d.toString());
        }
    }

    /** 잠긴 노트를 열 때 지문·얼굴로 본인 확인을 한다. 기기에 등록된 것이 없으면 실패로 돌려 비밀번호를 묻게 한다. */
    @PluginMethod
    public void biometric(final PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                int can = androidx.biometric.BiometricManager.from(getContext()).canAuthenticate(androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK);
                if (can != androidx.biometric.BiometricManager.BIOMETRIC_SUCCESS) { call.reject("등록된 지문이나 얼굴이 없습니다."); return; }
                androidx.biometric.BiometricPrompt prompt = new androidx.biometric.BiometricPrompt(getActivity(), androidx.core.content.ContextCompat.getMainExecutor(getContext()),
                    new androidx.biometric.BiometricPrompt.AuthenticationCallback() {
                        @Override public void onAuthenticationSucceeded(androidx.biometric.BiometricPrompt.AuthenticationResult r) { call.resolve(); }
                        @Override public void onAuthenticationError(int code, CharSequence msg) { call.reject(String.valueOf(msg)); }
                    });
                prompt.authenticate(new androidx.biometric.BiometricPrompt.PromptInfo.Builder()
                    .setTitle("잠긴 노트 열기").setNegativeButtonText("비밀번호로 열기")
                    .setAllowedAuthenticators(androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK).build());
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()));
            }
        });
    }

    /** 내보낸 그림·첨부 파일을 다운로드 폴더에 저장한다. (Android 9 이하는 권한 없이 쓸 수 있는 앱 폴더에 둔다.) */
    @PluginMethod
    public void saveFile(final PluginCall call) {
        pool.execute(() -> {
            try {
                String name = call.getString("name", "cloudnote").replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
                byte[] data = android.util.Base64.decode(call.getString("b64", ""), android.util.Base64.DEFAULT);
                String where;
                if (Build.VERSION.SDK_INT >= 29) {
                    android.content.ContentValues v = new android.content.ContentValues();
                    v.put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, name);
                    v.put(android.provider.MediaStore.MediaColumns.MIME_TYPE, call.getString("mime", "application/octet-stream"));
                    v.put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS + "/CloudNote");
                    android.net.Uri uri = getContext().getContentResolver().insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                    if (uri == null) throw new Exception("저장할 자리를 만들지 못했습니다.");
                    try (OutputStream out = getContext().getContentResolver().openOutputStream(uri)) { out.write(data); }
                    where = "다운로드/CloudNote/" + name;
                } else {
                    File f = new File(getContext().getExternalFilesDir(android.os.Environment.DIRECTORY_DOWNLOADS), name);
                    try (OutputStream out = new FileOutputStream(f)) { out.write(data); }
                    where = f.getAbsolutePath();
                }
                call.resolve(new JSObject().put("path", where));
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()));
            }
        });
    }

    /** 지금 화면(인쇄용 모양)을 시스템 인쇄 창으로 보낸다. 인쇄 창에서 "PDF로 저장"도 고를 수 있다. */
    @PluginMethod
    public void print(final PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                String title = call.getString("title", "클라우드 노트");
                android.print.PrintManager pm = (android.print.PrintManager) getActivity().getSystemService(android.content.Context.PRINT_SERVICE);
                pm.print(title, bridge.getWebView().createPrintDocumentAdapter(title), new android.print.PrintAttributes.Builder().build());
                call.resolve();
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()));
            }
        });
    }

    /** 이 앱이 받은 업데이트를 설치할 수 있게 「이 출처 허용」 설정 화면을 연다. */
    @PluginMethod
    public void openInstallSources(PluginCall call) {
        try {
            Intent s = Build.VERSION.SDK_INT >= 26
                ? new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, android.net.Uri.parse("package:" + getContext().getPackageName()))
                : new Intent(Settings.ACTION_SECURITY_SETTINGS);
            getActivity().startActivity(s);
            call.resolve();
        } catch (Exception e) {
            call.reject("설정을 열 수 없습니다.");
        }
    }

    /** 삼성 「자동 차단」을 끌 수 있게 보안 및 개인정보 보호 화면을 연다. 지원하는 기기에서는 그 항목을 강조한다. */
    @PluginMethod
    public void openSecuritySettings(PluginCall call) {
        String key = "auto_blocker";
        Intent s = new Intent(Settings.ACTION_SECURITY_SETTINGS);
        s.putExtra(":settings:fragment_args_key", key);
        Bundle a = new Bundle();
        a.putString(":settings:fragment_args_key", key);
        s.putExtra(":settings:show_fragment_args", a);
        try {
            getActivity().startActivity(s);
            call.resolve();
        } catch (Exception e) {
            try {
                getActivity().startActivity(new Intent(Settings.ACTION_SETTINGS));
                call.resolve();
            } catch (Exception e2) {
                call.reject("설정을 열 수 없습니다.");
            }
        }
    }
}
