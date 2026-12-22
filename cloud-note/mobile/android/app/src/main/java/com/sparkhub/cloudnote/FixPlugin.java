package com.sparkhub.cloudnote;

import android.content.Context;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;

/**
 * 오류 접수용 기기 키. 키 쌍은 Android Keystore 안에서 만들고 비밀키는 꺼낼 수 없다.
 * 화면 쪽(fix.js)이 등록 요청서와 신고를 만들고, 여기서는 공개키를 알려 주고 서명만 한다.
 */
@CapacitorPlugin(name = "Fix")
public class FixPlugin extends Plugin {

    private static final String ALIAS = "sparkfix-cloudnote";
    private static final String CRASH_FILE = "fix-crash.txt";

    /** 앱이 예상 못 한 오류로 죽을 때 기록을 남긴다. 다음 실행 때 화면 쪽이 읽어 신고에 넣는다. */
    static void watchCrashes(Context ctx) {
        final File f = new File(ctx.getFilesDir(), CRASH_FILE);
        final Thread.UncaughtExceptionHandler before = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> {
            try (FileOutputStream out = new FileOutputStream(f)) {
                StringWriter w = new StringWriter();
                e.printStackTrace(new PrintWriter(w));
                String s = w.toString();
                out.write((s.length() > 8000 ? s.substring(0, 8000) : s).getBytes(StandardCharsets.UTF_8));
            } catch (Throwable ignored) { }
            if (before != null) before.uncaughtException(t, e);
        });
    }

    private static KeyStore store() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        return ks;
    }

    private static byte[] fixed32(BigInteger v) {
        byte[] b = v.toByteArray(), o = new byte[32];
        int n = Math.min(b.length, 32);
        System.arraycopy(b, b.length - n, o, 32 - n, n);
        return o;
    }

    @PluginMethod
    public void key(PluginCall call) {
        try {
            KeyStore ks = store();
            if (Boolean.TRUE.equals(call.getBoolean("reset", false)) && ks.containsAlias(ALIAS)) ks.deleteEntry(ALIAS);
            if (!ks.containsAlias(ALIAS)) {
                KeyPairGenerator g = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore");
                g.initialize(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                    .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256).build());
                g.generateKeyPair();
            }
            ECPublicKey pub = (ECPublicKey) ks.getCertificate(ALIAS).getPublicKey();
            byte[] out = new byte[65];
            out[0] = 4;
            System.arraycopy(fixed32(pub.getW().getAffineX()), 0, out, 1, 32);
            System.arraycopy(fixed32(pub.getW().getAffineY()), 0, out, 33, 32);
            call.resolve(new JSObject().put("pub", Base64.encodeToString(out, Base64.NO_WRAP)));
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    @PluginMethod
    public void sign(PluginCall call) {
        try {
            PrivateKey priv = (PrivateKey) store().getKey(ALIAS, null);
            if (priv == null) throw new Exception("키가 없습니다.");
            Signature s = Signature.getInstance("SHA256withECDSA");
            s.initSign(priv);
            s.update(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
            byte[] der = s.sign();
            // Java 는 DER(SEQUENCE{INTEGER r, INTEGER s}) 서명을 준다. 계약은 r‖s 64바이트다.
            int p = (der[1] & 0x80) != 0 ? 2 + (der[1] & 0x7f) : 2;
            int rl = der[p + 1];
            BigInteger r = new BigInteger(1, java.util.Arrays.copyOfRange(der, p + 2, p + 2 + rl));
            p += 2 + rl;
            int sl = der[p + 1];
            BigInteger v = new BigInteger(1, java.util.Arrays.copyOfRange(der, p + 2, p + 2 + sl));
            byte[] out = new byte[64];
            System.arraycopy(fixed32(r), 0, out, 0, 32);
            System.arraycopy(fixed32(v), 0, out, 32, 32);
            call.resolve(new JSObject().put("sig", Base64.encodeToString(out, Base64.NO_WRAP)));
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    @PluginMethod
    public void crash(PluginCall call) {
        String text = "";
        try {
            File f = new File(getContext().getFilesDir(), CRASH_FILE);
            if (f.exists()) {
                text = new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
                f.delete();
            }
        } catch (Exception ignored) { }
        call.resolve(new JSObject().put("text", text));
    }

    @PluginMethod
    public void info(PluginCall call) {
        JSObject r = new JSObject();
        r.put("os", "Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")");
        r.put("machine", Build.MANUFACTURER + " " + Build.MODEL);
        call.resolve(r);
    }
}
