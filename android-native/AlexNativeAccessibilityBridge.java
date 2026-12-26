package com.alexmob.assistant;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.provider.Settings;
import android.webkit.JavascriptInterface;

public final class AlexNativeAccessibilityBridge {
    private final Activity activity;

    public AlexNativeAccessibilityBridge(Activity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
    public boolean isEnabled() {
        String enabled = Settings.Secure.getString(
                activity.getContentResolver(),
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
        );
        ComponentName target = new ComponentName(activity, AlexAccessibilityService.class);
        if (enabled != null && enabled.contains(target.flattenToString())) return true;
        return AlexAccessibilityService.isConnected();
    }

    @JavascriptInterface
    public void openSettings() {
        activity.runOnUiThread(() -> {
            Intent intent = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(intent);
        });
    }

    @JavascriptInterface
    public boolean swipe(String direction, int count) {
        return isEnabled() && AlexAccessibilityService.swipePages(direction, count);
    }

    @JavascriptInterface
    public boolean clickByText(String text) {
        return isEnabled() && AlexAccessibilityService.clickNodeByText(text);
    }

    @JavascriptInterface
    public boolean performGlobalAction(String action) {
        return isEnabled() && AlexAccessibilityService.performGlobalActionByName(action);
    }

    @JavascriptInterface
    public boolean isFloatingMicEnabled() {
        return AlexAccessibilityService.isFloatingMicEnabled(activity);
    }

    @JavascriptInterface
    public void setFloatingMicEnabled(boolean enabled) {
        AlexAccessibilityService.setFloatingMicEnabled(activity, enabled);
    }

    @JavascriptInterface
    public String getFloatingMicConfig() {
        return AlexAccessibilityService.getFloatingMicConfigJson(activity);
    }

    @JavascriptInterface
    public void setFloatingMicConfig(String json) {
        AlexAccessibilityService.setFloatingMicConfigJson(activity, json);
    }
}
