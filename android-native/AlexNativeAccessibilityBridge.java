package com.alexmob.assistant;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.provider.Settings;
import android.text.TextUtils;
import android.view.accessibility.AccessibilityManager;
import android.webkit.JavascriptInterface;

import java.util.List;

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
}
