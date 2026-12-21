package com.sparkhub.cloudnote;

import android.accounts.Account;
import android.accounts.AccountManager;
import android.content.Intent;
import android.os.Bundle;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * 휴대폰에 이미 로그인된 Google 계정으로 Drive 권한을 받는다. 코드 입력이나 비밀 값이 필요 없다.
 * (Google Cloud 프로젝트에 이 앱의 패키지 이름과 서명 지문으로 Android용 OAuth 클라이언트가 등록돼 있어야 한다.)
 */
@CapacitorPlugin(name = "GoogleAuth")
public class GooglePlugin extends Plugin {
    private static final String SCOPE = "oauth2:https://www.googleapis.com/auth/drive.file";
    private final ExecutorService pool = Executors.newSingleThreadExecutor();

    /** 계정 고르기 화면을 띄우고 고른 계정 이름을 돌려준다. */
    @PluginMethod
    public void pick(PluginCall call) {
        try {
            Intent i = AccountManager.newChooseAccountIntent(null, null, new String[]{"com.google"}, null, null, null, null);
            startActivityForResult(call, i, "picked");
        } catch (Exception e) {
            call.reject("Google 계정 고르기 화면을 열지 못했습니다.");
        }
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        String name = result.getResultCode() == android.app.Activity.RESULT_OK && data != null ? data.getStringExtra(AccountManager.KEY_ACCOUNT_NAME) : null;
        if (name == null) call.reject("계정을 고르지 않았습니다.");
        else call.resolve(new JSObject().put("account", name));
    }

    /** { account, fresh } -> { token }. 처음 한 번은 Google 권한 동의 화면이 뜬다. fresh면 저장된 토큰을 버리고 새로 받는다. */
    @PluginMethod
    public void token(final PluginCall call) {
        final String name = call.getString("account", "");
        final boolean fresh = Boolean.TRUE.equals(call.getBoolean("fresh", false));
        pool.execute(() -> {
            try {
                if (name.isEmpty()) throw new Exception("Google 계정을 먼저 고르세요.");
                AccountManager am = AccountManager.get(getContext());
                Account acct = new Account(name, "com.google");
                String t = ask(am, acct);
                if (fresh) { am.invalidateAuthToken("com.google", t); t = ask(am, acct); }
                call.resolve(new JSObject().put("token", t));
            } catch (android.accounts.OperationCanceledException e) {
                call.reject("Google 권한 동의를 취소했습니다.");
            } catch (Exception e) {
                call.reject("Google 권한을 받지 못했습니다: " + e.getMessage());
            }
        });
    }

    private String ask(AccountManager am, Account acct) throws Exception {
        Bundle b = am.getAuthToken(acct, SCOPE, null, getActivity(), null, null).getResult(180, TimeUnit.SECONDS);
        String t = b.getString(AccountManager.KEY_AUTHTOKEN);
        if (t == null) throw new Exception("토큰이 비어 있습니다.");
        return t;
    }
}
