package com.alexmob.assistant;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Нативный Android-мост распознавания русской речи (SpeechRecognizer).
 * Работает внутри Capacitor WebView, где браузерный Web Speech API часто недоступен.
 */
public class AlexNativeSpeechBridge {
    public static final int REQ_RECORD_AUDIO = 4201;

    private static volatile boolean foregroundListening = false;
    private final Activity activity;
    private final WebView webView;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicLong sessionSeq = new AtomicLong(0);
    private SpeechRecognizer recognizer;
    private String pendingMode = null;

    public static boolean isForegroundListening() {
        return foregroundListening;
    }

    public AlexNativeSpeechBridge(Activity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
    }

    @JavascriptInterface
    public boolean isAvailable() {
        return SpeechRecognizer.isRecognitionAvailable(activity);
    }

    @JavascriptInterface
    public boolean hasPermission() {
        return ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED;
    }

    @JavascriptInterface
    public void start(String mode) {
        final long mySession = sessionSeq.incrementAndGet();
        final String safeMode = mode != null ? mode : "command";
        mainHandler.post(() -> {
            if (sessionSeq.get() != mySession) return;
            if (!hasPermission()) {
                pendingMode = safeMode;
                ActivityCompat.requestPermissions(
                        activity,
                        new String[]{Manifest.permission.RECORD_AUDIO},
                        REQ_RECORD_AUDIO
                );
                return;
            }
            startInternal(safeMode, mySession);
        });
    }

    @JavascriptInterface
    public void stop() {
        mainHandler.post(() -> {
            pendingMode = null;
            if (recognizer != null) {
                try {
                    recognizer.stopListening();
                } catch (Throwable ignored) {
                }
            }
        });
    }

    @JavascriptInterface
    public void cancel() {
        final long cancelSession = sessionSeq.incrementAndGet();
        mainHandler.post(() -> {
            if (sessionSeq.get() != cancelSession) return;
            pendingMode = null;
            destroyRecognizer();
            dispatch("end", "", cancelSession);
        });
    }

    public void onPermissionResult(int requestCode, int[] grantResults) {
        if (requestCode != REQ_RECORD_AUDIO) return;
        boolean granted = grantResults != null
                && grantResults.length > 0
                && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        if (granted && pendingMode != null) {
            String mode = pendingMode;
            pendingMode = null;
            final long mySession = sessionSeq.incrementAndGet();
            mainHandler.post(() -> {
                if (sessionSeq.get() == mySession) startInternal(mode, mySession);
            });
        } else {
            final long currentSession = sessionSeq.get();
            pendingMode = null;
            dispatch("error", "Нет разрешения на микрофон. Разрешите доступ в настройках приложения.", currentSession);
            dispatch("end", "", currentSession);
        }
    }

    private void startInternal(String mode, long mySession) {
        if (sessionSeq.get() != mySession) return;
        destroyRecognizer();
        if (!SpeechRecognizer.isRecognitionAvailable(activity)) {
            dispatch("error", "На телефоне не найден сервис распознавания речи (Google/MIUI).", mySession);
            dispatch("end", "", mySession);
            return;
        }

        try {
            recognizer = SpeechRecognizer.createSpeechRecognizer(activity);
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override
                public void onReadyForSpeech(Bundle params) {
                    if (sessionSeq.get() != mySession) return;
                    dispatch("ready", mode, mySession);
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
                    if (sessionSeq.get() != mySession) return;
                    String msg = mapError(error);
                    if (!msg.isEmpty()) {
                        dispatch("error", msg, mySession);
                    }
                    dispatch("end", "", mySession);
                    destroyRecognizer();
                }

                @Override
                public void onResults(Bundle results) {
                    if (sessionSeq.get() != mySession) return;
                    ArrayList<String> matches =
                            results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (matches != null && !matches.isEmpty()) {
                        dispatch("result", matches.get(0), mySession);
                    }
                    dispatch("end", "", mySession);
                    destroyRecognizer();
                }

                @Override
                public void onPartialResults(Bundle partialResults) {
                    if (sessionSeq.get() != mySession) return;
                    ArrayList<String> matches =
                            partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (matches != null && !matches.isEmpty()) {
                        dispatch("partial", matches.get(0), mySession);
                    }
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
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 6000L);
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 4800L);
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 2500L);

            foregroundListening = true;
            recognizer.startListening(intent);
        } catch (Throwable t) {
            if (sessionSeq.get() == mySession) {
                dispatch("error", "Не удалось запустить микрофон.", mySession);
                dispatch("end", "", mySession);
            }
            destroyRecognizer();
        }
    }

    private String mapError(int code) {
        switch (code) {
            case SpeechRecognizer.ERROR_NO_MATCH:
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                return "";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                return "Нет разрешения на микрофон.";
            case SpeechRecognizer.ERROR_AUDIO:
                return "Ошибка записи микрофона.";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                return "Микрофон занят. Попробуйте ещё раз через секунду.";
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
                return "Нет связи с сервисом распознавания речи.";
            default:
                return "Не удалось распознать речь.";
        }
    }

    private void destroyRecognizer() {
        foregroundListening = false;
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

    private void dispatch(String event, String value, long eventSession) {
        mainHandler.post(() -> {
            if (webView == null || sessionSeq.get() != eventSession) return;
            String js = "window.__alexOnNativeSpeech && window.__alexOnNativeSpeech("
                    + JSONObject.quote(event) + "," + JSONObject.quote(value != null ? value : "") + ");";
            webView.evaluateJavascript(js, null);
        });
    }

    public void release() {
        sessionSeq.incrementAndGet();
        mainHandler.post(this::destroyRecognizer);
    }
}
