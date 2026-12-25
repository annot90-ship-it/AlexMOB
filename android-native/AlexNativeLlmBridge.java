package com.alexmob.assistant;

import android.app.Activity;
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
    private static final int CONTEXT_SIZE = 1024;
    private static final int CPU_THREADS = 3;
    private static final int MAX_TOKENS = 120;
    private static final long IDLE_TIMEOUT_SECONDS = 45L;

    private final WeakReference<Activity> activityRef;
    private final WeakReference<WebView> webViewRef;
    private final File modelFile;
    private final ScheduledThreadPoolExecutor worker =
            new ScheduledThreadPoolExecutor(1);
    private final AtomicBoolean modelLoaded = new AtomicBoolean(false);
    private final AtomicBoolean destroyed = new AtomicBoolean(false);

    // Accessed by the single worker thread, except cancellation under timerLock.
    private LlamaModel model;
    private ScheduledFuture<?> idleUnloadFuture;
    private final Object timerLock = new Object();

    public AlexNativeLlmBridge(Activity activity, WebView webView) {
        Activity safeActivity = activity;
        this.activityRef = new WeakReference<>(safeActivity);
        this.webViewRef = new WeakReference<>(webView);
        this.modelFile = new File(
                new File(safeActivity.getFilesDir(), MODEL_DIRECTORY),
                MODEL_FILE
        );
        worker.setRemoveOnCancelPolicy(true);
    }

    @JavascriptInterface
    public boolean isModelAvailable() {
        boolean arm64Supported = false;
        for (String abi : Build.SUPPORTED_ABIS) {
            if ("arm64-v8a".equals(abi)) {
                arm64Supported = true;
                break;
            }
        }
        return !destroyed.get()
                && arm64Supported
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
            String requestId
    ) {
        if (destroyed.get() || prompt == null || prompt.trim().isEmpty()) {
            return false;
        }
        if (!isModelAvailable()) {
            dispatchResult(requestId, "", "Файл модели Qwen GGUF не найден.");
            return false;
        }

        cancelIdleUnload();
        try {
            worker.execute(() -> {
                String answer = "";
                String error = null;
                try {
                    if (model == null || !model.isLoaded()) {
                        LlamaConfig config = new LlamaConfig(
                                CONTEXT_SIZE,
                                CPU_THREADS,
                                0,
                                0.7f,
                                0.9f,
                                40,
                                -1
                        );
                        model = awaitModelLoad(modelFile.getAbsolutePath(), config);
                        modelLoaded.set(model != null && model.isLoaded());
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
                            MAX_TOKENS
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

    /** Called by MainActivity.onPause(). Release is serialized after any active inference. */
    public void onPause() {
        cancelIdleUnload();
        if (destroyed.get()) return;
        try {
            worker.execute(this::releaseCurrentModel);
        } catch (RuntimeException ignored) {
        }
    }

    public void release() {
        if (!destroyed.compareAndSet(false, true)) return;
        cancelIdleUnload();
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
            for (int i = start; i < history.length(); i++) {
                JSONObject turn = history.optJSONObject(i);
                if (turn == null) continue;
                String role = turn.optString("role", "user");
                String content = turn.optString("content", "").trim();
                if (content.isEmpty()) continue;
                result.append("\n");
                result.append("assistant".equalsIgnoreCase(role) ? "Алекс: " : "Пользователь: ");
                result.append(content);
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
