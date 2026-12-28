package com.alexmob.assistant;

import android.Manifest;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.util.Log;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Locale;

/**
 * Фоновая Foreground-служба отклика на имя помощника (по умолчанию «Алекс»).
 * Работает и при заблокированном экране / на зарядке (использует PARTIAL_WAKE_LOCK
 * и системный SpeechRecognizer в цикле с мягким интервалом перезапуска).
 *
 * Честное ограничение: это не аппаратный DSP wake-word чип и не отдельная обученная
 * KWS-нейросеть. На зарядке работает стабильно; без зарядки рекомендуется режим
 * «Только на зарядке». На MIUI 12.5 нужно включить «Автозапуск» и «Без ограничений».
 */
public final class AlexWakeWordService extends Service {
    private static final String TAG = "AlexWakeWord";
    public static final String ACTION_START = "com.alexmob.assistant.WAKE_START";
    public static final String ACTION_STOP = "com.alexmob.assistant.WAKE_STOP";
    public static final String ACTION_REFRESH = "com.alexmob.assistant.WAKE_REFRESH";

    public static final String EXTRA_WAKE_TRIGGER = "alex_wake_trigger";
    public static final String EXTRA_WAKE_COMMAND = "alex_wake_command";
    public static final String EXTRA_DISMISS_KEYGUARD = "alex_dismiss_keyguard";

    private static final String PREFS_NAME = "alex_wake_prefs";
    private static final String KEY_ENABLED = "wake_enabled";
    private static final String KEY_WORD = "wake_word";
    private static final String KEY_CHARGING_ONLY = "charging_only";
    private static final String KEY_VOICE = "wake_voice";
    private static final String KEY_WAKE_VOLUME = "wake_voice_volume";
    private static final String KEY_WAKE_SENSITIVITY = "wake_sensitivity";
    private static final String KEY_RECENT_WAKE_LOG = "recent_wake_log";
    private static final String KEY_CUSTOM_COMMANDS = "custom_commands";
    private static final int MAX_WAKE_LOG_ITEMS = 100;

    private static final String CHANNEL_ID = "alex_wake_channel";
    private static final String LOCK_ALERT_CHANNEL_ID = "alex_lock_alert_channel";
    private static final int NOTIFICATION_ID = 4208;
    private static final int LOCK_ALERT_NOTIFICATION_ID = 4209;
    private static final long PENDING_UNLOCK_TTL_MS = 90_000L;
    private static final long RESTART_NORMAL_MS = 2000L;
    private static final long RESTART_BUSY_MS = 1600L;
    private static final long RESTART_ERROR_MS = 2600L;
    private static final long YIELD_CHECK_MS = 1200L;
    private static final long FOLLOW_UP_WINDOW_MS = 30_000L;
    private static final long FOLLOW_UP_RESTART_MS = 2000L;
    private static final long TTS_SAFETY_MS = 15000L;
    private static final long POST_TTS_COOLDOWN_MS = 900L;
    private static final long COMMAND_PROCESSING_SAFETY_MS = 120_000L;
    private static final long COMMAND_PROCESSING_RESTART_MS = 1000L;
    private static final long REFRESH_DEBOUNCE_MS = 1200L;
    private static final long APP_LAUNCH_REDUCED_LOAD_MS = 15_000L;
    private static final long APP_LAUNCH_RESTART_DELAY_MS = 1_800L;

    private static volatile boolean running = false;
    private static volatile long reducedLoadUntilMs = 0L;
    private static long lastRefreshRequestAtMs = 0L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private AlexOfflineWakeDetector offlineDetector;
    private static volatile boolean offlineModeActive = false;
    private PowerManager.WakeLock wakeLock;
    private TextToSpeech tts;
    private AudioManager audioManager;
    private AudioFocusRequest audioFocusRequest;
    private final AudioManager.OnAudioFocusChangeListener audioFocusChangeListener = focusChange -> {
        if (focusChange == AudioManager.AUDIOFOCUS_LOSS) releaseAudioFocus();
    };
    private static volatile AlexWakeWordService activeInstance;
    private volatile boolean ttsReady = false;
    private boolean ttsInitializing = false;
    private Runnable pendingTtsReadyCallback;
    private volatile boolean awaitingTts = false;
    private volatile boolean commandProcessing = false;
    private long followUpUntilMs = 0L;
    private boolean followUpHintShown = false;
    private boolean offlineFallbackLogged = false;
    private String pendingUnlockCommand = null;
    private long pendingUnlockUntilMs = 0L;
    private PowerManager.WakeLock screenWakeLock;
    private boolean powerReceiverRegistered = false;
    private boolean isListening = false;
    private boolean wakeHandledThisCycle = false;
    private long recognizerSessionSequence = 0L;

    private final Runnable restartRunnable = this::ensureListeningLoop;
    private final Runnable commandProcessingTimeoutRunnable = () -> {
        if (!commandProcessing) return;
        commandProcessing = false;
        AlexDiagnosticsLog.record(this, "wake.command_processing_timeout", "");
        if (running && isEnabled(this) && !awaitingTts
                && !AlexNativeTtsBridge.isAnySpeaking()
                && !AlexNativeSpeechBridge.isForegroundListening()) {
            scheduleRestart(COMMAND_PROCESSING_RESTART_MS);
        }
    };

    private final BroadcastReceiver powerReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            final String action = intent != null ? intent.getAction() : "";
            mainHandler.post(() -> {
                if (Intent.ACTION_USER_PRESENT.equals(action)) {
                    executePendingUnlockCommand();
                    return;
                }
                if (Intent.ACTION_POWER_CONNECTED.equals(action)) {
                    mainHandler.postDelayed(() -> {
                        updateNotificationAndWakeLock();
                        ensureListeningLoop();
                    }, 1000L);
                    return;
                }
                updateNotificationAndWakeLock();
                ensureListeningLoop();
            });
        }
    };

    public static void enterAppLaunchCooldown() {
        reducedLoadUntilMs = System.currentTimeMillis() + APP_LAUNCH_REDUCED_LOAD_MS;
    }

    public static boolean isRunning() {
        return running;
    }

    public static boolean isOfflineModeActive() {
        return running && offlineModeActive;
    }

    public static boolean isOfflineModelsAvailable(Context context) {
        if (context == null) return false;
        AlexWakeWordService service = activeInstance;
        if (service != null && service.offlineDetector != null) {
            return service.offlineDetector.isAvailable();
        }
        return new AlexOfflineWakeDetector(context).isAvailable();
    }

    /**
     * Мгновенно освобождает микрофон, когда пользователь нажимает плавающую кнопку
     * (или запускает внешнее распознавание), чтобы не было ERROR_RECOGNIZER_BUSY / ERROR_AUDIO.
     */
    public static void pauseForExternalListening() {
        AlexWakeWordService service = activeInstance;
        if (service == null) return;
        service.mainHandler.post(() -> {
            service.mainHandler.removeCallbacks(service.restartRunnable);
            service.followUpUntilMs = 0L;
            service.followUpHintShown = false;
            service.stopAllListening();
            service.releaseAudioFocus();
            service.scheduleRestart(YIELD_CHECK_MS);
        });
    }

    public static boolean isEnabled(Context context) {
        return prefs(context).getBoolean(KEY_ENABLED, false);
    }

    public static boolean isChargingOnly(Context context) {
        return prefs(context).getBoolean(KEY_CHARGING_ONLY, false);
    }

    public static String getWakeWord(Context context) {
        String raw = prefs(context).getString(KEY_WORD, "алекс");
        if (raw == null || raw.trim().isEmpty()) return "алекс";
        return raw.trim();
    }

    public static int getWakeSensitivity(Context context) {
        return Math.max(15, Math.min(100, prefs(context).getInt(KEY_WAKE_SENSITIVITY, 50)));
    }

    public static String getWakeVoice(Context context) {
        return prefs(context).getString(KEY_VOICE, "male_young");
    }

    public static float getWakeVolume(Context context) {
        return Math.max(0.08f, Math.min(1.0f, prefs(context).getFloat(KEY_WAKE_VOLUME, 0.9f)));
    }

    public static void saveConfig(Context context, boolean enabled, String wakeWord, boolean chargingOnly) {
        saveConfig(context, enabled, wakeWord, chargingOnly, getWakeVoice(context), getWakeVolume(context));
    }

    public static void saveConfig(Context context, boolean enabled, String wakeWord, boolean chargingOnly, String voiceId) {
        saveConfig(context, enabled, wakeWord, chargingOnly, voiceId, getWakeVolume(context));
    }

    public static void saveConfig(Context context, boolean enabled, String wakeWord, boolean chargingOnly, String voiceId, float voiceVolume) {
        saveConfig(context, enabled, wakeWord, chargingOnly, voiceId, voiceVolume, getWakeSensitivity(context));
    }

    public static void saveConfig(Context context, boolean enabled, String wakeWord, boolean chargingOnly, String voiceId, float voiceVolume, int wakeSensitivity) {
        String cleanWord = (wakeWord != null && !wakeWord.trim().isEmpty()) ? wakeWord.trim() : "алекс";
        String cleanVoice = (voiceId != null && !voiceId.trim().isEmpty()) ? voiceId.trim() : "male_young";
        float cleanVolume = Math.max(0.08f, Math.min(1.0f, voiceVolume));
        prefs(context).edit()
                .putBoolean(KEY_ENABLED, enabled)
                .putString(KEY_WORD, cleanWord)
                .putBoolean(KEY_CHARGING_ONLY, chargingOnly)
                .putString(KEY_VOICE, cleanVoice)
                .putFloat(KEY_WAKE_VOLUME, cleanVolume)
                .putInt(KEY_WAKE_SENSITIVITY, Math.max(15, Math.min(100, wakeSensitivity)))
                .apply();
    }

    public static void startServiceCompat(Context context) {
        try {
            Intent intent = new Intent(context, AlexWakeWordService.class);
            intent.setAction(ACTION_START);
            ContextCompat.startForegroundService(context, intent);
        } catch (Throwable t) {
            appendWakeLog(context, "", "Android отклонил запуск фоновой службы: " + t.getClass().getSimpleName(), "wake");
        }
    }

    public static synchronized void refreshServiceCompat(Context context) {
        if (!running || context == null) return;
        long now = System.currentTimeMillis();
        long elapsed = now - lastRefreshRequestAtMs;
        if (lastRefreshRequestAtMs > 0L && elapsed < REFRESH_DEBOUNCE_MS) {
            AlexDiagnosticsLog.record(context, "wake.refresh_ignored_duplicate", "elapsedMs=" + elapsed);
            return;
        }
        lastRefreshRequestAtMs = now;
        try {
            Intent intent = new Intent(context, AlexWakeWordService.class);
            intent.setAction(ACTION_REFRESH);
            context.startService(intent);
        } catch (Throwable t) {
            appendWakeLog(context, "", "Android отклонил обновление фоновой службы: " + t.getClass().getSimpleName(), "wake");
        }
    }

    public static void setCommandProcessing(boolean processing) {
        AlexWakeWordService service = activeInstance;
        if (service == null) return;
        service.mainHandler.post(() -> service.updateCommandProcessing(processing));
    }

    private void updateCommandProcessing(boolean processing) {
        if (commandProcessing == processing) return;
        commandProcessing = processing;
        mainHandler.removeCallbacks(commandProcessingTimeoutRunnable);
        if (processing) {
            mainHandler.removeCallbacks(restartRunnable);
            stopAllListening();
            AlexDiagnosticsLog.record(this, "wake.command_processing_started", "");
            mainHandler.postDelayed(commandProcessingTimeoutRunnable, COMMAND_PROCESSING_SAFETY_MS);
            return;
        }
        AlexDiagnosticsLog.record(this, "wake.command_processing_finished", "");
        if (running && isEnabled(this) && !awaitingTts
                && !AlexNativeTtsBridge.isAnySpeaking()
                && !AlexNativeSpeechBridge.isForegroundListening()) {
            scheduleRestart(COMMAND_PROCESSING_RESTART_MS);
        }
    }

    public static void stopServiceCompat(Context context) {
        try {
            Intent intent = new Intent(context, AlexWakeWordService.class);
            intent.setAction(ACTION_STOP);
            context.stopService(intent);
        } catch (Throwable ignored) {
        }
    }

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static synchronized void appendWakeLog(Context context, String heard, String reply, String origin) {
        if (context == null) return;
        String safeHeard = heard != null ? heard.trim() : "";
        String safeReply = reply != null ? reply.trim() : "";
        if (safeHeard.isEmpty() && safeReply.isEmpty()) return;
        try {
            JSONArray next = new JSONArray();
            JSONObject entry = new JSONObject();
            long now = System.currentTimeMillis();
            entry.put("id", "wake-" + now + "-" + (int) (Math.random() * 10000));
            entry.put("heard", safeHeard);
            entry.put("reply", safeReply);
            entry.put("timestamp", now);
            entry.put("origin", "overlay".equals(origin) ? "overlay" : "wake");
            next.put(entry);

            String existingRaw = prefs(context).getString(KEY_RECENT_WAKE_LOG, "[]");
            JSONArray existing = new JSONArray(existingRaw != null ? existingRaw : "[]");
            for (int i = 0; i < existing.length() && next.length() < MAX_WAKE_LOG_ITEMS; i++) {
                JSONObject item = existing.optJSONObject(i);
                if (item != null) next.put(item);
            }
            prefs(context).edit().putString(KEY_RECENT_WAKE_LOG, next.toString()).apply();
        } catch (Throwable ignored) {
        }
    }

    public static synchronized String getRecentWakeLogJson(Context context) {
        if (context == null) return "[]";
        try {
            String raw = prefs(context).getString(KEY_RECENT_WAKE_LOG, "[]");
            return raw != null && !raw.isEmpty() ? raw : "[]";
        } catch (Throwable ignored) {
            return "[]";
        }
    }

    public static synchronized void clearRecentWakeLog(Context context) {
        if (context == null) return;
        try {
            prefs(context).edit().putString(KEY_RECENT_WAKE_LOG, "[]").apply();
        } catch (Throwable ignored) {
        }
    }

    public static synchronized void saveCustomCommandsJson(Context context, String json) {
        if (context == null) return;
        String safe = (json != null && !json.trim().isEmpty()) ? json.trim() : "[]";
        try {
            // Проверяем, что строка — валидный JSON-массив, прежде чем сохранять.
            new JSONArray(safe);
            prefs(context).edit().putString(KEY_CUSTOM_COMMANDS, safe).apply();
        } catch (Throwable ignored) {
        }
    }

    public static synchronized String getCustomCommandsJson(Context context) {
        if (context == null) return "[]";
        try {
            String raw = prefs(context).getString(KEY_CUSTOM_COMMANDS, "[]");
            return raw != null && !raw.isEmpty() ? raw : "[]";
        } catch (Throwable ignored) {
            return "[]";
        }
    }

    public static JSONObject matchCustomCommandEntry(Context context, String rawText) {
        if (context == null || rawText == null || rawText.trim().isEmpty()) return null;
        String full = rawText.toLowerCase(Locale.ROOT)
                .replace('ё', 'е')
                .replaceAll("[!?.…,;:«»\"()]+", " ")
                .replaceAll("\\s+", " ")
                .trim();
        if (full.isEmpty()) return null;
        String stripped = full.replaceFirst("^(?:алекс|алексей|эй|привет|ну|давай|а ну|пожалуйста|слушай)\\s+", "").trim();
        try {
            JSONArray arr = new JSONArray(getCustomCommandsJson(context));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj == null) continue;
                String phrase = obj.optString("phrase", "")
                        .toLowerCase(Locale.ROOT)
                        .replace('ё', 'е')
                        .replaceAll("[!?.…,;:«»\"()]+", " ")
                        .replaceAll("\\s+", " ")
                        .trim();
                String action = obj.optString("action", "").trim();
                if (phrase.isEmpty() || action.isEmpty()) continue;
                if (full.equals(phrase) || stripped.equals(phrase)) {
                    return obj;
                }
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    public static String matchCustomCommandAction(Context context, String rawText) {
        JSONObject entry = matchCustomCommandEntry(context, rawText);
        if (entry == null) return null;
        String action = entry.optString("action", "").trim();
        return action.isEmpty() ? null : action;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        AlexDiagnosticsLog.record(this, "wake.service_create", "");
        activeInstance = this;
        AlexAccessibilityService.requestOverlaySync();
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        offlineDetector = new AlexOfflineWakeDetector(this);
        AlexNativeTtsBridge.preloadWakeVoice(this, getWakeVoice(this));
        createNotificationChannel();
        registerPowerReceiver();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;
        AlexDiagnosticsLog.record(this, "wake.service_start_command", "action=" + action + " enabled=" + isEnabled(this));
        if (ACTION_STOP.equals(action)) {
            saveConfig(this, false, getWakeWord(this), isChargingOnly(this));
            stopSelfCleanly();
            return START_NOT_STICKY;
        }

        if (!isEnabled(this)) {
            stopSelfCleanly();
            return START_NOT_STICKY;
        }
        if (!hasMicPermission()) {
            appendWakeLog(this, "", "Фоновая служба не получила разрешение Android RECORD_AUDIO.", "wake");
            stopSelfCleanly();
            return START_NOT_STICKY;
        }

        if (!startAsForeground(buildNotification(getStatusText()))) {
            return START_NOT_STICKY;
        }
        updateNotificationAndWakeLock();
        if (ACTION_REFRESH.equals(action)
                && (isListening || isOfflineListening() || awaitingTts || commandProcessing
                || AlexNativeSpeechBridge.isForegroundListening()
                || AlexNativeTtsBridge.isAnySpeaking())) {
            if (offlineDetector != null) {
                offlineDetector.updateSensitivity(getWakeSensitivity(this));
            }
            AlexDiagnosticsLog.record(this, "wake.refresh_ignored_busy",
                    "listening=" + isListening + " offline=" + isOfflineListening()
                            + " awaitingTts=" + awaitingTts
                            + " commandProcessing=" + commandProcessing);
            return START_STICKY;
        }
        scheduleRestart(250L);
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // Пользователь смахнул Алекс из списка недавних приложений —
        // немедленно убираем синюю плавающую кнопку и останавливаем автопролистывание.
        AlexDiagnosticsLog.record(this, "wake.service_task_removed", "");
        AlexAccessibilityService.setTaskDismissed(true);
        AlexAccessibilityService.stopAutoSwipeStatic();
        stopSelfCleanly();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        running = false;
        AlexDiagnosticsLog.record(this, "wake.service_destroy", "enabled=" + isEnabled(this) + " activeInstance=" + (activeInstance == this));
        if (activeInstance == this) activeInstance = null;
        AlexAccessibilityService.requestOverlaySync();
        awaitingTts = false;
        commandProcessing = false;
        followUpUntilMs = 0L;
        followUpHintShown = false;
        pendingUnlockCommand = null;
        pendingUnlockUntilMs = 0L;
        releaseAudioFocus();
        mainHandler.removeCallbacksAndMessages(null);
        stopAllListening();
        if (offlineDetector != null) {
            offlineDetector.release();
            offlineDetector = null;
        }
        offlineModeActive = false;
        shutdownTts();
        if (!MainActivity.isActivityAlive()) AlexNativeTtsBridge.releaseActive();
        releaseScreenWakeLock();
        releaseWakeLock();
        unregisterPowerReceiver();
        super.onDestroy();
    }

    private void stopSelfCleanly() {
        running = false;
        offlineModeActive = false;
        AlexDiagnosticsLog.record(this, "wake.service_stop_cleanly", "enabled=" + isEnabled(this) + " micPermission=" + hasMicPermission() + " chargingOnly=" + isChargingOnly(this) + " charging=" + isDeviceCharging());
        followUpUntilMs = 0L;
        followUpHintShown = false;
        pendingUnlockCommand = null;
        pendingUnlockUntilMs = 0L;
        AlexAccessibilityService.stopAutoSwipeStatic();
        AlexAccessibilityService.requestOverlaySync();
        releaseAudioFocus();
        mainHandler.removeCallbacksAndMessages(null);
        stopAllListening();
        releaseScreenWakeLock();
        releaseWakeLock();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        stopSelf();
    }

    private boolean startAsForeground(Notification notification) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                        NOTIFICATION_ID,
                        notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                );
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            return true;
        } catch (Throwable typedError) {
            // Совместимый overload использует foregroundServiceType из AndroidManifest.xml.
            // Это сохраняет тип microphone, заданный для AlexWakeWordService в манифесте.
            try {
                startForeground(NOTIFICATION_ID, notification);
                appendWakeLog(this, "", "Фоновая служба запущена через совместимый режим Android после ошибки typed start: " + typedError.getClass().getSimpleName(), "wake");
                return true;
            } catch (Throwable fallbackError) {
                appendWakeLog(this, "", "Не удалось запустить фоновую службу микрофона: " + typedError.getClass().getSimpleName() + " / " + fallbackError.getClass().getSimpleName(), "wake");
                stopSelfCleanly();
                return false;
            }
        }
    }

    private String getStatusText() {
        String name = getWakeWord(this);
        if (isChargingOnly(this) && !isDeviceCharging()) {
            return "Жду подключения зарядки (имя: «" + name + "»)";
        }
        return "Слушаю имя «" + name + "»";
    }

    private void updateNotificationAndWakeLock() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(NOTIFICATION_ID, buildNotification(getStatusText()));
        }
        if (isChargingOnly(this) && !isDeviceCharging()) {
            releaseWakeLock();
        } else {
            acquireWakeLock();
        }
    }

    private Notification buildNotification(String text) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent openPending = PendingIntent.getActivity(this, 0, openIntent, piFlags);

        Intent stopIntent = new Intent(this, AlexWakeWordService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPending = PendingIntent.getService(this, 1, stopIntent, piFlags);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentTitle("Алекс работает в фоне")
                .setContentText(text)
                .setContentIntent(openPending)
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .addAction(android.R.drawable.ic_media_pause, "Пауза", stopPending)
                .build();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "Фоновый отклик на имя",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Постоянное уведомление, пока Алекс ждёт вызова по имени.");
            channel.setShowBadge(false);
            nm.createNotificationChannel(channel);

            NotificationChannel lockChannel = new NotificationChannel(
                    LOCK_ALERT_CHANNEL_ID,
                    "Сообщения на экране блокировки",
                    NotificationManager.IMPORTANCE_HIGH
            );
            lockChannel.setDescription("Показывает ответы и команды Алекса поверх экрана блокировки.");
            lockChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            lockChannel.setShowBadge(false);
            nm.createNotificationChannel(lockChannel);
        }
    }

    private void showLockScreenNotice(String title, String body) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            Intent openIntent = new Intent(this, MainActivity.class);
            openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            openIntent.putExtra(EXTRA_DISMISS_KEYGUARD, true);
            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                piFlags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent openPending = PendingIntent.getActivity(this, 2, openIntent, piFlags);

            Notification notification = new NotificationCompat.Builder(this, LOCK_ALERT_CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                    .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setAutoCancel(true)
                    .setTimeoutAfter(45_000L)
                    .setContentIntent(openPending)
                    .build();
            nm.notify(LOCK_ALERT_NOTIFICATION_ID, notification);
        } catch (Throwable ignored) {
        }
    }

    private void clearLockScreenNotice() {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(LOCK_ALERT_NOTIFICATION_ID);
        } catch (Throwable ignored) {
        }
    }

    private void wakeScreenBriefly() {
        try {
            releaseScreenWakeLock();
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && !pm.isInteractive()) {
                screenWakeLock = pm.newWakeLock(
                        PowerManager.SCREEN_BRIGHT_WAKE_LOCK
                                | PowerManager.ACQUIRE_CAUSES_WAKEUP
                                | PowerManager.ON_AFTER_RELEASE,
                        "alexmob:screen_wake"
                );
                screenWakeLock.setReferenceCounted(false);
                screenWakeLock.acquire(8_000L);
            }
        } catch (Throwable ignored) {
        }
    }

    private void releaseScreenWakeLock() {
        if (screenWakeLock != null) {
            try {
                if (screenWakeLock.isHeld()) screenWakeLock.release();
            } catch (Throwable ignored) {
            }
            screenWakeLock = null;
        }
    }

    public static void onScreenUnlockedFromActivity() {
        AlexWakeWordService service = activeInstance;
        if (service == null) return;
        service.mainHandler.post(service::executePendingUnlockCommand);
    }

    private void executePendingUnlockCommand() {
        clearLockScreenNotice();
        String cmd = pendingUnlockCommand;
        long until = pendingUnlockUntilMs;
        pendingUnlockCommand = null;
        pendingUnlockUntilMs = 0L;
        if (cmd == null || cmd.trim().isEmpty()) return;
        if (System.currentTimeMillis() > until) return;
        final String safeCmd = cmd.trim();
        mainHandler.postDelayed(() -> {
            if (!AlexAccessibilityService.executeCommandFromWake(safeCmd)) {
                openMainActivity(false, safeCmd);
            }
        }, 350L);
    }

    private void acquireWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) return;
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "alexmob:wakeword");
                wakeLock.setReferenceCounted(false);
                wakeLock.acquire(10 * 60 * 1000L);
            }
        } catch (Throwable ignored) {
        }
    }

    private void releaseWakeLock() {
        if (wakeLock != null) {
            try {
                if (wakeLock.isHeld()) wakeLock.release();
            } catch (Throwable ignored) {
            }
            wakeLock = null;
        }
    }

    private void registerPowerReceiver() {
        if (powerReceiverRegistered) return;
        try {
            IntentFilter filter = new IntentFilter();
            filter.addAction(Intent.ACTION_POWER_CONNECTED);
            filter.addAction(Intent.ACTION_POWER_DISCONNECTED);
            filter.addAction(Intent.ACTION_USER_PRESENT);
            registerReceiver(powerReceiver, filter);
            powerReceiverRegistered = true;
        } catch (Throwable ignored) {
        }
    }

    private void unregisterPowerReceiver() {
        if (!powerReceiverRegistered) return;
        try {
            unregisterReceiver(powerReceiver);
        } catch (Throwable ignored) {
        }
        powerReceiverRegistered = false;
    }

    private boolean isDeviceCharging() {
        try {
            Intent status = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (status == null) return false;
            int plugged = status.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0);
            if (plugged > 0) return true;
            int state = status.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
            return state == BatteryManager.BATTERY_STATUS_CHARGING
                    || state == BatteryManager.BATTERY_STATUS_FULL;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private boolean hasMicPermission() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED;
    }

    private void scheduleRestart(long delayMs) {
        if (!running || !isEnabled(this) || commandProcessing) return;
        if (System.currentTimeMillis() < reducedLoadUntilMs) {
            delayMs = Math.max(delayMs, APP_LAUNCH_RESTART_DELAY_MS);
        }
        mainHandler.removeCallbacks(restartRunnable);
        Log.i(TAG, "event=restart_scheduled delayMs=" + delayMs
                + " followUp=" + isInFollowUp() + " listening=" + isListening);
        AlexDiagnosticsLog.record(this, "wake.restart_scheduled", "delayMs=" + delayMs
                + " followUp=" + isInFollowUp() + " listening=" + isListening);
        mainHandler.postDelayed(restartRunnable, delayMs);
    }

    private boolean isOfflineListening() {
        return offlineDetector != null && offlineDetector.isListening();
    }

    private void stopOfflineDetector() {
        offlineModeActive = false;
        if (offlineDetector != null) {
            offlineDetector.stop();
        }
    }

    private void stopAllListening() {
        destroyRecognizer();
        stopOfflineDetector();
    }

    private void ensureListeningLoop() {
        if (!running || !isEnabled(this)) {
            stopSelfCleanly();
            return;
        }
        if (!hasMicPermission()) {
            stopSelfCleanly();
            return;
        }
        if (isChargingOnly(this) && !isDeviceCharging()) {
            stopAllListening();
            return;
        }
        if (commandProcessing) {
            stopAllListening();
            return;
        }
        // Не мешаем активной кнопке микрофона внутри Алекса или плавающей кнопке!
        if (AlexNativeSpeechBridge.isForegroundListening()
                || AlexAccessibilityService.isOverlayListening()) {
            stopAllListening();
            scheduleRestart(YIELD_CHECK_MS);
            return;
        }
        if (awaitingTts || AlexNativeTtsBridge.isAnySpeaking()) {
            stopAllListening();
            return;
        }
        if (followUpUntilMs > 0L && !isInFollowUp()) {
            followUpUntilMs = 0L;
            followUpHintShown = false;
            releaseAudioFocus();
        }

        // Обновляем WakeLock при необходимости.
        acquireWakeLock();

        // После «Я слушаю» запускаем одноразовый SpeechRecognizer для точной записи команды/вопроса.
        if (isInFollowUp()) {
            stopOfflineDetector();
            if (isListening) return;
            if (!SpeechRecognizer.isRecognitionAvailable(this)) {
                AlexDiagnosticsLog.record(this, "wake.recognition_unavailable", "followUp=true");
                followUpUntilMs = 0L;
                followUpHintShown = false;
                releaseAudioFocus();
                AlexAccessibilityService.resumeMediaIfPausedByAlex(this, true);
                scheduleRestart(RESTART_ERROR_MS);
                return;
            }
            startRecognizerOnce();
            return;
        }

        // В обычном фоновом ожидании имени используем тихий AudioRecord + Silero VAD + sherpa-onnx.
        // Никаких системных писков SpeechRecognizer и постоянной отправки речи в Google.
        if (offlineDetector != null && offlineDetector.isAvailable()) {
            destroyRecognizer();
            if (offlineDetector.isListening()) {
                offlineModeActive = true;
                return;
            }
            startOfflineWakeListening();
            return;
        }

        if (!offlineFallbackLogged) {
            offlineFallbackLogged = true;
            AlexDiagnosticsLog.record(this, "wake.offline_models_missing", "fallback=speech_recognizer");
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            AlexDiagnosticsLog.record(this, "wake.recognition_unavailable", "");
            scheduleRestart(RESTART_ERROR_MS);
            return;
        }
        if (isListening) return;
        startRecognizerOnce();
    }

    private void startOfflineWakeListening() {
        if (offlineDetector == null) return;
        offlineModeActive = true;
        boolean started = offlineDetector.start(getWakeSensitivity(this), new AlexOfflineWakeDetector.Callback() {
            @Override
            public void onStarted(long sessionId) {
                offlineModeActive = true;
                Log.i(TAG, "event=offline_wake_started id=" + sessionId);
            }

            @Override
            public void onSegmentRecognized(long sessionId, String text, long durationMs, long decodeMs) {
                if (!running || !isEnabled(AlexWakeWordService.this)
                        || awaitingTts || commandProcessing || isInFollowUp()
                        || AlexNativeTtsBridge.isAnySpeaking()
                        || AlexNativeSpeechBridge.isForegroundListening()
                        || AlexAccessibilityService.isOverlayListening()) {
                    return;
                }
                String cmd = extractCommandIfWakeWord(text, getWakeWord(AlexWakeWordService.this));
                AlexDiagnosticsLog.record(AlexWakeWordService.this, "wake.offline_segment_checked",
                        "durationMs=" + durationMs + " decodeMs=" + decodeMs
                                + " textLength=" + text.length()
                                + " matched=" + (cmd != null)
                                + " commandLength=" + (cmd != null ? cmd.length() : 0));
                if (cmd == null) return;

                stopOfflineDetector();
                if (cmd.isEmpty()) {
                    handleBareWakeWithAck();
                } else {
                    playWakeChime(false);
                    boolean handledAsync = handleWakeActivation(cmd);
                    if (!handledAsync && running && isEnabled(AlexWakeWordService.this)) {
                        scheduleRestart(RESTART_NORMAL_MS);
                    }
                }
            }

            @Override
            public void onError(long sessionId, String reason) {
                offlineModeActive = false;
                Log.w(TAG, "event=offline_wake_error id=" + sessionId + " reason=" + reason);
                AlexDiagnosticsLog.record(AlexWakeWordService.this, "wake.offline_audio_error",
                        "id=" + sessionId + " reason=" + reason);
                if ("security_exception".equals(reason)) {
                    appendWakeLog(AlexWakeWordService.this, "",
                            "Android запретил тихой службе доступ к микрофону.", "wake");
                    stopSelfCleanly();
                    return;
                }
                if (running && isEnabled(AlexWakeWordService.this) && !commandProcessing && !awaitingTts) {
                    scheduleRestart(RESTART_ERROR_MS);
                }
            }
        });
        if (!started) {
            offlineModeActive = false;
            AlexDiagnosticsLog.record(this, "wake.offline_start_returned_false", "");
            if (SpeechRecognizer.isRecognitionAvailable(this)) {
                startRecognizerOnce();
            } else {
                scheduleRestart(RESTART_ERROR_MS);
            }
        }
    }

    private boolean isInFollowUp() {
        return followUpUntilMs > 0L && System.currentTimeMillis() < followUpUntilMs;
    }

    private void initTts(Runnable onReady) {
        if (ttsReady && tts != null) {
            if (onReady != null) onReady.run();
            return;
        }
        if (ttsInitializing) {
            pendingTtsReadyCallback = onReady;
            return;
        }
        ttsInitializing = true;
        pendingTtsReadyCallback = onReady;
        try {
            tts = new TextToSpeech(this, status -> {
                ttsInitializing = false;
                if (status == TextToSpeech.SUCCESS && tts != null) {
                    try {
                        tts.setLanguage(new Locale("ru", "RU"));
                        tts.setSpeechRate(1.04f);
                        ttsReady = true;
                    } catch (Throwable ignored) {
                        ttsReady = false;
                    }
                } else {
                    ttsReady = false;
                }
                Runnable callback = pendingTtsReadyCallback;
                pendingTtsReadyCallback = null;
                if (callback != null) mainHandler.post(callback);
            });
        } catch (Throwable ignored) {
            ttsInitializing = false;
            ttsReady = false;
            Runnable callback = pendingTtsReadyCallback;
            pendingTtsReadyCallback = null;
            if (callback != null) mainHandler.post(callback);
        }
    }

    private void shutdownTts() {
        ttsReady = false;
        ttsInitializing = false;
        pendingTtsReadyCallback = null;
        if (tts != null) {
            try {
                tts.stop();
            } catch (Throwable ignored) {
            }
            try {
                tts.shutdown();
            } catch (Throwable ignored) {
            }
            tts = null;
        }
    }

    private void playWakeChime(boolean doubleChime) {
        AlexDiagnosticsLog.record(this, "wake.chime_requested", "double=" + doubleChime);
        new Thread(() -> {
            ToneGenerator tone = null;
            try {
                tone = new ToneGenerator(AudioManager.STREAM_MUSIC, 60);
                AlexDiagnosticsLog.record(this, "wake.chime_started", "double=" + doubleChime);
                tone.startTone(ToneGenerator.TONE_PROP_BEEP, 95);
                if (doubleChime) {
                    Thread.sleep(110);
                    tone.startTone(ToneGenerator.TONE_PROP_ACK, 120);
                }
                Thread.sleep(160);
            } catch (Throwable ignored) {
            } finally {
                if (tone != null) {
                    try {
                        tone.release();
                    } catch (Throwable ignored) {
                    }
                }
            }
        }).start();
    }

    private void speakAckAndThen(String text, Runnable after) {
        awaitingTts = true;
        final boolean[] done = new boolean[]{false};
        final Runnable finish = () -> {
            if (done[0]) return;
            done[0] = true;
            awaitingTts = false;
            mainHandler.removeCallbacks(restartRunnable);
            mainHandler.postDelayed(after, POST_TTS_COOLDOWN_MS);
        };
        mainHandler.postDelayed(finish, TTS_SAFETY_MS);
        boolean piperStarted = AlexNativeTtsBridge.speakWakeAck(
                this, text, getWakeVoice(this), getWakeVolume(this), () -> mainHandler.post(finish)
        );
        if (piperStarted) return;

        if (!ttsReady || tts == null) {
            initTts(() -> {
                if (!done[0]) speakSystemTts(text, finish);
            });
            return;
        }
        speakSystemTts(text, finish);
    }

    private void speakSystemTts(String text, Runnable finish) {
        if (!ttsReady || tts == null) {
            mainHandler.postDelayed(finish, 260L);
            return;
        }
        try {
            final String uttId = "alex_wake_ack_" + System.currentTimeMillis();
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override
                public void onStart(String utteranceId) {}

                @Override
                public void onDone(String utteranceId) {
                    if (uttId.equals(utteranceId)) {
                        mainHandler.postDelayed(finish, 120L);
                    }
                }

                @Override
                public void onError(String utteranceId) {
                    if (uttId.equals(utteranceId)) {
                        mainHandler.post(finish);
                    }
                }
            });
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                Bundle params = new Bundle();
                params.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC);
                params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, getWakeVolume(this));
                int res = tts.speak(text, TextToSpeech.QUEUE_FLUSH, params, uttId);
                if (res != TextToSpeech.SUCCESS) {
                    mainHandler.postDelayed(finish, 240L);
                }
            } else {
                HashMap<String, String> map = new HashMap<>();
                map.put(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, uttId);
                map.put(TextToSpeech.Engine.KEY_PARAM_STREAM, String.valueOf(AudioManager.STREAM_MUSIC));
                map.put(TextToSpeech.Engine.KEY_PARAM_VOLUME, String.valueOf(getWakeVolume(this)));
                int res = tts.speak(text, TextToSpeech.QUEUE_FLUSH, map);
                if (res != TextToSpeech.SUCCESS) {
                    mainHandler.postDelayed(finish, 240L);
                }
            }
        } catch (Throwable ignored) {
            mainHandler.postDelayed(finish, 240L);
        }
    }

    private void startRecognizerOnce() {
        destroyRecognizer();
        wakeHandledThisCycle = false;
        final long sessionId = ++recognizerSessionSequence;
        final long sessionStartedAtMs = System.currentTimeMillis();
        Log.i(TAG, "event=session_start id=" + sessionId + " followUp=" + isInFollowUp());
        AlexDiagnosticsLog.record(this, "wake.session_start", "id=" + sessionId + " followUp=" + isInFollowUp());
        try {
            recognizer = SpeechRecognizer.createSpeechRecognizer(this);
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override
                public void onReadyForSpeech(Bundle params) {
                    isListening = true;
                    Log.i(TAG, "event=ready id=" + sessionId + " elapsedMs="
                            + (System.currentTimeMillis() - sessionStartedAtMs));
                    AlexDiagnosticsLog.record(AlexWakeWordService.this, "wake.ready", "id=" + sessionId
                            + " elapsedMs=" + (System.currentTimeMillis() - sessionStartedAtMs));
                    if (isInFollowUp() && !followUpHintShown) {
                        followUpHintShown = true;
                        AlexAccessibilityService.showOverlayHint("Говорите — слушаю…", 2000L);
                    }
                }

                @Override
                public void onBeginningOfSpeech() {
                    Log.i(TAG, "event=beginning_of_speech id=" + sessionId + " elapsedMs="
                            + (System.currentTimeMillis() - sessionStartedAtMs));
                    AlexDiagnosticsLog.record(AlexWakeWordService.this, "wake.beginning_of_speech", "id=" + sessionId
                            + " elapsedMs=" + (System.currentTimeMillis() - sessionStartedAtMs));
                }

                @Override
                public void onRmsChanged(float rmsdB) {}

                @Override
                public void onBufferReceived(byte[] buffer) {}

                @Override
                public void onEndOfSpeech() {
                    Log.i(TAG, "event=end_of_speech id=" + sessionId + " elapsedMs="
                            + (System.currentTimeMillis() - sessionStartedAtMs));
                    AlexDiagnosticsLog.record(AlexWakeWordService.this, "wake.end_of_speech", "id=" + sessionId
                            + " elapsedMs=" + (System.currentTimeMillis() - sessionStartedAtMs));
                }

                @Override
                public void onError(int error) {
                    Log.w(TAG, "event=error id=" + sessionId + " code=" + error
                            + " name=" + speechErrorName(error) + " elapsedMs="
                            + (System.currentTimeMillis() - sessionStartedAtMs));
                    AlexDiagnosticsLog.record(AlexWakeWordService.this, "wake.error", "id=" + sessionId
                            + " code=" + error + " name=" + speechErrorName(error)
                            + " elapsedMs=" + (System.currentTimeMillis() - sessionStartedAtMs));
                    isListening = false;
                    destroyRecognizer();
                    if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                        appendWakeLog(AlexWakeWordService.this, "", "Android запретил фоновой службе доступ к микрофону (ERROR_INSUFFICIENT_PERMISSIONS).", "wake");
                        stopSelfCleanly();
                        return;
                    }
                    if (error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) {
                        if (!isInFollowUp()) releaseAudioFocus();
                        scheduleRestart(isInFollowUp() ? 700L : RESTART_BUSY_MS);
                        return;
                    }
                    if (error == SpeechRecognizer.ERROR_NO_MATCH
                            || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                        // Если после «Я слушаю» тишина — не зацикливаем пищащий SpeechRecognizer,
                        // а тихо возвращаемся в фоновое ожидание имени через AudioRecord + sherpa-onnx.
                        if (isInFollowUp()) {
                            followUpUntilMs = 0L;
                            followUpHintShown = false;
                            releaseAudioFocus();
                            AlexAccessibilityService.resumeMediaIfPausedByAlex(AlexWakeWordService.this, true);
                            scheduleRestart(600L);
                            return;
                        }
                        releaseAudioFocus();
                        scheduleRestart(RESTART_NORMAL_MS);
                        return;
                    }
                    if (isInFollowUp()) {
                        followUpUntilMs = 0L;
                        followUpHintShown = false;
                        releaseAudioFocus();
                        AlexAccessibilityService.resumeMediaIfPausedByAlex(AlexWakeWordService.this, true);
                        scheduleRestart(900L);
                        return;
                    }
                    releaseAudioFocus();
                    scheduleRestart(RESTART_ERROR_MS);
                }

                @Override
                public void onPartialResults(Bundle partialResults) {
                    ArrayList<String> matches =
                            partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    String first = matches != null && !matches.isEmpty() ? matches.get(0) : null;
                    Log.i(TAG, "event=partial_results id=" + sessionId + " count="
                            + (matches != null ? matches.size() : 0) + " firstLength="
                            + (first != null ? first.length() : 0) + " elapsedMs="
                            + (System.currentTimeMillis() - sessionStartedAtMs));
                    AlexDiagnosticsLog.record(AlexWakeWordService.this, "wake.partial_results", "id=" + sessionId
                            + " count=" + (matches != null ? matches.size() : 0)
                            + " firstLength=" + (first != null ? first.length() : 0)
                            + " elapsedMs=" + (System.currentTimeMillis() - sessionStartedAtMs));
                    if (wakeHandledThisCycle || isInFollowUp()) return;
                    if (matches != null && !matches.isEmpty()) {
                        String heard = matches.get(0);
                        // На частичном результате реагируем сразу только на голое обращение «Алекс».
                        String cmd = extractCommandIfWakeWord(heard, getWakeWord(AlexWakeWordService.this));
                        AlexDiagnosticsLog.record(AlexWakeWordService.this, "wake.partial_keyword_check",
                                "matched=" + (cmd != null) + " commandLength=" + (cmd != null ? cmd.length() : 0));
                        if (cmd != null && !cmd.isEmpty()) {
                            AlexAccessibilityService.pauseActiveMediaIfPlaying(AlexWakeWordService.this);
                            requestTransientDuckFocus();
                        }
                        if (cmd != null && cmd.isEmpty()) {
                            wakeHandledThisCycle = true;
                            destroyRecognizer();
                            handleBareWakeWithAck();
                        }
                    }
                }

                @Override
                public void onResults(Bundle results) {
                    isListening = false;
                    ArrayList<String> matches =
                            results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    String first = matches != null && !matches.isEmpty() ? matches.get(0) : null;
                    Log.i(TAG, "event=results id=" + sessionId + " count="
                            + (matches != null ? matches.size() : 0) + " firstLength="
                            + (first != null ? first.length() : 0) + " elapsedMs="
                            + (System.currentTimeMillis() - sessionStartedAtMs));
                    AlexDiagnosticsLog.record(AlexWakeWordService.this, "wake.results", "id=" + sessionId
                            + " count=" + (matches != null ? matches.size() : 0)
                            + " firstLength=" + (first != null ? first.length() : 0)
                            + " elapsedMs=" + (System.currentTimeMillis() - sessionStartedAtMs));
                    destroyRecognizer();
                    if (!wakeHandledThisCycle && matches != null && !matches.isEmpty()) {
                        String heard = matches.get(0);
                        if (isInFollowUp()) {
                            // Сначала предпочитаем точную команду (свою, системную или действие Accessibility),
                            // а если сказан обычный вопрос («1 плюс 1», «какая погода», «поставь таймер») —
                            // тоже принимаем его, а не отклоняем.
                            String bestMatch = null;
                            String firstMeaningful = null;
                            for (String candidate : matches) {
                                if (candidate == null) continue;
                                String stripped = extractCommandIfWakeWord(candidate, getWakeWord(AlexWakeWordService.this));
                                String possible = (stripped != null ? stripped : candidate).trim();
                                if (possible.isEmpty()) continue;
                                if (firstMeaningful == null && possible.length() >= 2) {
                                    firstMeaningful = possible;
                                }
                                String norm = normalizeWakeText(possible);
                                String customAct = matchCustomCommandAction(AlexWakeWordService.this, possible);
                                if (customAct != null
                                        || isUnloadModelCommand(norm)
                                        || isStandbyCommand(norm)
                                        || AlexAccessibilityService.canExecuteCommandFromWake(possible)) {
                                    bestMatch = possible;
                                    break;
                                }
                            }
                            if (bestMatch == null) {
                                bestMatch = firstMeaningful;
                            }
                            followUpUntilMs = 0L;
                            followUpHintShown = false;
                            if (bestMatch == null) {
                                AlexDiagnosticsLog.record(AlexWakeWordService.this, "wake.follow_up_result_rejected",
                                        "count=" + matches.size());
                                releaseAudioFocus();
                                AlexAccessibilityService.resumeMediaIfPausedByAlex(AlexWakeWordService.this, true);
                                scheduleRestart(600L);
                                return;
                            }
                            wakeHandledThisCycle = true;
                            playWakeChime(false);
                            boolean handledAsync = handleWakeActivation(bestMatch);
                            if (!handledAsync && running && isEnabled(AlexWakeWordService.this)) {
                                scheduleRestart(RESTART_NORMAL_MS);
                            }
                            return;
                        }
                        String cmd = null;
                        for (String candidate : matches) {
                            String candidateCommand = extractCommandIfWakeWord(
                                    candidate, getWakeWord(AlexWakeWordService.this));
                            if (candidateCommand != null) {
                                cmd = candidateCommand;
                                break;
                            }
                        }
                        AlexDiagnosticsLog.record(AlexWakeWordService.this, "wake.final_keyword_check",
                                "matched=" + (cmd != null) + " commandLength=" + (cmd != null ? cmd.length() : 0));
                        if (cmd != null) {
                            wakeHandledThisCycle = true;
                            if (cmd.isEmpty()) {
                                handleBareWakeWithAck();
                            } else {
                                playWakeChime(false);
                                boolean handledAsync = handleWakeActivation(cmd);
                                if (!handledAsync && running && isEnabled(AlexWakeWordService.this)) {
                                    scheduleRestart(RESTART_NORMAL_MS);
                                }
                            }
                            return;
                        }
                    }
                    if (isInFollowUp()) {
                        followUpUntilMs = 0L;
                        followUpHintShown = false;
                        releaseAudioFocus();
                        AlexAccessibilityService.resumeMediaIfPausedByAlex(AlexWakeWordService.this, true);
                        scheduleRestart(600L);
                        return;
                    }
                    releaseAudioFocus();
                    scheduleRestart(RESTART_NORMAL_MS);
                }

                @Override
                public void onEvent(int eventType, Bundle params) {
                    Log.i(TAG, "event=recognizer_event id=" + sessionId + " eventType=" + eventType);
                }
            });

            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ru-RU");
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "ru-RU");
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
            intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
            // Увеличенная пауза, чтобы пользователь успевал подумать и договорить длинную фразу.
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 6500L);
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 5000L);
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 2500L);

            isListening = true;
            Log.i(TAG, "event=start_listening id=" + sessionId + " language=ru-RU");
            recognizer.startListening(intent);
        } catch (Throwable error) {
            Log.e(TAG, "event=start_exception id=" + sessionId + " type="
                    + error.getClass().getSimpleName(), error);
            AlexDiagnosticsLog.record(this, "wake.start_exception", "id=" + sessionId
                    + " type=" + error.getClass().getSimpleName());
            isListening = false;
            destroyRecognizer();
            if (error instanceof SecurityException) {
                appendWakeLog(this, "", "Android отклонил запуск фонового микрофона: " + String.valueOf(error.getMessage()), "wake");
                stopSelfCleanly();
                return;
            }
            scheduleRestart(RESTART_ERROR_MS);
        }
    }

    private String speechErrorName(int error) {
        switch (error) {
            case SpeechRecognizer.ERROR_AUDIO: return "ERROR_AUDIO";
            case SpeechRecognizer.ERROR_CLIENT: return "ERROR_CLIENT";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: return "ERROR_INSUFFICIENT_PERMISSIONS";
            case SpeechRecognizer.ERROR_NETWORK: return "ERROR_NETWORK";
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: return "ERROR_NETWORK_TIMEOUT";
            case SpeechRecognizer.ERROR_NO_MATCH: return "ERROR_NO_MATCH";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY: return "ERROR_RECOGNIZER_BUSY";
            case SpeechRecognizer.ERROR_SERVER: return "ERROR_SERVER";
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: return "ERROR_SPEECH_TIMEOUT";
            default: return "ERROR_UNKNOWN";
        }
    }

    private void destroyRecognizer() {
        isListening = false;
        if (recognizer != null) {
            try {
                recognizer.cancel();
            } catch (Throwable ignored) {
            }
            try {
                recognizer.destroy();
            } catch (Throwable ignored) {
            }
            recognizer = null;
        }
    }

    private String extractCommandIfWakeWord(String raw, String configuredWakeWord) {
        if (raw == null) return null;
        String clean = normalizeWakeText(raw);
        if (clean.isEmpty()) return null;

        String target = normalizeWakeText(configuredWakeWord != null ? configuredWakeWord : "алекс");
        if (target.isEmpty()) target = "алекс";

        String[] heardWords = clean.split(" ");
        String[] targetWords = target.split(" ");
        int sensitivity = getWakeSensitivity(this);
        int cursor = 0;

        for (int start = 0; start + targetWords.length <= heardWords.length; start++) {
            int startIndex = clean.indexOf(heardWords[start], cursor);
            if (startIndex < 0) break;
            cursor = startIndex + heardWords[start].length();

            String prefix = clean.substring(0, startIndex).trim();
            if (start > 0 && (prefix.isEmpty() || prefix.length() > 10)) continue;

            boolean matches = true;
            for (int offset = 0; offset < targetWords.length; offset++) {
                if (!matchesWakeWordToken(heardWords[start + offset], targetWords[offset], sensitivity)) {
                    matches = false;
                    break;
                }
            }
            if (!matches) continue;

            int lastIndex = clean.indexOf(heardWords[start + targetWords.length - 1], startIndex);
            int end = lastIndex + heardWords[start + targetWords.length - 1].length();
            return clean.substring(end).trim();
        }
        return null;
    }

    private String normalizeWakeText(String value) {
        return value.toLowerCase(Locale.ROOT)
                .replace('ё', 'е')
                .replaceAll("[!?.…,;:«»\"()]+", " ")
                .replaceAll("\\s+", " ")
                .trim();
    }

    private boolean matchesWakeWordToken(String heard, String target, int sensitivity) {
        if (heard.equals(target) || matchesDeclinedWakeWord(heard, target)) return true;
        if ("алекс".equals(target) && "аликс".equals(heard)) return true;
        if (sensitivity < 55 || heard.length() < 4 || target.length() < 4) return false;
        int maxDistance = sensitivity >= 80 ? 2 : 1;
        return levenshteinDistance(heard, target, maxDistance) <= maxDistance;
    }

    private boolean matchesDeclinedWakeWord(String heard, String target) {
        if (target.length() < 2) return false;
        String stem = target;
        String[] endings;
        char last = target.charAt(target.length() - 1);
        if (last == 'а') {
            stem = target.substring(0, target.length() - 1);
            endings = new String[]{"а", "у", "е", "ой", "ою", "ы", "ам", "ами"};
        } else if (last == 'я') {
            stem = target.substring(0, target.length() - 1);
            endings = new String[]{"я", "ю", "е", "ей", "и", "ям", "ями"};
        } else if (last == 'й' || last == 'ь') {
            stem = target.substring(0, target.length() - 1);
            endings = new String[]{"й", "я", "ю", "е", "ем", "и", "ей", "ям", "ями"};
        } else {
            endings = new String[]{"а", "у", "е", "ом", "ем", "ы", "и", "ов", "ам", "ами"};
        }
        for (String ending : endings) {
            if ((stem + ending).equals(heard)) return true;
        }
        return false;
    }

    private int levenshteinDistance(String left, String right, int stopAfter) {
        if (Math.abs(left.length() - right.length()) > stopAfter) return stopAfter + 1;
        int[] previous = new int[right.length() + 1];
        int[] current = new int[right.length() + 1];
        for (int j = 0; j <= right.length(); j++) previous[j] = j;
        for (int i = 1; i <= left.length(); i++) {
            current[0] = i;
            int rowMin = current[0];
            for (int j = 1; j <= right.length(); j++) {
                int cost = left.charAt(i - 1) == right.charAt(j - 1) ? 0 : 1;
                current[j] = Math.min(
                        Math.min(current[j - 1] + 1, previous[j] + 1),
                        previous[j - 1] + cost
                );
                rowMin = Math.min(rowMin, current[j]);
            }
            if (rowMin > stopAfter) return stopAfter + 1;
            int[] swap = previous;
            previous = current;
            current = swap;
        }
        return previous[right.length()];
    }

    private final Runnable followUpExpiryResumeRunnable = () -> {
        if (!isInFollowUp()) {
            AlexAccessibilityService.resumeMediaIfPausedByAlex(this, true);
        }
    };

    private void handleBareWakeWithAck() {
        AlexDiagnosticsLog.record(this, "wake.keyword_matched_no_command", "");
        mainHandler.removeCallbacks(restartRunnable);
        mainHandler.removeCallbacks(followUpExpiryResumeRunnable);
        // Сначала ставим медиа на паузу, пока не запросили audio focus и не сбился isMusicActive().
        boolean paused = AlexAccessibilityService.pauseActiveMediaIfPlaying(this);
        requestTransientDuckFocus();
        playWakeChime(true);
        // Даём TikTok/плееру немного времени на фактическую паузу перед фразой «Я слушаю».
        mainHandler.postDelayed(() -> speakAckAndThen("Я слушаю", () -> {
            if (!running || !isEnabled(this)) {
                AlexAccessibilityService.resumeMediaIfPausedByAlex(this, true);
                return;
            }
            followUpUntilMs = System.currentTimeMillis() + FOLLOW_UP_WINDOW_MS;
            followUpHintShown = false;
            mainHandler.postDelayed(followUpExpiryResumeRunnable, FOLLOW_UP_WINDOW_MS + 1200L);
            ensureListeningLoop();
        }), paused ? 380L : 260L);
    }

    /**
     * @return true, если метод сам управляет дальнейшим жизненным циклом службы
     *         (TTS, commandProcessing, остановка или переход в MainActivity);
     *         false, если действие завершилось синхронно и вызывающему нужно вернуть фоновое ожидание.
     */
    private boolean handleWakeActivation(String command) {
        AlexDiagnosticsLog.record(this, "wake.command_handoff", "commandLength=" + (command != null ? command.length() : 0));
        mainHandler.removeCallbacks(followUpExpiryResumeRunnable);
        releaseAudioFocus();
        String safeCmd = command != null ? command.trim() : "";

        String customAction = !safeCmd.isEmpty() ? matchCustomCommandAction(this, safeCmd) : null;

        // 1. Прямые команды управления питанием / памятью работают мгновенно даже при блокировке.
        if (isUnloadModelCommand(safeCmd) || "sys_unload_model".equals(customAction)) {
            appendWakeLog(this, safeCmd, "Останавливаю модель и освобождаю память", "wake");
            AlexAccessibilityService.resumeMediaIfPausedByAlex(this, true);
            AlexNativeLlmBridge.unloadActiveModel();
            openMainActivity(false, "останови модель");
            return false;
        }
        if (isStandbyCommand(safeCmd) || "sys_standby".equals(customAction)) {
            appendWakeLog(this, safeCmd, "Перехожу в ждущий режим", "wake");
            AlexAccessibilityService.resumeMediaIfPausedByAlex(this, false);
            AlexNativeLlmBridge.unloadActiveModel();
            saveConfig(this, false, getWakeWord(this), isChargingOnly(this));
            stopSelfCleanly();
            return true;
        }

        // 1.5. Команды блокировки и разблокировки экрана.
        if (AlexAccessibilityService.isUnlockScreenCommand(safeCmd) || "sys_unlock".equals(customAction)) {
            wakeScreenBriefly();
            if (!isScreenLocked()) {
                appendWakeLog(this, safeCmd, "Экран уже разблокирован", "wake");
                speakAckAndThen("Экран уже разблокирован", () -> {
                    if (running && isEnabled(this)) scheduleRestart(400L);
                });
                return true;
            }
            if (!isKeyguardSecure()) {
                appendWakeLog(this, safeCmd, "Разблокирую экран", "wake");
                speakAckAndThen("Разблокирую экран", () -> {
                    if (!AlexAccessibilityService.swipeUpToUnlock()) {
                        openMainActivityForUnlock();
                    }
                    if (running && isEnabled(this)) scheduleRestart(600L);
                });
                return true;
            }
            String reply = "Для безопасности приложите палец или введите пароль, чтобы разблокировать экран.";
            appendWakeLog(this, safeCmd, reply, "wake");
            showLockScreenNotice("Алекс · Разблокировка", reply);
            openMainActivityForUnlock();
            speakAckAndThen(reply, () -> {
                if (running && isEnabled(this)) scheduleRestart(600L);
            });
            return true;
        }

        if (AlexAccessibilityService.isLockScreenCommand(safeCmd) || "sys_lock".equals(customAction)) {
            if (isScreenLocked()) {
                appendWakeLog(this, safeCmd, "Экран уже заблокирован", "wake");
                showLockScreenNotice("Алекс", "Экран уже заблокирован");
                speakAckAndThen("Экран уже заблокирован", () -> {
                    if (running && isEnabled(this)) scheduleRestart(400L);
                });
                return true;
            }
            AlexAccessibilityService.resumeMediaIfPausedByAlex(this, false);
            boolean locked = AlexAccessibilityService.lockScreen();
            String msg = locked ? "Блокирую экран" : "Включите «Алекс — управление экраном» (Android 9+)";
            appendWakeLog(this, safeCmd, msg, "wake");
            if (!locked) {
                AlexAccessibilityService.showOverlayHint(msg, 2600L);
                speakAckAndThen(msg, () -> {
                    if (running && isEnabled(this)) scheduleRestart(400L);
                });
                return true;
            }
            return false;
        }

        // 1.6. Команды своего чата (открыть чат или прочитать входящее сообщение) открывают интерфейс Алекса.
        if ("alex_open_chat".equals(customAction) || "alex_read_last_message".equals(customAction)) {
            String note = "alex_open_chat".equals(customAction) ? "Открываю свой чат" : "Читаю сообщение из чата";
            appendWakeLog(this, safeCmd, note, "wake");
            AlexAccessibilityService.resumeMediaIfPausedByAlex(this, false);
            openMainActivity(false, safeCmd);
            return false;
        }

        // 1.7. Если экран заблокирован и дана команда (например, «открой TikTok» / «на рабочий стол»):
        //      - без пароля: будим экран, делаем свайп разблокировки и сразу выполняем команду;
        //      - с паролем/отпечатком: будим экран, показываем уведомление на экране блокировки,
        //        открываем запрос разблокировки и выполняем команду сразу после ACTION_USER_PRESENT.
        if (!safeCmd.isEmpty() && isScreenLocked()) {
            wakeScreenBriefly();
            boolean executable = AlexAccessibilityService.canExecuteCommandFromWake(safeCmd);
            if (executable) {
                if (!isKeyguardSecure()) {
                    appendWakeLog(this, safeCmd, "Разблокирую и выполняю: " + safeCmd, "wake");
                    final String cmdToRun = safeCmd;
                    if (!AlexAccessibilityService.swipeUpToUnlock()) {
                        pendingUnlockCommand = cmdToRun;
                        pendingUnlockUntilMs = System.currentTimeMillis() + PENDING_UNLOCK_TTL_MS;
                        openMainActivityForUnlock();
                    } else {
                        mainHandler.postDelayed(() -> AlexAccessibilityService.executeCommandFromWake(cmdToRun), 550L);
                    }
                    speakAckAndThen("Выполняю", () -> {
                        if (running && isEnabled(this)) scheduleRestart(800L);
                    });
                    return true;
                }
                pendingUnlockCommand = safeCmd;
                pendingUnlockUntilMs = System.currentTimeMillis() + PENDING_UNLOCK_TTL_MS;
                String shortCmd = safeCmd.length() > 60 ? safeCmd.substring(0, 60) + "…" : safeCmd;
                String reply = "Подтвердите разблокировку — сразу выполню: " + shortCmd;
                appendWakeLog(this, safeCmd, reply, "wake");
                showLockScreenNotice("Алекс · Жду разблокировки", reply);
                openMainActivityForUnlock();
                speakAckAndThen(reply, () -> {
                    if (running && isEnabled(this)) scheduleRestart(600L);
                });
                return true;
            }
            String shortCmd = safeCmd.length() > 60 ? safeCmd.substring(0, 60) + "…" : safeCmd;
            String reply = "Не понял команду: " + shortCmd + ". Скажите короче: открой TikTok, на рабочий стол или разблокируй экран.";
            appendWakeLog(this, safeCmd, reply, "wake");
            showLockScreenNotice("Алекс · Услышал: «" + shortCmd + "»", reply);
            speakAckAndThen(reply, () -> {
                if (running && isEnabled(this)) scheduleRestart(400L);
            });
            return true;
        }

        // 2. Короткие команды управления экраном (пролистни, нажми, домой, выйди, открой)
        //    выполняются сразу поверх открытого приложения (например, TikTok).
        if (!safeCmd.isEmpty() && AlexAccessibilityService.executeCommandFromWake(safeCmd)) {
            boolean isSwipe = AlexAccessibilityService.isSwipeWakeCommand(safeCmd);
            boolean isAutoSwipe = AlexAccessibilityService.isAutoSwipeCommand(safeCmd);
            boolean leaves = AlexAccessibilityService.isLeavingAppCommand(safeCmd);
            // Для автопролистывания управление возобновлением видео выполняет сам handleOverlayVoiceCommand().
            if (isAutoSwipe) {
                return false;
            }
            if (isSwipe && AlexAccessibilityService.isTikTokPausedByAlex()) {
                AlexAccessibilityService.resumeMediaIfPausedByAlex(this, false);
            } else {
                AlexAccessibilityService.resumeMediaIfPausedByAlex(this, !leaves);
            }
            return false;
        }

        // 3. Если пользователь сейчас в другом приложении (например, TikTok),
        //    НЕ выкидываем его на главный экран Алекса — отвечаем прямо в фоне короткой фразой и подсказкой.
        if (!safeCmd.isEmpty() && AlexAccessibilityService.isInAnotherApp()) {
            String shortCmd = safeCmd.length() > 60 ? safeCmd.substring(0, 60) + "…" : safeCmd;
            String reply = "Не понял команду: " + shortCmd + ". Скажите короче: дальше, назад или на рабочий стол.";
            appendWakeLog(this, safeCmd, reply, "wake");
            AlexAccessibilityService.showOverlayHint("Не понял: «" + shortCmd + "»", 3200L);
            speakAckAndThen(reply, () -> {
                AlexAccessibilityService.resumeMediaIfPausedByAlex(this, true);
                if (running && isEnabled(this)) {
                    scheduleRestart(400L);
                }
            });
            return true;
        }

        // 4. Внутри самого Алекса или при голом вызове передаём команду на главный экран.
        //    Для непустой длинной команды говорим короткое «Принял», чтобы было ясно, что речь пошла в обработку.
        AlexAccessibilityService.resumeMediaIfPausedByAlex(this, false);
        if (!safeCmd.isEmpty()) {
            appendWakeLog(this, safeCmd, "Открыто в главном окне Алекса", "wake");
            AlexAccessibilityService.showOverlayHint("Принял", 1500L);
            updateCommandProcessing(true);
            speakAckAndThen("Принял", () -> openMainActivity(false, safeCmd));
            return true;
        }
        openMainActivity(true, safeCmd);
        return false;
    }

    private boolean isScreenLocked() {
        try {
            KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            return km != null && km.isKeyguardLocked();
        } catch (Throwable ignored) {
            return false;
        }
    }

    private boolean isKeyguardSecure() {
        try {
            KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            return km != null && km.isKeyguardSecure();
        } catch (Throwable ignored) {
            return true;
        }
    }

    private void openMainActivityForUnlock() {
        try {
            Intent launch = new Intent(this, MainActivity.class);
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                    | Intent.FLAG_ACTIVITY_SINGLE_TOP
                    | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
            launch.putExtra(EXTRA_DISMISS_KEYGUARD, true);
            startActivity(launch);
        } catch (Throwable ignored) {
        }
    }

    public static void onAssistantSpeechChanged(boolean speaking) {
        AlexWakeWordService service = activeInstance;
        if (service == null) return;
        service.mainHandler.post(() -> {
            if (speaking) {
                service.requestTransientDuckFocus();
                service.mainHandler.removeCallbacks(service.restartRunnable);
                service.stopAllListening();
            } else {
                if (!service.awaitingTts && !service.isInFollowUp()) service.releaseAudioFocus();
                if (!service.awaitingTts && !service.commandProcessing
                        && service.running && isEnabled(service)) {
                    service.mainHandler.removeCallbacks(service.restartRunnable);
                    service.mainHandler.postDelayed(service.restartRunnable, POST_TTS_COOLDOWN_MS);
                }
            }
        });
    }

    private void requestTransientDuckFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (audioFocusRequest == null) {
                    AudioAttributes attributes = new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build();
                    audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                            .setAudioAttributes(attributes)
                            .setOnAudioFocusChangeListener(audioFocusChangeListener, mainHandler)
                            .build();
                }
                audioManager.requestAudioFocus(audioFocusRequest);
            } else {
                audioManager.requestAudioFocus(audioFocusChangeListener, AudioManager.STREAM_MUSIC,
                        AudioManager.AUDIOFOCUS_GAIN_TRANSIENT);
            }
        } catch (Throwable ignored) {
        }
    }

    private void releaseAudioFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && audioFocusRequest != null) {
                audioManager.abandonAudioFocusRequest(audioFocusRequest);
                audioFocusRequest = null;
            } else {
                audioManager.abandonAudioFocus(audioFocusChangeListener);
            }
        } catch (Throwable ignored) {
        }
    }

    private boolean isUnloadModelCommand(String clean) {
        return clean.contains("останови модель")
                || clean.contains("выгрузи модель")
                || clean.contains("останови ии")
                || clean.contains("выключи модель");
    }

    private boolean isStandbyCommand(String clean) {
        return clean.contains("прекрати работу")
                || clean.contains("ждущий режим")
                || clean.contains("спящий режим")
                || clean.contains("выключи прослушку")
                || clean.contains("отключи прослушку")
                || clean.equals("пауза");
    }

    private void openMainActivity(boolean triggerMic, String command) {
        try {
            Intent launch = new Intent(this, MainActivity.class);
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                    | Intent.FLAG_ACTIVITY_SINGLE_TOP
                    | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
            if (triggerMic) {
                launch.putExtra(EXTRA_WAKE_TRIGGER, true);
            }
            if (command != null && !command.isEmpty()) {
                launch.putExtra(EXTRA_WAKE_COMMAND, command);
            }
            startActivity(launch);
        } catch (Throwable ignored) {
        }
    }
}
