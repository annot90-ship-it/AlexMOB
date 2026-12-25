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

/**
 * Нативный Android-мост распознавания русской речи (SpeechRecognizer).
 * Работает внутри Capacitor WebView, где браузерный Web Speech API часто недоступен.
 */
public class AlexNativeSpeechBridge {
    public static final int REQ_RECORD_AUDIO = 4201;

    private final Activity activity;
    private final WebView webView;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private String pendingMode = null;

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
        mainHandler.post(() -> {
            if (!hasPermission()) {
                pendingMode = mode != null ? mode : "command";
                ActivityCompat.requestPermissions(
                        activity,
                        new String[]{Manifest.permission.RECORD_AUDIO},
                        REQ_RECORD_AUDIO
                );
                return;
            }
            startInternal(mode != null ? mode : "command");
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
        mainHandler.post(() -> {
            pendingMode = null;
            destroyRecognizer();
            dispatch("end", "");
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
            mainHandler.post(() -> startInternal(mode));
        } else {
            pendingMode = null;
            dispatch("error", "Нет разрешения на микрофон. Разрешите доступ в настройках приложения.");
            dispatch("end", "");
        }
    }

    private void startInternal(String mode) {
        destroyRecognizer();
        if (!SpeechRecognizer.isRecognitionAvailable(activity)) {
            dispatch("error", "На телефоне не найден сервис распознавания речи (Google/MIUI).");
            dispatch("end", "");
            return;
        }

        try {
            recognizer = SpeechRecognizer.createSpeechRecognizer(activity);
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override
                public void onReadyForSpeech(Bundle params) {
                    dispatch("ready", mode);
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
                    String msg = mapError(error);
                    if (!msg.isEmpty()) {
                        dispatch("error", msg);
                    }
                    dispatch("end", "");
                    destroyRecognizer();
                }

                @Override
                public void onResults(Bundle results) {
                    ArrayList<String> matches =
                            results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (matches != null && !matches.isEmpty()) {
                        dispatch("result", matches.get(0));
                    }
                    dispatch("end", "");
                    destroyRecognizer();
                }

                @Override
                public void onPartialResults(Bundle partialResults) {
                    ArrayList<String> matches =
                            partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (matches != null && !matches.isEmpty()) {
                        dispatch("partial", matches.get(0));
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

            recognizer.startListening(intent);
        } catch (Throwable t) {
            dispatch("error", "Не удалось запустить микрофон.");
            dispatch("end", "");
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

    private void dispatch(String event, String value) {
        mainHandler.post(() -> {
            if (webView == null) return;
            String js = "window.__alexOnNativeSpeech && window.__alexOnNativeSpeech("
                    + JSONObject.quote(event) + "," + JSONObject.quote(value != null ? value : "") + ");";
            webView.evaluateJavascript(js, null);
        });
    }

    public void release() {
        mainHandler.post(this::destroyRecognizer);
    }
}
