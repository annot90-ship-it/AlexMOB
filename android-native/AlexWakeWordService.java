package com.alexmob.assistant;

import android.Manifest;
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

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import java.util.ArrayList;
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
    public static final String ACTION_START = "com.alexmob.assistant.WAKE_START";
    public static final String ACTION_STOP = "com.alexmob.assistant.WAKE_STOP";
    public static final String ACTION_REFRESH = "com.alexmob.assistant.WAKE_REFRESH";

    public static final String EXTRA_WAKE_TRIGGER = "alex_wake_trigger";
    public static final String EXTRA_WAKE_COMMAND = "alex_wake_command";

    private static final String PREFS_NAME = "alex_wake_prefs";
    private static final String KEY_ENABLED = "wake_enabled";
    private static final String KEY_WORD = "wake_word";
    private static final String KEY_CHARGING_ONLY = "charging_only";

    private static final String CHANNEL_ID = "alex_wake_channel";
    private static final int NOTIFICATION_ID = 4208;
    private static final long RESTART_NORMAL_MS = 500L;
    private static final long RESTART_BUSY_MS = 1600L;
    private static final long RESTART_ERROR_MS = 2600L;
    private static final long YIELD_CHECK_MS = 1200L;

    private static volatile boolean running = false;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private PowerManager.WakeLock wakeLock;
    private boolean powerReceiverRegistered = false;
    private boolean isListening = false;
    private boolean wakeHandledThisCycle = false;

    private final Runnable restartRunnable = this::ensureListeningLoop;

    private final BroadcastReceiver powerReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            mainHandler.post(() -> {
                updateNotificationAndWakeLock();
                ensureListeningLoop();
            });
        }
    };

    public static boolean isRunning() {
        return running;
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

    public static void saveConfig(Context context, boolean enabled, String wakeWord, boolean chargingOnly) {
        String cleanWord = (wakeWord != null && !wakeWord.trim().isEmpty())
                ? wakeWord.trim()
                : "алекс";
        prefs(context).edit()
                .putBoolean(KEY_ENABLED, enabled)
                .putString(KEY_WORD, cleanWord)
                .putBoolean(KEY_CHARGING_ONLY, chargingOnly)
                .apply();
    }

    public static void startServiceCompat(Context context) {
        try {
            Intent intent = new Intent(context, AlexWakeWordService.class);
            intent.setAction(ACTION_START);
            ContextCompat.startForegroundService(context, intent);
        } catch (Throwable ignored) {
        }
    }

    public static void refreshServiceCompat(Context context) {
        if (!running) return;
        try {
            Intent intent = new Intent(context, AlexWakeWordService.class);
            intent.setAction(ACTION_REFRESH);
            context.startService(intent);
        } catch (Throwable ignored) {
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

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        createNotificationChannel();
        registerPowerReceiver();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(action)) {
            saveConfig(this, false, getWakeWord(this), isChargingOnly(this));
            stopSelfCleanly();
            return START_NOT_STICKY;
        }

        if (!isEnabled(this) || !hasMicPermission()) {
            stopSelfCleanly();
            return START_NOT_STICKY;
        }

        startAsForeground(buildNotification(getStatusText()));
        updateNotificationAndWakeLock();
        scheduleRestart(250L);
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        running = false;
        mainHandler.removeCallbacksAndMessages(null);
        destroyRecognizer();
        releaseWakeLock();
        unregisterPowerReceiver();
        super.onDestroy();
    }

    private void stopSelfCleanly() {
        running = false;
        mainHandler.removeCallbacksAndMessages(null);
        destroyRecognizer();
        releaseWakeLock();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        stopSelf();
    }

    private void startAsForeground(Notification notification) {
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
        } catch (Throwable t) {
            try {
                startForeground(NOTIFICATION_ID, notification);
            } catch (Throwable ignored) {
                stopSelfCleanly();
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
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "Фоновый отклик на имя",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Постоянное уведомление, пока Алекс ждёт вызова по имени.");
            channel.setShowBadge(false);
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.createNotificationChannel(channel);
        }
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
        if (!running || !isEnabled(this)) return;
        mainHandler.removeCallbacks(restartRunnable);
        mainHandler.postDelayed(restartRunnable, delayMs);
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
            destroyRecognizer();
            return;
        }
        // Не мешаем активной кнопке микрофона внутри Алекса или плавающей кнопке!
        if (AlexNativeSpeechBridge.isForegroundListening()
                || AlexAccessibilityService.isOverlayListening()) {
            destroyRecognizer();
            scheduleRestart(YIELD_CHECK_MS);
            return;
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            scheduleRestart(RESTART_ERROR_MS);
            return;
        }
        if (isListening) return;

        // Обновляем WakeLock при необходимости.
        acquireWakeLock();
        startRecognizerOnce();
    }

    private void startRecognizerOnce() {
        destroyRecognizer();
        wakeHandledThisCycle = false;
        try {
            recognizer = SpeechRecognizer.createSpeechRecognizer(this);
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override
                public void onReadyForSpeech(Bundle params) {
                    isListening = true;
                }

                @Override
                public void onBeginningOfSpeech() {}

                @Override
                public void onRmsChanged(float rmsdB) {}

                @Override
                public void onBufferReceived(byte[] buffer) {}

                @Override
                public void onEndOfSpeech() {}

                @Override
                public void onError(int error) {
                    isListening = false;
                    destroyRecognizer();
                    if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                        stopSelfCleanly();
                        return;
                    }
                    if (error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) {
                        scheduleRestart(RESTART_BUSY_MS);
                        return;
                    }
                    if (error == SpeechRecognizer.ERROR_NO_MATCH
                            || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                        scheduleRestart(RESTART_NORMAL_MS);
                        return;
                    }
                    scheduleRestart(RESTART_ERROR_MS);
                }

                @Override
                public void onPartialResults(Bundle partialResults) {
                    if (wakeHandledThisCycle) return;
                    ArrayList<String> matches =
                            partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (matches != null && !matches.isEmpty()) {
                        String heard = matches.get(0);
                        // На частичном результате срабатываем, только если услышали чёткое имя с командой
                        // или одно слово имени — чтобы не дёргаться лишний раз.
                        String cmd = extractCommandIfWakeWord(heard, getWakeWord(AlexWakeWordService.this));
                        if (cmd != null && cmd.isEmpty()) {
                            wakeHandledThisCycle = true;
                            destroyRecognizer();
                            handleWakeActivation("");
                            scheduleRestart(1800L);
                        }
                    }
                }

                @Override
                public void onResults(Bundle results) {
                    isListening = false;
                    ArrayList<String> matches =
                            results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    destroyRecognizer();
                    if (!wakeHandledThisCycle && matches != null && !matches.isEmpty()) {
                        String heard = matches.get(0);
                        String cmd = extractCommandIfWakeWord(heard, getWakeWord(AlexWakeWordService.this));
                        if (cmd != null) {
                            wakeHandledThisCycle = true;
                            handleWakeActivation(cmd);
                            scheduleRestart(1800L);
                            return;
                        }
                    }
                    scheduleRestart(RESTART_NORMAL_MS);
                }

                @Override
                public void onEvent(int eventType, Bundle params) {}
            });

            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ru-RU");
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "ru-RU");
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);

            isListening = true;
            recognizer.startListening(intent);
        } catch (Throwable ignored) {
            isListening = false;
            destroyRecognizer();
            scheduleRestart(RESTART_ERROR_MS);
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
        String clean = raw.toLowerCase(Locale.ROOT)
                .replace('ё', 'е')
                .replaceAll("[!?.…,;:«»\"()]+", " ")
                .replaceAll("\\s+", " ")
                .trim();
        if (clean.isEmpty()) return null;

        String target = (configuredWakeWord != null ? configuredWakeWord : "алекс")
                .toLowerCase(Locale.ROOT)
                .replace('ё', 'е')
                .trim();
        if (target.isEmpty()) target = "алекс";

        ArrayList<String> variants = new ArrayList<>();
        variants.add(target);
        if ("алекс".equals(target)) {
            variants.add("алекса");
            variants.add("алексу");
            variants.add("алексе");
            variants.add("алик");
            variants.add("alex");
        }

        for (String v : variants) {
            if (clean.equals(v)) {
                return "";
            }
            if (clean.startsWith(v + " ")) {
                return clean.substring(v.length()).trim();
            }
            // Поддержка «эй алекс ...» / «привет алекс ...»
            String prefixed = " " + v;
            int idx = clean.indexOf(prefixed);
            if (idx > 0 && idx <= 10) {
                int end = idx + prefixed.length();
                if (end == clean.length()) return "";
                if (clean.charAt(end) == ' ') {
                    return clean.substring(end).trim();
                }
            }
        }
        return null;
    }

    private void handleWakeActivation(String command) {
        String safeCmd = command != null ? command.trim() : "";

        // 1. Прямые команды управления питанием / памятью работают мгновенно даже при блокировке.
        if (isUnloadModelCommand(safeCmd)) {
            AlexNativeLlmBridge.unloadActiveModel();
            openMainActivity(false, "останови модель");
            return;
        }
        if (isStandbyCommand(safeCmd)) {
            AlexNativeLlmBridge.unloadActiveModel();
            AlexAccessibilityService.setFloatingMicEnabled(this, false);
            saveConfig(this, false, getWakeWord(this), isChargingOnly(this));
            stopSelfCleanly();
            return;
        }

        // 2. Короткие команды управления экраном (пролистни, нажми, домой, выйди)
        //    выполняются сразу поверх открытого приложения (например, TikTok).
        if (!safeCmd.isEmpty() && AlexAccessibilityService.executeCommandFromWake(safeCmd)) {
            return;
        }

        // 3. Остальные команды или просто вызов «Алекс» пробуждают и открывают MainActivity.
        openMainActivity(safeCmd.isEmpty(), safeCmd);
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
