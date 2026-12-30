package com.sparkhub.cloudnote;

import android.content.Intent;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.PluginHandle;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CloudBridgePlugin.class);
        registerPlugin(UpdatePlugin.class);
        registerPlugin(GooglePlugin.class);
        registerPlugin(InkPlugin.class);
        registerPlugin(PhoneAiPlugin.class);
        registerPlugin(FixPlugin.class);
        registerPlugin(RecorderPlugin.class);
        FixPlugin.watchCrashes(getApplicationContext());
        super.onCreate(savedInstanceState);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        // 업데이트 설치 상태 알림은 화면 쪽으로 넘기지 않고 여기서 처리한다.
        if (UpdatePlugin.ACTION_INSTALL.equals(intent.getAction())) {
            PluginHandle h = getBridge() == null ? null : getBridge().getPlugin("AppUpdate");
            if (h != null) ((UpdatePlugin) h.getInstance()).onInstallStatus(intent);
            return;
        }
        super.onNewIntent(intent);
    }
}
