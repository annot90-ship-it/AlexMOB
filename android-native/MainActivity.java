package com.alexmob.assistant;

import android.Manifest;
import android.app.KeyguardManager;
import android.app.PictureInPictureParams;
import android.content.Context;
import android.content.Intent;
import android.content.ComponentCallbacks2;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.util.Rational;
import android.view.WindowManager;
import androidx.core.app.ActivityCompat;
import com.getcapacitor.BridgeActivity;
import java.lang.ref.WeakReference;

public class MainActivity extends BridgeActivity {
    public static final String EXTRA_OPEN_CHAT_PEER_ID = "alex_open_chat_peer_id";
    public static final String ACTION_ACCEPT_CALL = "com.alexmob.assistant.ACTION_ACCEPT_CALL";
    public static final String ACTION_DECLINE_CALL = "com.alexmob.assistant.ACTION_DECLINE_CALL";
    public static final String ACTION_END_CALL = "com.alexmob.assistant.ACTION_END_CALL";
    private static volatile boolean activityAlive = false;
    private static volatile boolean activityResumed = false;
    private static volatile WeakReference<MainActivity> activeInstanceRef = new WeakReference<>(null);
    private volatile boolean callActive = false;
    private volatile boolean callIsVideo = false;
    private AlexNativeTtsBridge ttsBridge;
    private static final int REQ_STARTUP_PERMISSIONS = 4210;
    private String[][] startupPermissionGroups;
    private int startupPermissionGroupIndex = 0;
    private boolean startupPermissionFlowStarted = false;

    public static boolean isActivityAlive() {
        return activityAlive;
    }

    public static boolean isActivityResumed() {
        return activityResumed;
    }

    public static boolean dispatchDeclineCallDirect(String peerId) {
        MainActivity activity = activeInstanceRef.get();
        if (activity == null || activity.wifiBridge == null) return false;
        activity.wifiBridge.cancelCallNotifications();
        activity.wifiBridge.stopNativeMediaForCallAction();
        activity.exitPipIfActive(true);
        activity.wifiBridge.dispatchCallAction("decline_call", peerId != null ? peerId : "");
        return true;
    }

    public static boolean dispatchEndCallDirect() {
        MainActivity activity = activeInstanceRef.get();
        if (activity == null || activity.wifiBridge == null) return false;
        activity.wifiBridge.cancelCallNotifications();
        activity.wifiBridge.stopNativeMediaForCallAction();
        activity.exitPipIfActive(true);
        activity.wifiBridge.dispatchCallAction("end_call", "");
        return true;
    }

    public void exitPipIfActive(boolean forceBackIfInPip) {
        this.callActive = false;
        runOnUiThread(() -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode()) {
                if (forceBackIfInPip) {
                    try {
                        moveTaskToBack(true);
                    } catch (Throwable ignored) {
                    }
                }
                if (wifiBridge != null) {
                    wifiBridge.dispatchPipMode(false);
                }
            }
        });
    }

    public void setCallActive(boolean active, boolean isVideo) {
        this.callActive = active;
        this.callIsVideo = isVideo;
        if (!active) {
            exitPipIfActive(true);
        }
    }
    private AlexNativeSpeechBridge speechBridge;
    private AlexNativeAppsBridge appsBridge;
    private AlexNativeLibraryBridge libraryBridge;
    private AlexNativeLlmBridge llmBridge;
    private AlexNativeAccessibilityBridge accessibilityBridge;
    private AlexNativeWakeBridge wakeBridge;
    private AlexNativeWifiBridge wifiBridge;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        activityAlive = true;
        AlexDiagnosticsLog.installCrashHandler(getApplicationContext());
        AlexDiagnosticsLog.record(this, "activity.on_create", "sdk=" + Build.VERSION.SDK_INT);
        activeInstanceRef = new WeakReference<>(this);
        AlexAccessibilityService.setTaskDismissed(false);
        AlexAccessibilityService.requestOverlaySync();
        if (AlexWakeWordService.isEnabled(this)
                && !AlexWakeWordService.isRunning()
                && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            AlexWakeWordService.startServiceCompat(this);
        }
        if (this.bridge != null && this.bridge.getWebView() != null) {
            ttsBridge = new AlexNativeTtsBridge(this);
            speechBridge = new AlexNativeSpeechBridge(this, this.bridge.getWebView());
            appsBridge = new AlexNativeAppsBridge(this);
            libraryBridge = new AlexNativeLibraryBridge(this);
            llmBridge = new AlexNativeLlmBridge(this, this.bridge.getWebView());
            accessibilityBridge = new AlexNativeAccessibilityBridge(this);
            wakeBridge = new AlexNativeWakeBridge(this, this.bridge.getWebView());
            wifiBridge = new AlexNativeWifiBridge(this, this.bridge.getWebView());

            this.bridge.getWebView().getSettings().setMediaPlaybackRequiresUserGesture(false);
            this.bridge.getWebView().addJavascriptInterface(ttsBridge, "AlexNativeTTS");
            this.bridge.getWebView().addJavascriptInterface(speechBridge, "AlexNativeSpeech");
            this.bridge.getWebView().addJavascriptInterface(appsBridge, "AlexNativeApps");
            this.bridge.getWebView().addJavascriptInterface(libraryBridge, "AlexNativeLibrary");
            this.bridge.getWebView().addJavascriptInterface(llmBridge, "AlexNativeLLM");
            this.bridge.getWebView().addJavascriptInterface(accessibilityBridge, "AlexNativeAccessibility");
            this.bridge.getWebView().addJavascriptInterface(wakeBridge, "AlexNativeWake");
            this.bridge.getWebView().addJavascriptInterface(wifiBridge, "AlexNativeWifi");
        }
        handleWakeIntent(getIntent());
        getWindow().getDecorView().post(this::requestStartupPermissions);
    }

    private void requestStartupPermissions() {
        if (startupPermissionFlowStarted) return;
        startupPermissionFlowStarted = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            startupPermissionGroups = new String[][]{
                    {Manifest.permission.RECORD_AUDIO},
                    {Manifest.permission.CAMERA},
                    {Manifest.permission.POST_NOTIFICATIONS},
                    {Manifest.permission.NEARBY_WIFI_DEVICES},
                    {Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}
            };
        } else {
            startupPermissionGroups = new String[][]{
                    {Manifest.permission.RECORD_AUDIO},
                    {Manifest.permission.CAMERA},
                    {Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}
            };
        }
        requestNextStartupPermission();
    }

    private void requestNextStartupPermission() {
        while (startupPermissionGroupIndex < startupPermissionGroups.length) {
            String[] group = startupPermissionGroups[startupPermissionGroupIndex];
            boolean missing = false;
            for (String permission : group) {
                if (checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) {
                    missing = true;
                    break;
                }
            }
            if (missing) {
                ActivityCompat.requestPermissions(this, group, REQ_STARTUP_PERMISSIONS);
                return;
            }
            startupPermissionGroupIndex++;
        }
        if (AlexWakeWordService.isEnabled(this)
                && !AlexWakeWordService.isRunning()
                && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            AlexWakeWordService.startServiceCompat(this);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        activityAlive = true;
        activityResumed = true;
        AlexDiagnosticsLog.record(this, "activity.on_resume", "");
        AlexAccessibilityService.hideIncomingCallBanner();
        if (wifiBridge != null) {
            wifiBridge.cancelIncomingCallNotification();
        }
        AlexAccessibilityService.setTaskDismissed(false);
        AlexAccessibilityService.requestOverlaySync();
    }

    @Override
    public void onPause() {
        activityResumed = false;
        AlexDiagnosticsLog.record(this, "activity.on_pause", "");
        super.onPause();
    }

    @Override
    public void onStop() {
        // Не даём окну помощника «залипать» поверх блокировки и всплывать при подключении зарядки.
        // Фоновая служба AlexWakeWordService (AudioRecord + WakeLock) от этих флагов не зависит и продолжает слушать.
        if (!callActive) {
            clearLockScreenFlags();
        }
        super.onStop();
    }

    private void clearLockScreenFlags() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                setShowWhenLocked(false);
                setTurnScreenOn(false);
            } else {
                getWindow().clearFlags(
                        WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                                | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                );
            }
        } catch (Throwable ignored) {
        }
    }

    private boolean enterPipIfSupported() {
        if (!callActive) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) {
            try {
                Rational aspect = callIsVideo ? new Rational(9, 16) : new Rational(4, 3);
                PictureInPictureParams params = new PictureInPictureParams.Builder()
                        .setAspectRatio(aspect)
                        .build();
                return enterPictureInPictureMode(params);
            } catch (Throwable ignored) {
                // На части прошивок PiP может быть выключен пользователем — остаётся уведомление.
            }
        }
        return false;
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        enterPipIfSupported();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (callActive) {
            if (!enterPipIfSupported()) {
                moveTaskToBack(true);
            }
            return;
        }
        super.onBackPressed();
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        if (wifiBridge != null) {
            wifiBridge.dispatchPipMode(isInPictureInPictureMode);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        activityAlive = true;
        AlexAccessibilityService.setTaskDismissed(false);
        AlexAccessibilityService.requestOverlaySync();
        setIntent(intent);
        handleWakeIntent(intent);
    }

    private void handleWakeIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        String openChatPeerId = intent.getStringExtra(EXTRA_OPEN_CHAT_PEER_ID);
        final String targetPeerId = openChatPeerId != null ? openChatPeerId.trim() : "";

        if (ACTION_ACCEPT_CALL.equals(action)
                || ACTION_DECLINE_CALL.equals(action)
                || ACTION_END_CALL.equals(action)) {
            intent.setAction(null);
            intent.removeExtra(EXTRA_OPEN_CHAT_PEER_ID);
            final String jsAction = ACTION_ACCEPT_CALL.equals(action)
                    ? "accept_call"
                    : ACTION_DECLINE_CALL.equals(action)
                            ? "decline_call"
                            : "end_call";
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1 && ACTION_ACCEPT_CALL.equals(action)) {
                setShowWhenLocked(true);
                setTurnScreenOn(true);
            }
            if (wifiBridge != null) {
                wifiBridge.cancelCallNotifications();
                wifiBridge.queuePendingCallAction(jsAction, targetPeerId);
                getWindow().getDecorView().postDelayed(
                        () -> {
                            if (wifiBridge != null) {
                                wifiBridge.dispatchCallAction(jsAction, targetPeerId);
                            }
                        },
                        250L
                );
            }
            boolean inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode();
            if ((ACTION_DECLINE_CALL.equals(action) || ACTION_END_CALL.equals(action))
                    && (inPip || !activityResumed)) {
                callActive = false;
                try {
                    moveTaskToBack(true);
                } catch (Throwable ignored) {
                }
                if (wifiBridge != null && inPip) {
                    wifiBridge.dispatchPipMode(false);
                }
            }
            return;
        }
        if (!targetPeerId.isEmpty()) {
            intent.removeExtra(EXTRA_OPEN_CHAT_PEER_ID);
            getWindow().getDecorView().postDelayed(
                    () -> {
                        if (wifiBridge != null) {
                            wifiBridge.dispatchOpenChat(targetPeerId);
                        }
                    },
                    450L
            );
        }
        boolean trigger = intent.getBooleanExtra(AlexWakeWordService.EXTRA_WAKE_TRIGGER, false);
        boolean dismissKeyguard = intent.getBooleanExtra(AlexWakeWordService.EXTRA_DISMISS_KEYGUARD, false);
        String command = intent.getStringExtra(AlexWakeWordService.EXTRA_WAKE_COMMAND);
        boolean hasCommand = command != null && !command.trim().isEmpty();
        if (!trigger && !hasCommand && !dismissKeyguard) return;

        // Позволяем показать экран Алекса / запрос разблокировки поверх блокировки.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(
                    WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                            | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            );
        }

        // Убираем флаги, чтобы не сработали повторно при повороте экрана.
        intent.removeExtra(AlexWakeWordService.EXTRA_WAKE_TRIGGER);
        intent.removeExtra(AlexWakeWordService.EXTRA_WAKE_COMMAND);
        intent.removeExtra(AlexWakeWordService.EXTRA_DISMISS_KEYGUARD);

        if (dismissKeyguard && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
                if (km != null && km.isKeyguardLocked()) {
                    km.requestDismissKeyguard(this, new KeyguardManager.KeyguardDismissCallback() {
                        @Override
                        public void onDismissSucceeded() {
                            if (!callActive) {
                                clearLockScreenFlags();
                            }
                            AlexWakeWordService.onScreenUnlockedFromActivity();
                        }
                    });
                } else {
                    if (!callActive) {
                        clearLockScreenFlags();
                    }
                    AlexWakeWordService.onScreenUnlockedFromActivity();
                }
            } catch (Throwable ignored) {
            }
        }

        if (!trigger && !hasCommand) return;

        if (wakeBridge != null) {
            final String eventType = hasCommand ? "command" : "wake";
            final String payload = hasCommand ? command.trim() : "";
            getWindow().getDecorView().postDelayed(
                    () -> {
                        if (wakeBridge != null) {
                            wakeBridge.dispatchWakeEvent(eventType, payload);
                        }
                    },
                    600L
            );
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_STARTUP_PERMISSIONS) {
            startupPermissionGroupIndex++;
            requestNextStartupPermission();
        }
        if (speechBridge != null) {
            speechBridge.onPermissionResult(requestCode, grantResults);
        }
        if (wakeBridge != null) {
            wakeBridge.onPermissionResult(requestCode, grantResults);
        }
        if (wifiBridge != null) {
            wifiBridge.onPermissionResult(requestCode, grantResults);
        }
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) {
            AlexNativeLlmBridge.unloadActiveModel();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (llmBridge != null) llmBridge.handleImportActivityResult(requestCode, resultCode, data);
        if (wifiBridge != null) wifiBridge.handleFilePickActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onDestroy() {
        activityAlive = false;
        AlexDiagnosticsLog.record(this, "activity.on_destroy", "");
        activityResumed = false;
        if (activeInstanceRef.get() == this) {
            activeInstanceRef = new WeakReference<>(null);
        }
        AlexAccessibilityService.hideIncomingCallBanner();
        AlexNativeSpeechBridge.setExternalMediaActive(false);
        AlexAccessibilityService.requestOverlaySync();
        if (speechBridge != null) {
            speechBridge.release();
            speechBridge = null;
        }
        if (ttsBridge != null) {
            if (!AlexWakeWordService.isRunning()) ttsBridge.release();
            ttsBridge = null;
        }
        appsBridge = null;
        libraryBridge = null;
        accessibilityBridge = null;
        wakeBridge = null;
        if (wifiBridge != null) {
            wifiBridge.release();
            wifiBridge = null;
        }
        if (llmBridge != null) {
            llmBridge.release();
            llmBridge = null;
        }
        super.onDestroy();
    }
}
