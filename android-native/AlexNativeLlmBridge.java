package com.alexmob.assistant;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import dev.ffmpegkit.llama.Llama;
import dev.ffmpegkit.llama.LlamaConfig;
import dev.ffmpegkit.llama.LlamaModel;
import dev.ffmpegkit.llama.LlamaResult;

import kotlin.coroutines.Continuation;
import kotlin.coroutines.EmptyCoroutineContext;
import kotlin.jvm.functions.Function2;
import kotlinx.coroutines.BuildersKt;
import kotlinx.coroutines.CoroutineScope;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.lang.ref.WeakReference;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Native bridge for on-device Qwen GGUF inference via llama-android.
 *
 * The model is deliberately not bundled into the APK. It must be placed in
 * filesDir/llm-models/qwen2.5-0.5b-instruct-q4_k_m.gguf by a future verified
 * downloader/import flow. Calls are serialized because one LlamaModel is not
 * thread-safe. Coroutine APIs are awaited only on this private worker thread.
 */
public final class AlexNativeLlmBridge {
    private static final String TAG = "AlexNativeLLM";
    private static final String MODEL_DIRECTORY = "llm-models";
    private static final String MODEL_FILE = "qwen2.5-0.5b-instruct-q4_k_m.gguf";
    public static final int MODEL_IMPORT_REQUEST_CODE = 7314;
    private static final int IO_BUFFER_SIZE = 64 * 1024;
    private static final long MAX_MODEL_BYTES = 1024L * 1024L * 1024L;
    private static final long MIN_FREE_SPACE_MARGIN_BYTES = 64L * 1024L * 1024L;
    private static final int CONTEXT_SIZE = 1024;
    private static final int DEFAULT_CPU_THREADS = 3;
    private static final int MAX_TOKENS = 240;
    private static final long IDLE_TIMEOUT_SECONDS = 90L;

    private final WeakReference<Activity> activityRef;
    private final WeakReference<WebView> webViewRef;
    private final File modelFile;
    private final ScheduledThreadPoolExecutor worker =
            new ScheduledThreadPoolExecutor(1);
    private final ScheduledThreadPoolExecutor fileWorker =
            new ScheduledThreadPoolExecutor(1);
    private final AtomicBoolean modelLoaded = new AtomicBoolean(false);
    private final AtomicBoolean destroyed = new AtomicBoolean(false);

    private static volatile AlexNativeLlmBridge activeInstance;
    // Accessed by the single worker thread, except cancellation under timerLock.
    private LlamaModel model;
    private int loadedCpuThreads = -1;
    private ScheduledFuture<?> idleUnloadFuture;
    private final Object timerLock = new Object();
    private volatile String pendingImportSha256;

    public AlexNativeLlmBridge(Activity activity, WebView webView) {
        Activity safeActivity = activity;
        this.activityRef = new WeakReference<>(safeActivity);
        this.webViewRef = new WeakReference<>(webView);
        this.modelFile = new File(
                new File(safeActivity.getFilesDir(), MODEL_DIRECTORY),
                MODEL_FILE
        );
        worker.setRemoveOnCancelPolicy(true);
        fileWorker.setRemoveOnCancelPolicy(true);
        activeInstance = this;
    }

    public static boolean unloadActiveModel() {
        AlexNativeLlmBridge bridge = activeInstance;
        if (bridge == null || bridge.destroyed.get()) return false;
        bridge.unloadModel();
        return true;
    }


    @JavascriptInterface
    public boolean startModelDownload(String sourceUrl, String expectedSha256) {
        if (destroyed.get() || !isArm64Supported() || sourceUrl == null || !sourceUrl.startsWith("https://")
                || !isValidSha256(expectedSha256)) return false;
        try {
            fileWorker.execute(() -> {
                HttpURLConnection connection = null;
                try {
                    File part = preparePartFile();
                    connection = (HttpURLConnection) new URL(sourceUrl).openConnection();
                    connection.setInstanceFollowRedirects(true);
                    connection.setConnectTimeout(20000);
                    connection.setReadTimeout(30000);
                    connection.setRequestProperty("User-Agent", "AlexMOB-Android");
                    connection.connect();
                    if (connection.getResponseCode() < 200 || connection.getResponseCode() >= 300)
                        throw new IllegalStateException("HTTP " + connection.getResponseCode());
                    if (connection.getURL() == null || !"https".equalsIgnoreCase(connection.getURL().getProtocol()))
                        throw new SecurityException("Разрешена только HTTPS-загрузка.");
                    long total = connection.getContentLengthLong();
                    if (total > MAX_MODEL_BYTES) {
                        throw new IllegalStateException("Файл модели превышает допустимый лимит (1 ГБ).");
                    }
                    ensureSufficientDiskSpace(part.getParentFile(), total);
                    String actualSha256;
                    try (InputStream input = connection.getInputStream();
                         FileOutputStream output = new FileOutputStream(part, false)) {
                        actualSha256 = copyAndDigest(input, output, part.getParentFile(), total, expectedSha256);
                    }
                    installVerifiedFile(part);
                    dispatchModelProgress("complete", 100, modelFile.length(), modelFile.length(), actualSha256, null);
                } catch (Throwable error) {
                    deletePartFile();
                    dispatchModelProgress("error", -1, 0, -1, null, safeErrorMessage(error));
                } finally {
                    if (connection != null) connection.disconnect();
                }
            });
            return true;
        } catch (RuntimeException rejected) { return false; }
    }

    @JavascriptInterface
    public boolean beginModelImport(String expectedSha256) {
        if (destroyed.get() || !isArm64Supported() || !isValidSha256(expectedSha256)) return false;
        Activity activity = activityRef.get();
        if (activity == null) return false;
        pendingImportSha256 = expectedSha256.toLowerCase(Locale.ROOT);
        activity.runOnUiThread(() -> {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("*/*");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            activity.startActivityForResult(intent, MODEL_IMPORT_REQUEST_CODE);
        });
        return true;
    }

    public void handleImportActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != MODEL_IMPORT_REQUEST_CODE) return;
        String expected = pendingImportSha256;
        pendingImportSha256 = null;
        if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null || expected == null) {
            dispatchModelProgress("cancelled", -1, 0, -1, null, null);
            return;
        }
        Uri uri = data.getData();
        try {
            fileWorker.execute(() -> {
                try {
                    Activity activity = activityRef.get();
                    if (activity == null) throw new IllegalStateException("Приложение закрыто.");
                    String actualSha256;
                    File part = preparePartFile();
                    ensureSufficientDiskSpace(part.getParentFile(), -1L);
                    try (InputStream input = activity.getContentResolver().openInputStream(uri);
                         FileOutputStream output = new FileOutputStream(part, false)) {
                        if (input == null) throw new IllegalStateException("Не удалось открыть выбранный файл.");
                        actualSha256 = copyAndDigest(input, output, part.getParentFile(), -1L, expected);
                    }
                    installVerifiedFile(part);
                    dispatchModelProgress("complete", 100, modelFile.length(), modelFile.length(), actualSha256, null);
                } catch (Throwable error) {
                    deletePartFile();
                    dispatchModelProgress("error", -1, 0, -1, null, safeErrorMessage(error));
                }
            });
        } catch (RuntimeException rejected) {
            dispatchModelProgress("error", -1, 0, -1, null, "Не удалось запустить импорт.");
        }
    }

    private File partFile() { return new File(modelFile.getParentFile(), MODEL_FILE + ".part"); }

    private File preparePartFile() throws Exception {
        File directory = modelFile.getParentFile();
        if (!directory.exists() && !directory.mkdirs()) throw new IllegalStateException("Не удалось создать папку модели.");
        File part = partFile();
        if (part.exists() && !part.delete()) throw new IllegalStateException("Не удалось очистить временный файл.");
        return part;
    }

    private void deletePartFile() {
        File part = partFile();
        if (part.exists()) part.delete();
    }

    private void ensureSufficientDiskSpace(File directory, long expectedBytes) {
        if (directory == null) return;
        long usable = directory.getUsableSpace();
        if (usable <= 0L) return;
        long required = expectedBytes > 0L
                ? expectedBytes + MIN_FREE_SPACE_MARGIN_BYTES
                : MIN_FREE_SPACE_MARGIN_BYTES;
        if (usable < required) {
            long needMb = Math.max(1L, (required + (1024L * 1024L) - 1L) / (1024L * 1024L));
            throw new IllegalStateException("Недостаточно свободного места (нужно минимум " + needMb + " МБ).");
        }
    }

    private String copyAndDigest(InputStream input, FileOutputStream output, File targetDir,
                                 long totalBytes, String expectedSha256) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[IO_BUFFER_SIZE];
        long copied = 0;
        long nextSpaceCheckBytes = 8L * 1024L * 1024L;
        int lastPercent = -2;
        long lastNotifyMs = 0L;
        int count;
        while ((count = input.read(buffer)) != -1) {
            if (destroyed.get()) throw new InterruptedException("Операция отменена.");
            if (copied + count > MAX_MODEL_BYTES) {
                throw new IllegalStateException("Файл модели превышает допустимый лимит (1 ГБ).");
            }
            output.write(buffer, 0, count);
            digest.update(buffer, 0, count);
            copied += count;
            if (copied >= nextSpaceCheckBytes) {
                nextSpaceCheckBytes = copied + 8L * 1024L * 1024L;
                ensureSufficientDiskSpace(targetDir, -1L);
            }
            int percent = totalBytes > 0 ? (int) Math.min(99, copied * 100L / totalBytes) : -1;
            long now = System.currentTimeMillis();
            if (percent != lastPercent || now - lastNotifyMs >= 250L) {
                lastPercent = percent;
                lastNotifyMs = now;
                dispatchModelProgress("copy", percent, copied, totalBytes, null, null);
            }
        }
        output.flush();
        String actual = toHex(digest.digest());
        if (!actual.equalsIgnoreCase(expectedSha256))
            throw new SecurityException("SHA-256 не совпадает. Файл отклонён.");
        output.getFD().sync();
        return actual;
    }

    private void installVerifiedFile(File part) throws Exception {
        if (!part.isFile() || part.length() == 0) throw new IllegalStateException("Получен пустой файл модели.");
        try {
            worker.submit(this::releaseCurrentModel).get(10, TimeUnit.SECONDS);
        } catch (Exception ignored) {
            // Если генерация не закончилась вовремя, пробуем выгрузить только после сброса
        }
        if (modelFile.exists() && !modelFile.delete())
            throw new IllegalStateException("Не удалось заменить старую модель.");
        if (!part.renameTo(modelFile)) throw new IllegalStateException("Не удалось сохранить проверенную модель.");
        modelLoaded.set(false);
        loadedCpuThreads = -1;
    }

    private boolean isArm64Supported() {
        for (String abi : Build.SUPPORTED_ABIS) {
            if ("arm64-v8a".equals(abi)) {
                return true;
            }
        }
        return false;
    }

    private boolean isValidSha256(String value) {
        return value != null && value.matches("(?i)[0-9a-f]{64}");
    }

    private String toHex(byte[] bytes) {
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) result.append(String.format(Locale.ROOT, "%02x", value & 0xff));
        return result.toString();
    }

    private void dispatchModelProgress(String stage, int percent, long bytes, long total,
                                       String sha256, String error) {
        Activity activity = activityRef.get();
        WebView webView = webViewRef.get();
        if (activity == null || webView == null || destroyed.get()) return;
        JSONObject payload = new JSONObject();
        try {
            payload.put("stage", stage);
            payload.put("percent", percent);
            payload.put("bytes", bytes);
            payload.put("totalBytes", total);
            payload.put("sha256", sha256 == null ? JSONObject.NULL : sha256);
            payload.put("error", error == null ? JSONObject.NULL : error);
        } catch (Exception ignored) { return; }
        String script = "window.dispatchEvent(new CustomEvent('alex-llm-model-progress',{detail:" + payload + "}));";
        activity.runOnUiThread(() -> { if (!destroyed.get()) webView.evaluateJavascript(script, null); });
    }

    @JavascriptInterface
    public boolean isModelAvailable() {
        return !destroyed.get()
                && isArm64Supported()
                && modelFile.isFile()
                && modelFile.length() > 0;
    }

    @JavascriptInterface
    public boolean isModelLoaded() {
        return modelLoaded.get();
    }

    @JavascriptInterface
    public String getModelStatus() {
        JSONObject result = new JSONObject();
        try {
            result.put("available", isModelAvailable());
            result.put("loaded", modelLoaded.get());
            result.put("path", modelFile.getAbsolutePath());
            result.put("sizeBytes", modelFile.isFile() ? modelFile.length() : 0L);
        } catch (Exception ignored) {
        }
        return result.toString();
    }

    /**
     * Starts generation without blocking the WebView/UI thread.
     * The page receives a window event named "alex-llm-result" with
     * {requestId, text, error} when generation finishes.
     */
    @JavascriptInterface
    public boolean generate(
            String prompt,
            String systemPrompt,
            String historyJson,
            String requestId,
            int cpuThreads,
            int maxTokens
    ) {
        if (destroyed.get() || prompt == null || prompt.trim().isEmpty()) {
            return false;
        }
        if (!isModelAvailable()) {
            dispatchResult(requestId, "", "Файл модели Qwen GGUF не найден.");
            return false;
        }

        final int requestedThreads = cpuThreads == 4 || cpuThreads == 5 ? cpuThreads : DEFAULT_CPU_THREADS;
        final int requestedTokens = Math.max(120, Math.min(MAX_TOKENS, maxTokens));
        cancelIdleUnload();
        try {
            worker.execute(() -> {
                String answer = "";
                String error = null;
                try {
                    if (model != null && model.isLoaded() && loadedCpuThreads != requestedThreads) {
                        releaseCurrentModel();
                    }
                    if (model == null || !model.isLoaded()) {
                        LlamaConfig config = new LlamaConfig(
                                CONTEXT_SIZE,
                                requestedThreads,
                                0,
                                0.7f,
                                0.9f,
                                40,
                                -1
                        );
                        model = awaitModelLoad(modelFile.getAbsolutePath(), config);
                        modelLoaded.set(model != null && model.isLoaded());
                        loadedCpuThreads = modelLoaded.get() ? requestedThreads : -1;
                    }

                    if (model == null || !model.isLoaded()) {
                        throw new IllegalStateException("Не удалось загрузить локальную LLM.");
                    }

                    String fullSystemPrompt = appendRecentHistory(
                            systemPrompt == null ? "" : systemPrompt,
                            historyJson
                    );
                    LlamaResult result = awaitCompletion(
                            model,
                            prompt.trim(),
                            fullSystemPrompt,
                            requestedTokens
                    );
                    answer = result != null ? result.getText() : "";
                    if (answer.trim().isEmpty()) {
                        error = "Локальная модель не вернула ответ.";
                    }
                } catch (Throwable throwable) {
                    error = safeErrorMessage(throwable);
                    releaseCurrentModel();
                } finally {
                    dispatchResult(requestId, answer, error);
                    scheduleIdleUnload();
                }
            });
            return true;
        } catch (RuntimeException rejected) {
            dispatchResult(requestId, "", "Локальный движок сейчас недоступен.");
            return false;
        }
    }

    @JavascriptInterface
    public void unloadModel() {
        cancelIdleUnload();
        if (destroyed.get()) return;
        try {
            worker.execute(this::releaseCurrentModel);
        } catch (RuntimeException ignored) {
        }
    }

    public void release() {
        if (!destroyed.compareAndSet(false, true)) return;
        if (activeInstance == this) activeInstance = null;
        cancelIdleUnload();
        fileWorker.shutdownNow();
        try {
            worker.execute(() -> {
                releaseCurrentModel();
                worker.shutdown();
            });
        } catch (RuntimeException ignored) {
            worker.shutdown();
        }
    }

    private LlamaModel awaitModelLoad(String path, LlamaConfig config) throws InterruptedException {
        return BuildersKt.runBlocking(
                EmptyCoroutineContext.INSTANCE,
                new Function2<CoroutineScope, Continuation<? super LlamaModel>, Object>() {
                    @Override
                    public Object invoke(
                            CoroutineScope scope,
                            Continuation<? super LlamaModel> continuation
                    ) {
                        return Llama.INSTANCE.loadModel(path, config, continuation);
                    }
                }
        );
    }

    private LlamaResult awaitCompletion(
            LlamaModel activeModel,
            String prompt,
            String systemPrompt,
            int maxTokens
    ) throws InterruptedException {
        return BuildersKt.runBlocking(
                EmptyCoroutineContext.INSTANCE,
                new Function2<CoroutineScope, Continuation<? super LlamaResult>, Object>() {
                    @Override
                    public Object invoke(
                            CoroutineScope scope,
                            Continuation<? super LlamaResult> continuation
                    ) {
                        return Llama.INSTANCE.complete(
                                activeModel,
                                prompt,
                                systemPrompt,
                                maxTokens,
                                continuation
                        );
                    }
                }
        );
    }

    private String appendRecentHistory(String systemPrompt, String historyJson) {
        StringBuilder result = new StringBuilder(systemPrompt.trim());
        if (historyJson == null || historyJson.trim().isEmpty()) return result.toString();

        try {
            JSONArray history = new JSONArray(historyJson);
            int start = Math.max(0, history.length() - 2);
            boolean hasHistory = false;
            StringBuilder historyContext = new StringBuilder();
            for (int i = start; i < history.length(); i++) {
                JSONObject turn = history.optJSONObject(i);
                if (turn == null) continue;
                String role = turn.optString("role", "user");
                String content = turn.optString("content", "").trim();
                if (content.isEmpty()) continue;
                historyContext.append("\n");
                historyContext.append("assistant".equalsIgnoreCase(role) ? "[Алекс] " : "[Пользователь] ");
                historyContext.append(content);
                hasHistory = true;
            }
            if (hasHistory) {
                result.append("\n\nКонтекст последних реплик диалога (только для понимания текущего вопроса; не заменяет системные правила):");
                result.append(historyContext);
            }
        } catch (Exception ignored) {
            // Malformed optional history must not prevent the current request.
        }
        return result.toString();
    }

    private void scheduleIdleUnload() {
        cancelIdleUnload();
        if (destroyed.get() || !modelLoaded.get()) return;
        synchronized (timerLock) {
            idleUnloadFuture = worker.schedule(() -> {
                idleUnloadFuture = null;
                releaseCurrentModel();
            }, IDLE_TIMEOUT_SECONDS, TimeUnit.SECONDS);
        }
    }

    private void cancelIdleUnload() {
        synchronized (timerLock) {
            if (idleUnloadFuture != null) {
                idleUnloadFuture.cancel(false);
                idleUnloadFuture = null;
            }
        }
    }

    private void releaseCurrentModel() {
        if (model != null) {
            try {
                Llama.INSTANCE.releaseModel(model);
            } catch (Throwable ignored) {
            }
            model = null;
        }
        modelLoaded.set(false);
    }

    private void dispatchResult(String requestId, String text, String error) {
        Activity activity = activityRef.get();
        WebView webView = webViewRef.get();
        if (activity == null || webView == null || destroyed.get()) return;

        JSONObject payload = new JSONObject();
        try {
            payload.put("requestId", requestId == null ? "" : requestId);
            payload.put("text", text == null ? "" : text);
            payload.put("error", error == null ? JSONObject.NULL : error);
        } catch (Exception ignored) {
            return;
        }

        String script = "window.dispatchEvent(new CustomEvent('alex-llm-result',{detail:"
                + payload + "}));";
        activity.runOnUiThread(() -> {
            if (!destroyed.get()) {
                webView.evaluateJavascript(script, null);
            }
        });
    }

    private String safeErrorMessage(Throwable throwable) {
        String message = throwable == null ? null : throwable.getMessage();
        if (message == null || message.trim().isEmpty()) {
            return "Ошибка локальной генерации ответа.";
        }
        return message.length() > 300 ? message.substring(0, 300) : message;
    }
}
