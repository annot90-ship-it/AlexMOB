package com.alexmob.assistant;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.provider.MediaStore;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.TimeUnit;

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
    public void setCommandProcessing(boolean processing) {
        AlexWakeWordService.setCommandProcessing(processing);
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
    public void recordDiagnosticEvent(String event) {
        Activity activity = activityRef.get();
        if (activity == null || event == null) return;
        String safeEvent = event.replaceAll("[^A-Za-z0-9_.-]", "_");
        if (safeEvent.length() > 80) safeEvent = safeEvent.substring(0, 80);
        AlexDiagnosticsLog.record(activity, "web." + safeEvent, "");
    }

    @JavascriptInterface
    public String saveDiagnosticsToDownloads() {
        Activity activity = activityRef.get();
        if (activity == null) return "ERROR: экран приложения уже закрыт";

        String timestamp = new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date());
        String fileName = "AlexMOB-diagnostics-" + timestamp + ".txt";
        String report = buildDiagnosticsReport(activity);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
                values.put(MediaStore.MediaColumns.MIME_TYPE, "text/plain");
                values.put(MediaStore.MediaColumns.RELATIVE_PATH,
                        Environment.DIRECTORY_DOWNLOADS + "/AlexMOB");
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                Uri uri = activity.getContentResolver().insert(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) return "ERROR: Android не создал файл в Загрузках";
                try (OutputStream output = activity.getContentResolver().openOutputStream(uri)) {
                    if (output == null) throw new IllegalStateException("Не удалось открыть файл");
                    output.write(report.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                    output.flush();
                }
                ContentValues ready = new ContentValues();
                ready.put(MediaStore.MediaColumns.IS_PENDING, 0);
                activity.getContentResolver().update(uri, ready, null, null);
            } else {
                File base = activity.getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS);
                if (base == null) return "ERROR: папка документов недоступна";
                File folder = new File(base, "AlexMOB");
                if (!folder.exists() && !folder.mkdirs()) {
                    return "ERROR: не удалось создать папку журнала";
                }
                File target = new File(folder, fileName);
                try (OutputStream output = new java.io.FileOutputStream(target)) {
                    output.write(report.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                    output.flush();
                }
            }
            Toast.makeText(activity, "Диагностика сохранена: " + fileName, Toast.LENGTH_LONG).show();
            return fileName;
        } catch (Throwable error) {
            return "ERROR: " + error.getClass().getSimpleName() + ": "
                    + (error.getMessage() != null ? error.getMessage() : "ошибка записи");
        }
    }

    private String buildDiagnosticsReport(Activity activity) {
        StringBuilder report = new StringBuilder(32768);
        report.append("AlexMOB — диагностический журнал\n");
        report.append("Создано: ").append(new Date()).append('\n');
        report.append("Важно: текст разговоров и аудиозаписи не включаются.\n\n");
        report.append("[УСТРОЙСТВО]\n");
        report.append("Производитель: ").append(Build.MANUFACTURER).append('\n');
        report.append("Модель: ").append(Build.MODEL).append('\n');
        report.append("Android: ").append(Build.VERSION.RELEASE)
                .append(" (SDK ").append(Build.VERSION.SDK_INT).append(")\n");
        try {
            report.append("Версия AlexMOB: ").append(
                    activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).versionName
            ).append('\n');
        } catch (Throwable ignored) {
            report.append("Версия AlexMOB: неизвестна\n");
        }

        report.append("\n[СОСТОЯНИЕ ПРИЛОЖЕНИЯ]\n");
        report.append("Wake word включён: ").append(AlexWakeWordService.isEnabled(activity)).append('\n');
        report.append("Фоновая служба работает: ").append(AlexWakeWordService.isRunning()).append('\n');
        report.append("Офлайн wake-модели (VAD+RU ASR): ").append(AlexWakeWordService.isOfflineModelsAvailable(activity)).append('\n');
        report.append("Тихий фоновый режим (AudioRecord+sherpa-onnx): ").append(AlexWakeWordService.isOfflineModeActive()).append('\n');
        report.append("Только на зарядке: ").append(AlexWakeWordService.isChargingOnly(activity)).append('\n');
        report.append("Распознавание доступно: ").append(
                android.speech.SpeechRecognizer.isRecognitionAvailable(activity)).append('\n');
        report.append("Микрофон: ").append(hasPermission(activity, Manifest.permission.RECORD_AUDIO)).append('\n');
        report.append("Камера: ").append(hasPermission(activity, Manifest.permission.CAMERA)).append('\n');
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            report.append("Уведомления: ").append(
                    hasPermission(activity, Manifest.permission.POST_NOTIFICATIONS)).append('\n');
            report.append("Устройства поблизости: ").append(
                    hasPermission(activity, Manifest.permission.NEARBY_WIFI_DEVICES)).append('\n');
        }
        report.append("Геолокация: ").append(
                hasPermission(activity, Manifest.permission.ACCESS_FINE_LOCATION)).append('\n');

        try {
            ConnectivityManager connectivity = (ConnectivityManager)
                    activity.getSystemService(Activity.CONNECTIVITY_SERVICE);
            Network active = connectivity != null ? connectivity.getActiveNetwork() : null;
            NetworkCapabilities caps = connectivity != null && active != null
                    ? connectivity.getNetworkCapabilities(active) : null;
            String transport = "нет активной сети";
            if (caps != null) {
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) transport = "Wi-Fi";
                else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) transport = "мобильная сеть";
                else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) transport = "Ethernet";
                else transport = "другая сеть";
            }
            report.append("Сеть: ").append(transport).append('\n');
        } catch (Throwable error) {
            report.append("Сеть: ошибка чтения состояния (")
                    .append(error.getClass().getSimpleName()).append(")\n");
        }

        report.append("\n[ЖУРНАЛ СОБСТВЕННЫХ ПРОЦЕССОВ ANDROID]\n");
        report.append("Собираются диагностические теги AlexMOB; IP-адреса маскируются.\n");
        report.append("\n[ЛОКАЛЬНЫЙ ЖУРНАЛ СОБЫТИЙ ALEXMOB]\n");
        report.append("Только технические события; текст речи и содержимое команд не сохраняются.\n");
        report.append(AlexDiagnosticsLog.read(activity));
        report.append("\n[ДОПОЛНИТЕЛЬНЫЙ LOGCAT]\n");
        report.append("Текст распознанной речи и содержимое команд исключаются.\n\n");
        java.lang.Process logProcess = null;
        try {
            logProcess = new ProcessBuilder(
                    "logcat", "-d", "-v", "threadtime",
                    "--uid=" + Process.myUid(), "-t", "4000"
            ).redirectErrorStream(true).start();
            boolean finished = logProcess.waitFor(8, TimeUnit.SECONDS);
            if (!finished) {
                logProcess.destroyForcibly();
                report.append("logcat: превышено время ожидания\n");
            } else {
                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(logProcess.getInputStream()))) {
                    String line;
                    int included = 0;
                    while ((line = reader.readLine()) != null && included < 2500) {
                        boolean relevant = line.contains("AlexWakeWord")
                                || line.contains("AlexNativeWifi")
                                || line.contains("AlexNativeTTS")
                                || line.contains("AlexAccessibility")
                                || line.contains("AndroidRuntime");
                        if (!relevant) continue;
                        String lower = line.toLowerCase(Locale.ROOT);
                        if (lower.contains("heard=") || lower.contains("reply=")
                                || lower.contains("transcript") || lower.contains("recognizedtext")
                                || lower.contains("speechtext")) continue;
                        line = line.replaceAll("\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b", "[IP]");
                        report.append(line).append('\n');
                        included++;
                    }
                    if (included == 0) report.append("Подходящих записей logcat не найдено.\n");
                }
            }
        } catch (Throwable error) {
            report.append("Не удалось прочитать logcat: ")
                    .append(error.getClass().getSimpleName()).append('\n');
        } finally {
            if (logProcess != null) logProcess.destroy();
        }
        report.append("\n[КОНЕЦ ЖУРНАЛА]\n");
        return report.toString();
    }

    private boolean hasPermission(Activity activity, String permission) {
        return androidx.core.content.ContextCompat.checkSelfPermission(activity, permission)
                == PackageManager.PERMISSION_GRANTED;
    }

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
