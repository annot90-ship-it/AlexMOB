package com.alexmob.assistant;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private AlexNativeTtsBridge ttsBridge;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (this.bridge != null && this.bridge.getWebView() != null) {
            ttsBridge = new AlexNativeTtsBridge(this);
            this.bridge.getWebView().addJavascriptInterface(ttsBridge, "AlexNativeTTS");
        }
    }

    @Override
    public void onDestroy() {
        if (ttsBridge != null) {
            ttsBridge.release();
            ttsBridge = null;
        }
        super.onDestroy();
    }
}
