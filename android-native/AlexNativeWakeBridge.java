package com.alexmob.assistant;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.lang.ref.WeakReference;

/**
 * Нативный JS-мост управления фоновой службой отклика на имя (AlexWakeWordService)
 * и командой «ждущий режим».
 */
public final class AlexNativeWakeBridge {
    public static final int REQ_WAKE_PERMISSIONS = 4209;

    private final WeakReference<Activity> activityRef;
    private final WeakReference<WebView> webViewRef;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private boolean pendingStartAfterPermission = false;

    public AlexNativeWakeBridge(Activity activity, WebView webView) {
        this.activityRef = new WeakReference<>(activity);
        this.webViewRef = new WeakReference<>(webView);
    }

    @JavascriptInterface
    public boolean isAvailable() {
        return true;
    }

    @JavascriptInterface
    public boolean isEnabled() {
        Activity activity = activityRef.get();
        return activity != null && AlexWakeWordService.isEnabled(activity);
    }

    @JavascriptInterface
    public boolean isRunning() {
        return AlexWakeWordService.isRunning();
    }

    @JavascriptInterface
    public boolean isChargingOnly() {
        Activity activity = activityRef.get();
        return activity != null && AlexWakeWordService.isChargingOnly(activity);
    }

    @JavascriptInterface
    public String getWakeWord() {
        Activity activity = activityRef.get();
        return activity != null ? AlexWakeWordService.getWakeWord(activity) : "алекс";
    }

    @JavascriptInterface
    public String getRecentWakeLog() {
        Activity activity = activityRef.get();
        return activity != null ? AlexWakeWordService.getRecentWakeLogJson(activity) : "[]";
    }

    @JavascriptInterface
    public void clearRecentWakeLog() {
        Activity activity = activityRef.get();
        if (activity != null) {
            AlexWakeWordService.clearRecentWakeLog(activity);
        }
    }

    @JavascriptInterface
    public void saveCustomCommands(String json) {
        Activity activity = activityRef.get();
        if (activity != null) {
            AlexWakeWordService.saveCustomCommandsJson(activity, json);
        }
    }

    @JavascriptInterface
    public String getCustomCommands() {
        Activity activity = activityRef.get();
        return activity != null ? AlexWakeWordService.getCustomCommandsJson(activity) : "[]";
    }

    @JavascriptInterface
    public boolean configure(boolean enabled, String wakeWord, boolean chargingOnly, String voiceId, float voiceVolume) {
        Activity activity = activityRef.get();
        if (activity == null) return false;
        return configure(enabled, wakeWord, chargingOnly, voiceId, voiceVolume,
                AlexWakeWordService.getWakeSensitivity(activity));
    }

    @JavascriptInterface
    public boolean configure(boolean enabled, String wakeWord, boolean chargingOnly, String voiceId, float voiceVolume, int wakeSensitivity) {
        Activity activity = activityRef.get();
        if (activity == null) return false;
        AlexWakeWordService.saveConfig(activity, enabled, wakeWord, chargingOnly, voiceId, voiceVolume, wakeSensitivity);
        AlexNativeTtsBridge.preloadWakeVoice(activity, voiceId);

        if (!enabled) {
            pendingStartAfterPermission = false;
            AlexWakeWordService.stopServiceCompat(activity);
            return true;
        }

        if (!hasMicPermission(activity)) {
            pendingStartAfterPermission = true;
            requestNeededPermissions(activity);
            return false;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && ContextCompat.checkSelfPermission(activity, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(
                    activity,
                    new String[]{Manifest.permission.POST_NOTIFICATIONS},
                    REQ_WAKE_PERMISSIONS
            );
        }

        AlexAccessibilityService.setFloatingMicEnabled(activity, true);
        if (AlexWakeWordService.isRunning()) {
            AlexWakeWordService.refreshServiceCompat(activity);
        } else {
            AlexWakeWordService.startServiceCompat(activity);
        }
        return true;
    }

    @JavascriptInterface
    public void enterStandby() {
        Activity activity = activityRef.get();
        pendingStartAfterPermission = false;
        AlexNativeLlmBridge.unloadActiveModel();
        if (activity != null) {
            AlexAccessibilityService.setFloatingMicEnabled(activity, false);
            AlexWakeWordService.saveConfig(
                    activity,
                    false,
                    AlexWakeWordService.getWakeWord(activity),
                    AlexWakeWordService.isChargingOnly(activity)
            );
            AlexWakeWordService.stopServiceCompat(activity);
        }
    }

    public void onPermissionResult(int requestCode, int[] grantResults) {
        if (requestCode != REQ_WAKE_PERMISSIONS) return;
        Activity activity = activityRef.get();
        if (activity == null || !pendingStartAfterPermission) return;
        pendingStartAfterPermission = false;
        if (hasMicPermission(activity) && AlexWakeWordService.isEnabled(activity)) {
            AlexWakeWordService.startServiceCompat(activity);
        }
    }

    public void dispatchWakeEvent(String eventType, String command) {
        dispatchWakeEvent(eventType, command, 0);
    }

    private void dispatchWakeEvent(String eventType, String command, int attempt) {
        mainHandler.post(() -> {
            WebView wv = webViewRef.get();
            if (wv == null) return;
            String js = "(function(){if(typeof window.__alexOnWakeEvent==='function'){"
                    + "window.__alexOnWakeEvent("
                    + JSONObject.quote(eventType != null ? eventType : "") + ","
                    + JSONObject.quote(command != null ? command : "") + ");return true;}return false;})();";
            wv.evaluateJavascript(js, result -> {
                if (!"true".equals(result) && attempt < 12) {
                    mainHandler.postDelayed(
                            () -> dispatchWakeEvent(eventType, command, attempt + 1),
                            250L
                    );
                }
            });
        });
    }

    private boolean hasMicPermission(Activity activity) {
        return ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED;
    }

    private void requestNeededPermissions(Activity activity) {
        activity.runOnUiThread(() -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                ActivityCompat.requestPermissions(
                        activity,
                        new String[]{
                                Manifest.permission.RECORD_AUDIO,
                                Manifest.permission.POST_NOTIFICATIONS
                        },
                        REQ_WAKE_PERMISSIONS
                );
            } else {
                ActivityCompat.requestPermissions(
                        activity,
                        new String[]{Manifest.permission.RECORD_AUDIO},
                        REQ_WAKE_PERMISSIONS
                );
            }
        });
    }
}
