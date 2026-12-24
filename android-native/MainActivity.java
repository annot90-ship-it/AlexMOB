package com.alexmob.assistant;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private AlexNativeTtsBridge ttsBridge;
    private AlexNativeSpeechBridge speechBridge;
    private AlexNativeAppsBridge appsBridge;
    private AlexNativeLibraryBridge libraryBridge;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (this.bridge != null && this.bridge.getWebView() != null) {
            ttsBridge = new AlexNativeTtsBridge(this);
            speechBridge = new AlexNativeSpeechBridge(this, this.bridge.getWebView());
            appsBridge = new AlexNativeAppsBridge(this);
            libraryBridge = new AlexNativeLibraryBridge(this);

            this.bridge.getWebView().addJavascriptInterface(ttsBridge, "AlexNativeTTS");
            this.bridge.getWebView().addJavascriptInterface(speechBridge, "AlexNativeSpeech");
            this.bridge.getWebView().addJavascriptInterface(appsBridge, "AlexNativeApps");
            this.bridge.getWebView().addJavascriptInterface(libraryBridge, "AlexNativeLibrary");
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (speechBridge != null) {
            speechBridge.onPermissionResult(requestCode, grantResults);
        }
    }

    @Override
    public void onDestroy() {
        if (speechBridge != null) {
            speechBridge.release();
            speechBridge = null;
        }
        if (ttsBridge != null) {
            ttsBridge.release();
            ttsBridge = null;
        }
        appsBridge = null;
        libraryBridge = null;
        super.onDestroy();
    }
}
