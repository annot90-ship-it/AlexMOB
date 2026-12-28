package com.alexmob.assistant;

import android.content.Context;
import android.content.res.AssetManager;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.JavascriptInterface;

import com.k2fsa.sherpa.onnx.GeneratedAudio;
import com.k2fsa.sherpa.onnx.OfflineTts;
import com.k2fsa.sherpa.onnx.OfflineTtsConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Полностью офлайн-мост нейросетевого синтеза речи (sherpa-onnx + русские модели Piper VITS).
 * Предзагружает модель в фоне и мгновенно отменяет генерацию/воспроизведение при stop().
 */
public class AlexNativeTtsBridge {
    private static final String TAG = "AlexNativeTTS";
    private static final String ASSETS_ROOT = "tts-models";

    private final Context appContext;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicLong requestSeq = new AtomicLong(0);
    private final AtomicBoolean speaking = new AtomicBoolean(false);
    private static volatile boolean anySpeaking = false;
    private static volatile AlexNativeTtsBridge activeBridge;
    private volatile boolean released = false;

    private OfflineTts currentTts = null;
    private String currentModelKey = "";
    private final Object trackLock = new Object();
    private volatile AudioTrack currentTrack = null;
    private volatile Boolean cachedAvailable = null;

    public AlexNativeTtsBridge(Context context) {
        this(context, true);
    }

    private AlexNativeTtsBridge(Context context, boolean preloadDefault) {
        this.appContext = context.getApplicationContext();
        AlexNativeTtsBridge previous = activeBridge;
        activeBridge = this;
        if (previous != null && previous != this && !previous.speaking.get()) previous.release();
        if (preloadDefault && isAvailable()) {
            executor.execute(() -> {
                try {
                    ensureEngineLoaded("dmitri");
                } catch (Throwable t) {
                    Log.w(TAG, "Предзагрузка модели отложена", t);
                }
            });
        }
    }

    private static AlexNativeTtsBridge getWakeBridge(Context context) {
        AlexNativeTtsBridge bridge = activeBridge;
        if (bridge != null && !bridge.released) return bridge;
        synchronized (AlexNativeTtsBridge.class) {
            bridge = activeBridge;
            if (bridge == null || bridge.released) bridge = new AlexNativeTtsBridge(context, false);
            return bridge;
        }
    }

    public static void preloadWakeVoice(Context context, String speakerId) {
        AlexNativeTtsBridge bridge = getWakeBridge(context);
        try {
            bridge.executor.execute(() -> {
                try {
                    bridge.ensureEngineLoaded(bridge.mapSpeakerToModelKey(speakerId));
                } catch (Throwable t) {
                    Log.w(TAG, "Не удалось заранее подготовить выбранный голос", t);
                }
            });
        } catch (RuntimeException ignored) {
        }
    }

    public static boolean speakWakeAck(Context context, String text, String speakerId, Runnable onDone) {
        return speakWakeAck(context, text, speakerId, 0.9f, onDone);
    }

    public static boolean speakWakeAck(Context context, String text, String speakerId, float volume, Runnable onDone) {
        AlexNativeTtsBridge bridge = getWakeBridge(context);
        float safeVolume = Math.max(0.08f, Math.min(1.0f, volume));
        String options = "{\"volume\":" + safeVolume + ",\"speed\":1.0}";
        return bridge.speakWithCompletion(text, speakerId, options, onDone);
    }

    @JavascriptInterface
    public boolean isAvailable() {
        Boolean cached = cachedAvailable;
        if (cached != null) return cached;
        try {
            String[] list = appContext.getAssets().list(ASSETS_ROOT);
            boolean found = false;
            if (list != null) {
                for (String item : list) {
                    if (item.endsWith(".onnx")) {
                        found = true;
                        break;
                    }
                }
            }
            cachedAvailable = found;
            return found;
        } catch (IOException e) {
            cachedAvailable = false;
            return false;
        }
    }

    @JavascriptInterface
    public boolean isSpeaking() {
        return speaking.get();
    }

    public static boolean isAnySpeaking() {
        return anySpeaking;
    }

    public static void releaseActive() {
        AlexNativeTtsBridge bridge = activeBridge;
        if (bridge != null) bridge.release();
    }

    @JavascriptInterface
    public String getEngineName() {
        return "sherpa-onnx-offline";
    }

    @JavascriptInterface
    public boolean speak(String text, String speakerId, String optionsJson) {
        return speakWithCompletion(text, speakerId, optionsJson, null);
    }

    private boolean speakWithCompletion(String text, String speakerId, String optionsJson, Runnable onDone) {
        if (released || text == null || text.trim().isEmpty() || !isAvailable()) return false;
        final long seq = requestSeq.incrementAndGet();
        AlexDiagnosticsLog.record(appContext, "tts.request", "seq=" + seq + " speaker=" + mapSpeakerToModelKey(speakerId));
        stopCurrentTrack();
        speaking.set(true);
        anySpeaking = true;
        AlexWakeWordService.onAssistantSpeechChanged(true);
        double parsedVolume = 0.9;
        double parsedSpeed = 1.0;
        if (optionsJson != null && !optionsJson.isEmpty()) {
            try {
                JSONObject opts = new JSONObject(optionsJson);
                parsedVolume = opts.optDouble("volume", 0.9);
                parsedSpeed = opts.optDouble("speed", 1.0);
            } catch (Exception ignored) {
            }
        }
        final float volume = (float) Math.max(0.08, Math.min(1.0, parsedVolume));
        final float speed = (float) Math.max(0.7, Math.min(1.3, parsedSpeed));
        final String modelKey = mapSpeakerToModelKey(speakerId);
        final String safeText = trimForFastStart(text.trim(), 480);
        try {
            executor.execute(() -> {
                try {
                    if (requestSeq.get() != seq) return;
                    OfflineTts tts = ensureEngineLoaded(modelKey);
                    if (tts == null || requestSeq.get() != seq) return;
                    AlexDiagnosticsLog.record(appContext, "tts.generation_started", "seq=" + seq);
                    GeneratedAudio audio = tts.generate(safeText, 0, speed);
                    AlexDiagnosticsLog.record(appContext, "tts.generation_finished", "seq=" + seq + " audio=" + (audio != null));
                    if (audio == null || requestSeq.get() != seq) return;
                    float[] samples = audio.getSamples();
                    int sampleRate = audio.getSampleRate();
                    if (samples == null || samples.length == 0 || sampleRate <= 0) return;
                    if (requestSeq.get() != seq) return;
                    AlexDiagnosticsLog.record(appContext, "tts.playback_start", "seq=" + seq + " samples=" + samples.length + " sampleRate=" + sampleRate);
                    playPcm(samples, sampleRate, volume, seq);
                } catch (Throwable error) {
                    AlexDiagnosticsLog.record(appContext, "tts.exception", "seq=" + seq + " type=" + error.getClass().getSimpleName());
                    Log.e(TAG, "Ошибка офлайн-синтеза речи", error);
                } finally {
                    if (requestSeq.get() == seq) {
                        AlexDiagnosticsLog.record(appContext, "tts.request_finished", "seq=" + seq);
                        speaking.set(false);
                        anySpeaking = false;
                        AlexWakeWordService.onAssistantSpeechChanged(false);
                    }
                    if (onDone != null) new Handler(Looper.getMainLooper()).post(onDone);
                }
            });
        } catch (RuntimeException rejected) {
            AlexDiagnosticsLog.record(appContext, "tts.executor_rejected", "type=" + rejected.getClass().getSimpleName());
            speaking.set(false);
            anySpeaking = false;
            AlexWakeWordService.onAssistantSpeechChanged(false);
            return false;
        }
        return true;
    }

    @JavascriptInterface
    public void stop() {
        AlexDiagnosticsLog.record(appContext, "tts.stop_requested", "");
        requestSeq.incrementAndGet();
        speaking.set(false);
        anySpeaking = false;
        AlexWakeWordService.onAssistantSpeechChanged(false);
        stopCurrentTrack();
    }

    public void release() {
        if (released) return;
        released = true;
        if (activeBridge == this) activeBridge = null;
        requestSeq.incrementAndGet();
        speaking.set(false);
        anySpeaking = false;
        AlexWakeWordService.onAssistantSpeechChanged(false);
        stopCurrentTrack();
        try {
            executor.execute(() -> {
                if (currentTts != null) {
                    try {
                        currentTts.release();
                    } catch (Throwable ignored) {
                    }
                    currentTts = null;
                    currentModelKey = "";
                }
            });
        } catch (RuntimeException ignored) {
        }
        executor.shutdown();
    }

    private String trimForFastStart(String s, int maxLen) {
        if (s.length() <= maxLen) return s;
        int cut = s.lastIndexOf('.', maxLen);
        if (cut < maxLen / 2) cut = s.lastIndexOf(' ', maxLen);
        return cut > 0 ? s.substring(0, cut + 1).trim() : s.substring(0, maxLen).trim();
    }

    private String mapSpeakerToModelKey(String speakerId) {
        if (speakerId == null) return "dmitri";
        String key = speakerId.toLowerCase();
        if (key.contains("ruslan") || key.contains("eugene") || key.contains("male_mid")) {
            return "ruslan";
        }
        if (key.contains("irina") || key.contains("baya") || key.contains("kseniya") || key.contains("female")) {
            return "irina";
        }
        return "dmitri";
    }

    private OfflineTts ensureEngineLoaded(String modelKey) throws IOException {
        if (currentTts != null && modelKey.equals(currentModelKey)) {
            return currentTts;
        }

        if (currentTts != null) {
            try {
                currentTts.release();
            } catch (Throwable ignored) {
            }
            currentTts = null;
            currentModelKey = "";
        }

        String onnxAsset = "ru_RU-" + modelKey + "-medium.onnx";
        String tokensAsset = modelKey + ".tokens.txt";

        File outDir = new File(appContext.getFilesDir(), ASSETS_ROOT);
        if (!outDir.exists() && !outDir.mkdirs()) {
            throw new IOException("Не удалось создать папку моделей: " + outDir.getAbsolutePath());
        }

        File espeakOut = new File(outDir, "espeak-ng-data");
        String[] espeakFiles = espeakOut.list();
        if (!espeakOut.exists() || espeakFiles == null || espeakFiles.length == 0) {
            copyAssetDir(appContext.getAssets(), ASSETS_ROOT + "/espeak-ng-data", espeakOut);
        }

        File onnxFile = new File(outDir, onnxAsset);
        if (!onnxFile.exists() || onnxFile.length() == 0) {
            copyAssetFile(appContext.getAssets(), ASSETS_ROOT + "/" + onnxAsset, onnxFile);
        }

        File tokensFile = new File(outDir, tokensAsset);
        if (!tokensFile.exists() || tokensFile.length() == 0) {
            copyAssetFile(appContext.getAssets(), ASSETS_ROOT + "/" + tokensAsset, tokensFile);
        }

        OfflineTtsVitsModelConfig vits = new OfflineTtsVitsModelConfig();
        vits.setModel(onnxFile.getAbsolutePath());
        vits.setTokens(tokensFile.getAbsolutePath());
        vits.setDataDir(espeakOut.getAbsolutePath());
        vits.setNoiseScale(0.667f);
        vits.setNoiseScaleW(0.8f);
        vits.setLengthScale(1.0f);

        OfflineTtsModelConfig modelConfig = new OfflineTtsModelConfig();
        modelConfig.setVits(vits);
        modelConfig.setNumThreads(3);
        modelConfig.setDebug(false);
        modelConfig.setProvider("cpu");

        OfflineTtsConfig config = new OfflineTtsConfig();
        config.setModel(modelConfig);
        config.setMaxNumSentences(1);
        config.setSilenceScale(0.18f);

        currentTts = new OfflineTts(null, config);
        currentModelKey = modelKey;
        return currentTts;
    }

    private void playPcm(float[] samples, int sampleRate, float volume, long seq) {
        if (requestSeq.get() != seq) return;

        short[] pcm = new short[samples.length];
        for (int i = 0; i < samples.length; i++) {
            float v = samples[i] * volume;
            if (v > 1.0f) v = 1.0f;
            if (v < -1.0f) v = -1.0f;
            pcm[i] = (short) (v * Short.MAX_VALUE);
        }

        int minBuf = AudioTrack.getMinBufferSize(
                sampleRate,
                AudioFormat.CHANNEL_OUT_MONO,
                AudioFormat.ENCODING_PCM_16BIT
        );
        int chunkShorts = Math.max(1024, minBuf / 4);
        int bufSize = Math.max(minBuf * 2, chunkShorts * 2);

        AudioTrack track = new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build())
                .setAudioFormat(new AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(sampleRate)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build())
                .setBufferSizeInBytes(bufSize)
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build();

        synchronized (trackLock) {
            if (requestSeq.get() != seq) {
                track.release();
                return;
            }
            currentTrack = track;
            track.play();
        }

        int offset = 0;
        try {
            while (offset < pcm.length && requestSeq.get() == seq) {
                int toWrite = Math.min(chunkShorts, pcm.length - offset);
                int written = 0;
                synchronized (trackLock) {
                    if (currentTrack != track || requestSeq.get() != seq) break;
                    written = track.write(pcm, offset, toWrite);
                }
                if (written <= 0) break;
                offset += written;
            }
            // Ждём фактического доигрывания буфера, чтобы конец фразы не обрезался.
            long maxWaitMs = (long) ((bufSize * 1000.0) / (sampleRate * 2.0)) + 250L;
            long waited = 0L;
            while (requestSeq.get() == seq && waited < maxWaitMs) {
                int head;
                synchronized (trackLock) {
                    if (currentTrack != track) break;
                    head = track.getPlaybackHeadPosition();
                }
                if (head >= offset) break;
                Thread.sleep(25);
                waited += 25;
            }
        } catch (Throwable ignored) {
        } finally {
            synchronized (trackLock) {
                if (currentTrack == track) {
                    currentTrack = null;
                    try {
                        track.stop();
                    } catch (Throwable ignored) {
                    }
                    try {
                        track.release();
                    } catch (Throwable ignored) {
                    }
                }
            }
        }
    }

    private void stopCurrentTrack() {
        synchronized (trackLock) {
            AudioTrack track = currentTrack;
            currentTrack = null;
            if (track != null) {
                try {
                    track.pause();
                    track.flush();
                    track.stop();
                } catch (Throwable ignored) {
                }
                try {
                    track.release();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private void copyAssetDir(AssetManager am, String assetPath, File outDir) throws IOException {
        String[] children = am.list(assetPath);
        if (children == null || children.length == 0) {
            copyAssetFile(am, assetPath, outDir);
            return;
        }
        if (!outDir.exists() && !outDir.mkdirs()) {
            throw new IOException("Не удалось создать папку: " + outDir.getAbsolutePath());
        }
        for (String child : children) {
            copyAssetDir(am, assetPath + "/" + child, new File(outDir, child));
        }
    }

    private void copyAssetFile(AssetManager am, String assetPath, File outFile) throws IOException {
        File parent = outFile.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            throw new IOException("Не удалось создать папку: " + parent.getAbsolutePath());
        }
        try (InputStream in = am.open(assetPath);
             OutputStream out = new FileOutputStream(outFile)) {
            byte[] buffer = new byte[16384];
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
            }
        }
    }
}
