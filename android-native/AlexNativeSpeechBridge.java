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
    private static final long WAKE_HANDOFF_DELAY_MS = 260L;
    private static final long BUSY_RETRY_DELAY_MS = 450L;

    private static volatile boolean foregroundListening = false;
    private static volatile boolean externalMediaActive = false;
    private final Activity activity;
    private final WebView webView;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicLong sessionSeq = new AtomicLong(0);
    private SpeechRecognizer recognizer;
    private String pendingMode = null;
    private Runnable pendingStartRunnable = null;
    private boolean retriedAfterBusy = false;

    public static boolean isForegroundListening() {
        return foregroundListening || externalMediaActive;
    }

    public static void setExternalMediaActive(boolean active) {
        externalMediaActive = active;
        if (active) {
            AlexWakeWordService.pauseForExternalListening();
        }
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
        AlexDiagnosticsLog.record(activity, "speech.start_requested", "mode=" + safeMode + " session=" + mySession);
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
            retriedAfterBusy = false;
            scheduleStartWithWakePause(safeMode, mySession);
        });
    }

    @JavascriptInterface
    public void stop() {
        mainHandler.post(() -> {
            pendingMode = null;
            cancelPendingStart();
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
            boolean hadActiveSession = foregroundListening || recognizer != null
                    || pendingMode != null || pendingStartRunnable != null;
            pendingMode = null;
            cancelPendingStart();
            destroyRecognizer();
            if (hadActiveSession) {
                dispatch("end", "", cancelSession);
            } else {
                AlexDiagnosticsLog.record(activity, "speech.cancel_ignored_idle", "session=" + cancelSession);
            }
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
                if (sessionSeq.get() == mySession) {
                    retriedAfterBusy = false;
                    scheduleStartWithWakePause(mode, mySession);
                }
            });
        } else {
            final long currentSession = sessionSeq.get();
            pendingMode = null;
            dispatch("error", "Нет разрешения на микрофон. Разрешите доступ в настройках приложения.", currentSession);
            dispatch("end", "", currentSession);
        }
    }

    private void cancelPendingStart() {
        if (pendingStartRunnable != null) {
            mainHandler.removeCallbacks(pendingStartRunnable);
            pendingStartRunnable = null;
        }
    }

    private void scheduleStartWithWakePause(String mode, long mySession) {
        cancelPendingStart();
        // Сразу отмечаем приоритет переднего плана и просим фоновую службу освободить микрофон,
        // иначе Android вернёт ERROR_RECOGNIZER_BUSY.
        foregroundListening = true;
        boolean wakeWasRunning = AlexWakeWordService.isRunning();
        if (wakeWasRunning) {
            AlexWakeWordService.pauseForExternalListening();
            Runnable task = () -> {
                pendingStartRunnable = null;
                if (sessionSeq.get() != mySession) return;
                startInternal(mode, mySession);
            };
            pendingStartRunnable = task;
            mainHandler.postDelayed(task, WAKE_HANDOFF_DELAY_MS);
            return;
        }
        startInternal(mode, mySession);
    }

    private void startInternal(String mode, long mySession) {
        if (sessionSeq.get() != mySession) return;
        AlexDiagnosticsLog.record(activity, "speech.start_internal", "mode=" + mode + " session=" + mySession);
        destroyRecognizerOnly();
        if (!SpeechRecognizer.isRecognitionAvailable(activity)) {
            foregroundListening = false;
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
                    AlexDiagnosticsLog.record(activity, "speech.ready", "mode=" + mode + " session=" + mySession);
                    dispatch("ready", mode, mySession);
                }

                @Override
                public void onBeginningOfSpeech() {
                    AlexDiagnosticsLog.record(activity, "speech.beginning_of_speech", "mode=" + mode + " session=" + mySession);
                }

                @Override
                public void onRmsChanged(float rmsdB) {}

                @Override
                public void onBufferReceived(byte[] buffer) {}

                @Override
                public void onEndOfSpeech() {
                    AlexDiagnosticsLog.record(activity, "speech.end_of_speech", "mode=" + mode + " session=" + mySession);
                }

                @Override
                public void onError(int error) {
                    if (sessionSeq.get() != mySession) return;
                    AlexDiagnosticsLog.record(activity, "speech.error", "mode=" + mode + " session=" + mySession + " code=" + error);
                    boolean permissionError = error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS;
                    boolean permissionGranted = hasPermission();
                    boolean isBusy = (error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY
                            || error == SpeechRecognizer.ERROR_AUDIO);
                    // Некоторые прошивки возвращают INSUFFICIENT_PERMISSIONS, когда фоновой
                    // SpeechRecognizer ещё не освободил микрофон. При реально выданном
                    // RECORD_AUDIO делаем один повтор после полного освобождения микрофона.
                    if ((isBusy || (permissionError && permissionGranted)) && !retriedAfterBusy) {
                        retriedAfterBusy = true;
                        destroyRecognizerOnly();
                        foregroundListening = true;
                        AlexWakeWordService.pauseForExternalListening();
                        cancelPendingStart();
                        Runnable retry = () -> {
                            pendingStartRunnable = null;
                            if (sessionSeq.get() != mySession) return;
                            startInternal(mode, mySession);
                        };
                        pendingStartRunnable = retry;
                        mainHandler.postDelayed(retry, permissionError ? 900L : BUSY_RETRY_DELAY_MS);
                        return;
                    }
                    if (permissionError) {
                        dispatch("error", permissionGranted
                                ? "Android SpeechRecognizer отказал в микрофоне при выданном RECORD_AUDIO. Проверьте системный переключатель доступа к микрофону и журнал Alex."
                                : "Нет разрешения RECORD_AUDIO. Разрешите микрофон в настройках Android.", mySession);
                        dispatch("end", "", mySession);
                        destroyRecognizer();
                        return;
                    }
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
                    AlexDiagnosticsLog.record(activity, "speech.results", "mode=" + mode + " session=" + mySession
                            + " count=" + (matches != null ? matches.size() : 0)
                            + " firstLength=" + (matches != null && !matches.isEmpty() ? matches.get(0).length() : 0));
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
                    AlexDiagnosticsLog.record(activity, "speech.partial_results", "mode=" + mode + " session=" + mySession
                            + " count=" + (matches != null ? matches.size() : 0)
                            + " firstLength=" + (matches != null && !matches.isEmpty() ? matches.get(0).length() : 0));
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
            AlexDiagnosticsLog.record(activity, "speech.start_exception", "mode=" + mode + " session=" + mySession + " type=" + t.getClass().getSimpleName());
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

    private void destroyRecognizerOnly() {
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

    private void destroyRecognizer() {
        foregroundListening = false;
        destroyRecognizerOnly();
    }

    private void dispatch(String event, String value, long eventSession) {
        AlexDiagnosticsLog.record(activity, "speech.dispatch_" + event, "session=" + eventSession
                + " valueLength=" + (value != null ? value.length() : 0));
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
