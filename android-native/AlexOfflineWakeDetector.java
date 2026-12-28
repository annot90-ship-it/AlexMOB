package com.alexmob.assistant;

import android.content.Context;
import android.content.res.AssetManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import com.k2fsa.sherpa.onnx.FeatureConfig;
import com.k2fsa.sherpa.onnx.OfflineModelConfig;
import com.k2fsa.sherpa.onnx.OfflineRecognizer;
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig;
import com.k2fsa.sherpa.onnx.OfflineRecognizerResult;
import com.k2fsa.sherpa.onnx.OfflineStream;
import com.k2fsa.sherpa.onnx.OfflineTransducerModelConfig;
import com.k2fsa.sherpa.onnx.SileroVadModelConfig;
import com.k2fsa.sherpa.onnx.SpeechSegment;
import com.k2fsa.sherpa.onnx.Vad;
import com.k2fsa.sherpa.onnx.VadModelConfig;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Тихий фоновый детектор имени помощника на базе AudioRecord + Silero VAD +
 * офлайн-модели sherpa-onnx-small-zipformer-ru (без системного SpeechRecognizer).
 *
 * Гарантирует:
 * - отсутствие системных звуков старта/окончания микрофона в фоне;
 * - отсутствие постоянной отправки речи в Google/сеть;
 * - запуск распознавания только на коротких речевых отрезках, найденных VAD;
 * - быстрое освобождение микрофона при переходе к ручному вводу, плавающей кнопке или TTS.
 */
final class AlexOfflineWakeDetector {
    private static final String TAG = "AlexOfflineWake";
    private static final String ASSETS_DIR = "wake-models";
    private static final String VAD_FILE = "silero_vad.onnx";
    private static final String ENCODER_FILE = "encoder.int8.onnx";
    private static final String DECODER_FILE = "decoder.onnx";
    private static final String JOINER_FILE = "joiner.int8.onnx";
    private static final String TOKENS_FILE = "tokens.txt";
    private static final String[] REQUIRED_FILES = new String[]{
            VAD_FILE, ENCODER_FILE, DECODER_FILE, JOINER_FILE, TOKENS_FILE
    };

    private static final int SAMPLE_RATE = 16000;
    private static final int WINDOW_SAMPLES = 512; // 32 мс на окно для Silero VAD 16 кГц
    private static final float MIN_SILENCE_SEC = 0.45f;
    private static final float MIN_SPEECH_SEC = 0.22f;
    private static final float MAX_SPEECH_SEC = 5.5f;
    private static final long STOP_JOIN_TIMEOUT_MS = 900L;

    interface Callback {
        void onStarted(long sessionId);

        void onSegmentRecognized(long sessionId, String text, long durationMs, long decodeMs);

        void onError(long sessionId, String reason);
    }

    private final Context appContext;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService decodeExecutor = Executors.newSingleThreadExecutor();
    private final Object lifecycleLock = new Object();
    private final Object engineLock = new Object();
    private final AtomicBoolean active = new AtomicBoolean(false);
    private final AtomicBoolean decodeBusy = new AtomicBoolean(false);
    private final AtomicLong sessionSeq = new AtomicLong(0);

    private volatile AudioRecord audioRecord;
    private volatile Thread readerThread;
    private volatile int currentSensitivity = 50;
    private volatile boolean released = false;

    private OfflineRecognizer recognizer;
    private Vad vad;
    private float loadedVadThreshold = -1f;
    private volatile Boolean cachedAvailable = null;

    AlexOfflineWakeDetector(Context context) {
        this.appContext = context.getApplicationContext();
    }

    boolean isAvailable() {
        Boolean cached = cachedAvailable;
        if (cached != null) return cached;
        boolean ok = areModelsOnDisk();
        if (!ok) {
            try {
                String[] list = appContext.getAssets().list(ASSETS_DIR);
                if (list != null) {
                    Set<String> present = new HashSet<>(Arrays.asList(list));
                    ok = true;
                    for (String name : REQUIRED_FILES) {
                        if (!present.contains(name)) {
                            ok = false;
                            break;
                        }
                    }
                }
            } catch (IOException ignored) {
                ok = false;
            }
        }
        cachedAvailable = ok;
        return ok;
    }

    boolean isListening() {
        return active.get();
    }

    void updateSensitivity(int sensitivity) {
        currentSensitivity = clampSensitivity(sensitivity);
    }

    boolean start(int sensitivity, Callback callback) {
        if (released || !isAvailable()) return false;
        currentSensitivity = clampSensitivity(sensitivity);
        synchronized (lifecycleLock) {
            if (active.get()) return true;
            final long sessionId = sessionSeq.incrementAndGet();
            active.set(true);
            Thread thread = new Thread(() -> runLoop(sessionId, callback), "alexmob-offline-wake");
            thread.setPriority(Thread.NORM_PRIORITY);
            readerThread = thread;
            thread.start();
            return true;
        }
    }

    void stop() {
        Thread threadToJoin;
        AudioRecord recordToStop;
        synchronized (lifecycleLock) {
            active.set(false);
            sessionSeq.incrementAndGet();
            recordToStop = audioRecord;
            audioRecord = null;
            threadToJoin = readerThread;
            readerThread = null;
        }
        if (recordToStop != null) {
            try {
                recordToStop.stop();
            } catch (Throwable ignored) {
            }
        }
        if (threadToJoin != null && threadToJoin != Thread.currentThread()) {
            try {
                threadToJoin.join(STOP_JOIN_TIMEOUT_MS);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
        if (recordToStop != null) {
            try {
                recordToStop.release();
            } catch (Throwable ignored) {
            }
        }
    }

    void release() {
        if (released) return;
        released = true;
        stop();
        try {
            decodeExecutor.execute(this::releaseModelsLocked);
        } catch (RuntimeException ignored) {
        }
        decodeExecutor.shutdown();
    }

    private void runLoop(long sessionId, Callback callback) {
        AudioRecord record = null;
        try {
            ensureModelsLoaded(sensitivityToVadThreshold(currentSensitivity));
            if (!isSessionCurrent(sessionId)) return;

            record = openAudioRecord();
            if (record == null) {
                notifyError(sessionId, callback, "audio_record_init_failed");
                return;
            }
            synchronized (lifecycleLock) {
                if (!isSessionCurrent(sessionId)) {
                    safeRelease(record);
                    return;
                }
                audioRecord = record;
            }

            synchronized (engineLock) {
                if (vad != null) vad.reset();
            }
            record.startRecording();
            if (record.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                notifyError(sessionId, callback, "audio_record_start_failed");
                return;
            }

            AlexDiagnosticsLog.record(appContext, "wake.offline_listen_start",
                    "id=" + sessionId + " threshold=" + sensitivityToVadThreshold(currentSensitivity));
            if (callback != null) {
                mainHandler.post(() -> {
                    if (isSessionCurrent(sessionId)) callback.onStarted(sessionId);
                });
            }

            short[] pcmBuf = new short[WINDOW_SAMPLES];
            float[] floatBuf = new float[WINDOW_SAMPLES];
            int consecutiveErrors = 0;

            while (isSessionCurrent(sessionId)) {
                int read = record.read(pcmBuf, 0, WINDOW_SAMPLES);
                if (!isSessionCurrent(sessionId)) break;
                if (read <= 0) {
                    consecutiveErrors++;
                    if (consecutiveErrors >= 10) {
                        notifyError(sessionId, callback, "audio_read_error_" + read);
                        return;
                    }
                    try {
                        Thread.sleep(20L);
                    } catch (InterruptedException ignored) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                    continue;
                }
                consecutiveErrors = 0;

                float[] input = read == WINDOW_SAMPLES ? floatBuf : new float[read];
                for (int i = 0; i < read; i++) {
                    input[i] = pcmBuf[i] / 32768.0f;
                }

                float[] completedSegment = null;
                synchronized (engineLock) {
                    if (vad == null) break;
                    vad.acceptWaveform(input);
                    while (!vad.empty()) {
                        SpeechSegment seg = vad.front();
                        float[] samples = seg != null ? seg.getSamples() : null;
                        vad.pop();
                        if (samples != null && samples.length >= (int) (SAMPLE_RATE * MIN_SPEECH_SEC)) {
                            completedSegment = samples;
                        }
                    }
                }

                if (completedSegment != null && isSessionCurrent(sessionId)) {
                    submitSegmentForDecode(sessionId, completedSegment, callback);
                }
            }
        } catch (SecurityException sec) {
            Log.e(TAG, "Нет разрешения RECORD_AUDIO для тихого детектора", sec);
            notifyError(sessionId, callback, "security_exception");
        } catch (Throwable error) {
            Log.e(TAG, "Ошибка тихого фонового детектора", error);
            AlexDiagnosticsLog.record(appContext, "wake.offline_init_failed",
                    "type=" + error.getClass().getSimpleName());
            notifyError(sessionId, callback, error.getClass().getSimpleName());
        } finally {
            boolean wasCurrent;
            synchronized (lifecycleLock) {
                wasCurrent = (sessionSeq.get() == sessionId);
                if (audioRecord == record) audioRecord = null;
                if (readerThread == Thread.currentThread()) readerThread = null;
                if (wasCurrent) active.set(false);
            }
            safeRelease(record);
            AlexDiagnosticsLog.record(appContext, "wake.offline_listen_stop", "id=" + sessionId);
        }
    }

    private void submitSegmentForDecode(long sessionId, float[] samples, Callback callback) {
        if (!decodeBusy.compareAndSet(false, true)) {
            AlexDiagnosticsLog.record(appContext, "wake.offline_segment_dropped_busy",
                    "id=" + sessionId + " samples=" + samples.length);
            return;
        }
        final long durationMs = (samples.length * 1000L) / SAMPLE_RATE;
        try {
            decodeExecutor.execute(() -> {
                long t0 = System.currentTimeMillis();
                try {
                    if (!isSessionCurrent(sessionId)) return;
                    String text = "";
                    synchronized (engineLock) {
                        if (recognizer == null || !isSessionCurrent(sessionId)) return;
                        OfflineStream stream = recognizer.createStream();
                        try {
                            stream.acceptWaveform(samples, SAMPLE_RATE);
                            recognizer.decode(stream);
                            OfflineRecognizerResult result = recognizer.getResult(stream);
                            if (result != null && result.getText() != null) {
                                text = result.getText().trim();
                            }
                        } finally {
                            try {
                                stream.release();
                            } catch (Throwable ignored) {
                            }
                        }
                    }
                    long decodeMs = System.currentTimeMillis() - t0;
                    if (!text.isEmpty() && isSessionCurrent(sessionId) && callback != null) {
                        final String recognized = text;
                        mainHandler.post(() -> {
                            if (isSessionCurrent(sessionId)) {
                                callback.onSegmentRecognized(sessionId, recognized, durationMs, decodeMs);
                            }
                        });
                    }
                } catch (Throwable error) {
                    AlexDiagnosticsLog.record(appContext, "wake.offline_decode_error",
                            "type=" + error.getClass().getSimpleName());
                } finally {
                    decodeBusy.set(false);
                }
            });
        } catch (RuntimeException rejected) {
            decodeBusy.set(false);
        }
    }

    private void notifyError(long sessionId, Callback callback, String reason) {
        if (callback == null) return;
        mainHandler.post(() -> {
            if (isSessionCurrent(sessionId)) {
                callback.onError(sessionId, reason);
            }
        });
    }

    private boolean isSessionCurrent(long sessionId) {
        return active.get() && sessionSeq.get() == sessionId && !released;
    }

    private AudioRecord openAudioRecord() {
        int minBuf = AudioRecord.getMinBufferSize(
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
        );
        if (minBuf <= 0) minBuf = WINDOW_SAMPLES * 2 * 8;
        int bufSize = Math.max(minBuf * 2, WINDOW_SAMPLES * 2 * 24);
        int[] sources = new int[]{
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                MediaRecorder.AudioSource.MIC
        };
        for (int source : sources) {
            AudioRecord candidate = null;
            try {
                candidate = new AudioRecord(
                        source,
                        SAMPLE_RATE,
                        AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT,
                        bufSize
                );
                if (candidate.getState() == AudioRecord.STATE_INITIALIZED) {
                    return candidate;
                }
                safeRelease(candidate);
            } catch (Throwable ignored) {
                safeRelease(candidate);
            }
        }
        return null;
    }

    private void safeRelease(AudioRecord record) {
        if (record == null) return;
        try {
            if (record.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) {
                record.stop();
            }
        } catch (Throwable ignored) {
        }
        try {
            record.release();
        } catch (Throwable ignored) {
        }
    }

    private void ensureModelsLoaded(float threshold) throws IOException {
        synchronized (engineLock) {
            boolean needVadRebuild = (vad == null || Math.abs(loadedVadThreshold - threshold) > 0.04f);
            if (recognizer != null && !needVadRebuild) return;

            File dir = ensureModelFilesExtracted();
            if (recognizer == null) {
                OfflineTransducerModelConfig transducer = new OfflineTransducerModelConfig();
                transducer.setEncoder(new File(dir, ENCODER_FILE).getAbsolutePath());
                transducer.setDecoder(new File(dir, DECODER_FILE).getAbsolutePath());
                transducer.setJoiner(new File(dir, JOINER_FILE).getAbsolutePath());

                OfflineModelConfig modelConfig = new OfflineModelConfig();
                modelConfig.setTransducer(transducer);
                modelConfig.setTokens(new File(dir, TOKENS_FILE).getAbsolutePath());
                modelConfig.setNumThreads(2);
                modelConfig.setProvider("cpu");
                modelConfig.setDebug(false);

                FeatureConfig featConfig = new FeatureConfig();
                featConfig.setSampleRate(SAMPLE_RATE);
                featConfig.setFeatureDim(80);

                OfflineRecognizerConfig config = new OfflineRecognizerConfig();
                config.setFeatConfig(featConfig);
                config.setModelConfig(modelConfig);
                config.setDecodingMethod("greedy_search");

                recognizer = new OfflineRecognizer(null, config);
            }

            if (needVadRebuild) {
                if (vad != null) {
                    try {
                        vad.release();
                    } catch (Throwable ignored) {
                    }
                    vad = null;
                }
                SileroVadModelConfig silero = new SileroVadModelConfig();
                silero.setModel(new File(dir, VAD_FILE).getAbsolutePath());
                silero.setThreshold(threshold);
                silero.setMinSilenceDuration(MIN_SILENCE_SEC);
                silero.setMinSpeechDuration(MIN_SPEECH_SEC);
                silero.setWindowSize(WINDOW_SAMPLES);
                silero.setMaxSpeechDuration(MAX_SPEECH_SEC);

                VadModelConfig vadConfig = new VadModelConfig();
                vadConfig.setSileroVadModelConfig(silero);
                vadConfig.setSampleRate(SAMPLE_RATE);
                vadConfig.setNumThreads(1);
                vadConfig.setProvider("cpu");
                vadConfig.setDebug(false);

                vad = new Vad(null, vadConfig);
                loadedVadThreshold = threshold;
            }
            AlexDiagnosticsLog.record(appContext, "wake.offline_init_ok",
                    "threshold=" + threshold);
        }
    }

    private void releaseModelsLocked() {
        synchronized (engineLock) {
            if (vad != null) {
                try {
                    vad.release();
                } catch (Throwable ignored) {
                }
                vad = null;
                loadedVadThreshold = -1f;
            }
            if (recognizer != null) {
                try {
                    recognizer.release();
                } catch (Throwable ignored) {
                }
                recognizer = null;
            }
        }
    }

    private boolean areModelsOnDisk() {
        File dir = new File(appContext.getFilesDir(), ASSETS_DIR);
        if (!dir.exists()) return false;
        for (String name : REQUIRED_FILES) {
            File file = new File(dir, name);
            if (!file.exists() || file.length() == 0L) return false;
        }
        return true;
    }

    private File ensureModelFilesExtracted() throws IOException {
        File outDir = new File(appContext.getFilesDir(), ASSETS_DIR);
        if (!outDir.exists() && !outDir.mkdirs()) {
            throw new IOException("Не удалось создать папку wake-моделей");
        }
        AssetManager am = appContext.getAssets();
        for (String name : REQUIRED_FILES) {
            File target = new File(outDir, name);
            if (!target.exists() || target.length() == 0L) {
                copyAssetFile(am, ASSETS_DIR + "/" + name, target);
            }
        }
        return outDir;
    }

    private void copyAssetFile(AssetManager am, String assetPath, File outFile) throws IOException {
        File tmp = new File(outFile.getAbsolutePath() + ".tmp");
        try (InputStream in = am.open(assetPath);
             OutputStream out = new FileOutputStream(tmp)) {
            byte[] buffer = new byte[16384];
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
            }
        }
        if (outFile.exists() && !outFile.delete()) {
            throw new IOException("Не удалось заменить файл модели: " + outFile.getName());
        }
        if (!tmp.renameTo(outFile)) {
            throw new IOException("Не удалось сохранить файл модели: " + outFile.getName());
        }
    }

    private static int clampSensitivity(int value) {
        return Math.max(15, Math.min(100, value));
    }

    private static float sensitivityToVadThreshold(int sensitivity) {
        // Чувствительность 15..100 -> порог Silero VAD 0.62..0.38 (по умолчанию 50 -> 0.50).
        float clamped = clampSensitivity(sensitivity);
        float t = 0.62f - ((clamped - 15f) / 85f) * 0.24f;
        return Math.round(t * 100f) / 100f;
    }
}
