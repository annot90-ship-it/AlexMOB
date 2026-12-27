package com.alexmob.assistant;

import android.Manifest;
import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Color;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.util.DisplayMetrics;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Служба специальных возможностей Алекса:
 * - жесты перелистывания экранов (TikTok и любые другие приложения);
 * - поиск и нажатие видимых кнопок/пунктов меню по тексту («нажми настройки»);
 * - системные действия («домой», «выйди», «недавние»);
 * - компактная плавающая кнопка микрофона (TYPE_ACCESSIBILITY_OVERLAY, без отдельного
 *   разрешения SYSTEM_ALERT_WINDOW), автоматически скрывается внутри самого Алекса
 *   и появляется в других приложениях.
 */
public final class AlexAccessibilityService extends AccessibilityService {
    private static final String PREFS_NAME = "alex_overlay_prefs";
    private static final String KEY_FLOATING_MIC = "floating_mic_enabled";
    private static final String KEY_BTN_X = "floating_btn_x";
    private static final String KEY_BTN_Y = "floating_btn_y";
    private static final String KEY_BTN_X_PCT = "floating_btn_x_pct";
    private static final String KEY_BTN_Y_PCT = "floating_btn_y_pct";
    private static final String KEY_BTN_IDLE_OPACITY = "floating_btn_idle_opacity";
    private static final String KEY_BTN_IDLE_DELAY = "floating_btn_idle_delay";
    private static final float DEFAULT_BTN_X_PCT = 4f;
    private static final float DEFAULT_BTN_Y_PCT = 42f;
    private static final int DEFAULT_BTN_IDLE_OPACITY = 50;
    private static final int DEFAULT_BTN_IDLE_DELAY = 30;
    private static final int MAX_SWIPE_COUNT = 20;
    private static final int MAX_TREE_DEPTH = 24;
    private static final int MAX_TREE_NODES = 450;
    private static final long LONG_PRESS_MS = 650L;
    private static final long OVERLAY_HANDOFF_DELAY_MS = 260L;
    private static final long OVERLAY_RETRY_DELAY_MS = 420L;
    // TikTok считает два тапа подряд лайком (сердечком). Держим безопасный зазор.
    private static final long MIN_TIKTOK_TAP_GAP_MS = 950L;

    private static final Pattern COUNT_SWIPE_PATTERN = Pattern.compile(
            "(?:на )?(\\d{1,2}) (?:страниц\\S* |видео |ролик\\S* )?(выше|ниже|вверх|вниз|вперед|назад)"
    );

    private static final Map<String, String[]> UI_SYNONYMS = new HashMap<>();
    static {
        UI_SYNONYMS.put("профиль", new String[]{"profile", "профиль", "я", "me"});
        UI_SYNONYMS.put("настройки", new String[]{"settings", "настройки", "параметры"});
        UI_SYNONYMS.put("поиск", new String[]{"search", "поиск", "найти"});
        UI_SYNONYMS.put("офлайн", new String[]{"offline", "офлайн", "оффлайн"});
        UI_SYNONYMS.put("оффлайн", new String[]{"offline", "офлайн", "оффлайн"});
        UI_SYNONYMS.put("очистить", new String[]{"clear", "очистить", "удалить"});
        UI_SYNONYMS.put("скачать", new String[]{"download", "скачать", "загрузить"});
        UI_SYNONYMS.put("загрузить", new String[]{"download", "скачать", "загрузить"});
        UI_SYNONYMS.put("меню", new String[]{"menu", "меню", "ещё", "more"});
        UI_SYNONYMS.put("главная", new String[]{"home", "главная", "рекомендации"});
    }

    private static final String TAG = "AlexAccessibility";
    private static final int PAUSE_NONE = 0;
    private static final int PAUSE_MEDIA_KEY = 1;
    private static final int PAUSE_TIKTOK_TAP = 2;

    private static final int MIN_AUTO_SWIPE_SEC = 3;
    private static final int MAX_AUTO_SWIPE_SEC = 300;
    private static final Pattern AUTO_SWIPE_CONTEXT_PATTERN = Pattern.compile(
            "(?:лист|пролист|перелист|свайп|дальше|авто|видео|ролик|тикток|лент|экран)"
    );
    private static final Pattern AUTO_SWIPE_INTERVAL_PATTERN = Pattern.compile(
            "кажд(?:ые|ую|ый)\\s+(?:(\\d{1,3})\\s+)?(секунд[а-я]*|сек|с(?=\\s|$)|минут[а-я]*|мин|полминут[а-я]*)"
    );
    private static final Pattern AUTO_SWIPE_EVERY_WORD_PATTERN = Pattern.compile(
            "(?:через|раз\\s+в)\\s+(?:(\\d{1,3})\\s+)?(секунд[а-я]*|сек|с(?=\\s|$)|минут[а-я]*|мин)"
    );
    private static final Pattern AUTO_SWIPE_HALF_MIN_PATTERN = Pattern.compile(
            "(?:раз\\s+в|через)\\s+полминут[а-я]*"
    );
    private static final Pattern STOP_AUTO_SWIPE_PATTERN = Pattern.compile(
            "(?:останови|выключи|отключи|хватит|прекрати|не|стоп)\\s+(?:авто\\s*)?(?:(?:про|пере)\\s*)?(?:лист(?:ать|ание|ай|ывать|ывание|ывай)|скролл(?:ить|инг)?|свайп(?:ать|и)?)"
    );

    private static volatile AlexAccessibilityService instance;
    private static volatile int activePauseMethod = PAUSE_NONE;
    private static volatile long lastTikTokTapMs = 0L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private WindowManager windowManager;
    private ImageView floatingButton;
    private WindowManager.LayoutParams floatingParams;
    private TextView statusPill;
    private WindowManager.LayoutParams statusParams;
    private View callBannerView;
    private WindowManager.LayoutParams callBannerParams;
    private SpeechRecognizer speechRecognizer;
    private boolean isListening = false;
    private boolean overlayHandOffPending = false;
    private boolean retriedOverlayAfterBusy = false;
    private String currentPackage = "";
    private boolean longPressTriggered = false;
    private int autoSwipeIntervalSec = 0;
    private String autoSwipeTargetPkg = "";
    private final Runnable overlayStartRunnable = () -> {
        overlayHandOffPending = false;
        if (floatingButton == null) return;
        startOverlayListening();
    };
    private final Runnable pendingTikTokResumeRunnable = () -> {
        if (activePauseMethod != PAUSE_NONE) return;
        if (isTikTokPackage(getActiveAppPackage())) {
            dispatchCenterTap();
        }
    };
    private final Runnable autoSwipeRunnable = new Runnable() {
        @Override
        public void run() {
            if (autoSwipeIntervalSec <= 0) return;
            String activePkg = getActiveAppPackage();
            if (autoSwipeTargetPkg != null && !autoSwipeTargetPkg.isEmpty()
                    && activePkg != null && !activePkg.isEmpty()
                    && !activePkg.equals(autoSwipeTargetPkg)) {
                stopAutoSwipe(true);
                return;
            }
            if (!isListening && activePauseMethod == PAUSE_NONE) {
                dispatchSwipe("up", 1);
            }
            handler.postDelayed(this, autoSwipeIntervalSec * 1000L);
        }
    };
    private final Runnable hideStatusRunnable = this::hideStatusPill;
    private final Runnable idleFadeRunnable = this::applyIdleFadeNow;
    private final Runnable longPressRunnable = () -> {
        longPressTriggered = true;
        openAlexApp();
    };

    private static boolean isIgnoredSystemPackage(String pkg) {
        return pkg == null || pkg.isEmpty()
                || "com.android.systemui".equals(pkg)
                || "android".equals(pkg);
    }

    private String getActiveAppPackage() {
        try {
            AccessibilityNodeInfo root = getRootInActiveWindow();
            if (root != null) {
                CharSequence rootPkg = root.getPackageName();
                String resolved = rootPkg != null ? rootPkg.toString() : "";
                root.recycle();
                if (!isIgnoredSystemPackage(resolved)) {
                    return resolved;
                }
            }
        } catch (Throwable ignored) {
        }
        return currentPackage != null ? currentPackage : "";
    }

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
        windowManager = (WindowManager) getSystemService(WINDOW_SERVICE);
        handler.post(this::syncOverlayVisibility);
        // На MIUI WindowManager может быть ещё не готов в первую миллисекунду после привязки службы.
        handler.postDelayed(this::syncOverlayVisibility, 500L);
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null) return;
        if (event.getEventType() == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            CharSequence pkg = event.getPackageName();
            if (pkg == null) return;
            String pkgStr = pkg.toString();
            if (isIgnoredSystemPackage(pkgStr)) return;
            // Игнорируем события от нашего собственного оверлея (кнопки микрофона и плашки статуса),
            // иначе currentPackage подменяется на com.alexmob.assistant и кнопка сама себя удаляет.
            if (getPackageName().equals(pkgStr)) {
                CharSequence cls = event.getClassName();
                String clsStr = cls != null ? cls.toString() : "";
                if (!clsStr.contains("MainActivity")) {
                    return;
                }
            }
            if (!pkgStr.equals(currentPackage)) {
                currentPackage = pkgStr;
                if (autoSwipeIntervalSec > 0 && autoSwipeTargetPkg != null
                        && !autoSwipeTargetPkg.isEmpty() && !pkgStr.equals(autoSwipeTargetPkg)) {
                    handler.post(() -> stopAutoSwipe(true));
                }
                handler.post(this::syncOverlayVisibility);
            }
        }
    }

    @Override
    public void onInterrupt() {
        handler.post(this::stopOverlayListening);
    }

    @Override
    public void onDestroy() {
        if (instance == this) instance = null;
        stopAutoSwipe(false);
        handler.removeCallbacksAndMessages(null);
        stopOverlayListening();
        removeOverlayViews();
        super.onDestroy();
    }

    public static boolean isConnected() {
        return instance != null;
    }

    public static void stopAutoSwipeStatic() {
        AlexAccessibilityService service = instance;
        if (service != null) {
            service.handler.post(() -> service.stopAutoSwipe(false));
        }
    }

    /**
     * Показывает верхний всплывающий баннер входящего звонка (как в Telegram)
     * поверх любого открытого приложения на MIUI без отдельного разрешения оверлея.
     */
    public static boolean showIncomingCallBanner(String peerTitle, String statusText, boolean isVideo, String peerId) {
        AlexAccessibilityService service = instance;
        if (service == null || service.windowManager == null) return false;
        service.handler.post(() -> service.showIncomingCallBannerInternal(peerTitle, statusText, isVideo, peerId));
        return true;
    }

    public static void hideIncomingCallBanner() {
        AlexAccessibilityService service = instance;
        if (service == null) return;
        service.handler.post(service::hideIncomingCallBannerInternal);
    }

    public static boolean isInAnotherApp() {
        AlexAccessibilityService service = instance;
        if (service == null) return false;
        String activePkg = service.getActiveAppPackage();
        if (activePkg == null || activePkg.isEmpty()) {
            return false;
        }
        return !service.getPackageName().equals(activePkg);
    }

    public static void showOverlayHint(String text, long durationMs) {
        AlexAccessibilityService service = instance;
        if (service == null || text == null || text.isEmpty()) return;
        service.handler.post(() -> service.showStatusPill(text, durationMs));
    }

    private static volatile boolean taskDismissed = false;

    public static void setTaskDismissed(boolean dismissed) {
        taskDismissed = dismissed;
        AlexAccessibilityService service = instance;
        if (service != null) {
            service.handler.post(service::syncOverlayVisibility);
        }
    }

    public static void requestOverlaySync() {
        AlexAccessibilityService service = instance;
        if (service != null) {
            service.handler.post(service::syncOverlayVisibility);
        }
    }

    public static boolean isFloatingMicEnabled(Context context) {
        SharedPreferences prefs = context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return prefs.getBoolean(KEY_FLOATING_MIC, true);
    }

    public static void setFloatingMicEnabled(Context context, boolean enabled) {
        SharedPreferences prefs = context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putBoolean(KEY_FLOATING_MIC, enabled).apply();
        AlexAccessibilityService service = instance;
        if (service != null) {
            service.handler.post(service::syncOverlayVisibility);
        }
    }

    public static String getFloatingMicConfigJson(Context context) {
        SharedPreferences prefs = context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        try {
            JSONObject obj = new JSONObject();
            obj.put("enabled", prefs.getBoolean(KEY_FLOATING_MIC, true));
            obj.put("xPercent", prefs.getFloat(KEY_BTN_X_PCT, DEFAULT_BTN_X_PCT));
            obj.put("yPercent", prefs.getFloat(KEY_BTN_Y_PCT, DEFAULT_BTN_Y_PCT));
            obj.put("idleOpacity", prefs.getInt(KEY_BTN_IDLE_OPACITY, DEFAULT_BTN_IDLE_OPACITY));
            obj.put("idleDelaySec", prefs.getInt(KEY_BTN_IDLE_DELAY, DEFAULT_BTN_IDLE_DELAY));
            return obj.toString();
        } catch (Throwable ignored) {
            return "{}";
        }
    }

    public static void setFloatingMicConfigJson(Context context, String json) {
        if (context == null || json == null || json.trim().isEmpty()) return;
        try {
            JSONObject obj = new JSONObject(json);
            SharedPreferences prefs = context.getApplicationContext()
                    .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            SharedPreferences.Editor ed = prefs.edit();
            if (obj.has("enabled")) {
                ed.putBoolean(KEY_FLOATING_MIC, obj.optBoolean("enabled", true));
            }
            if (obj.has("xPercent")) {
                float xPct = (float) Math.max(0.0, Math.min(100.0, obj.optDouble("xPercent", DEFAULT_BTN_X_PCT)));
                ed.putFloat(KEY_BTN_X_PCT, xPct);
            }
            if (obj.has("yPercent")) {
                float yPct = (float) Math.max(0.0, Math.min(100.0, obj.optDouble("yPercent", DEFAULT_BTN_Y_PCT)));
                ed.putFloat(KEY_BTN_Y_PCT, yPct);
            }
            if (obj.has("idleOpacity")) {
                int opacity = Math.max(0, Math.min(100, obj.optInt("idleOpacity", DEFAULT_BTN_IDLE_OPACITY)));
                ed.putInt(KEY_BTN_IDLE_OPACITY, opacity);
            }
            if (obj.has("idleDelaySec")) {
                int delaySec = Math.max(0, Math.min(120, obj.optInt("idleDelaySec", DEFAULT_BTN_IDLE_DELAY)));
                ed.putInt(KEY_BTN_IDLE_DELAY, delaySec);
            }
            ed.apply();
            AlexAccessibilityService service = instance;
            if (service != null) {
                service.handler.post(() -> {
                    service.syncOverlayVisibility();
                    service.applyFloatingConfig();
                });
            }
        } catch (Throwable ignored) {
        }
    }

    public static boolean swipePages(String direction, int count) {
        AlexAccessibilityService service = instance;
        if (service == null || (!"up".equals(direction) && !"down".equals(direction))) return false;
        int safeCount = Math.max(1, Math.min(MAX_SWIPE_COUNT, count));
        return service.dispatchSwipe(direction, safeCount);
    }

    public static boolean clickNodeByText(String query) {
        AlexAccessibilityService service = instance;
        if (service == null || query == null || query.trim().isEmpty()) return false;
        return service.performClickByText(query.trim());
    }

    public static boolean performGlobalActionByName(String action) {
        AlexAccessibilityService service = instance;
        if (service == null || action == null) return false;
        switch (action.trim().toLowerCase(Locale.ROOT)) {
            case "back":
                service.stopAutoSwipe(false);
                return service.performGlobalAction(GLOBAL_ACTION_BACK);
            case "home":
                service.stopAutoSwipe(false);
                return service.performGlobalAction(GLOBAL_ACTION_HOME);
            case "recents":
                service.stopAutoSwipe(false);
                return service.performGlobalAction(GLOBAL_ACTION_RECENTS);
            case "lock":
                return lockScreen();
            default:
                return false;
        }
    }

    public static boolean lockScreen() {
        AlexAccessibilityService service = instance;
        if (service == null) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return false;
        service.stopAutoSwipe(false);
        return service.performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN);
    }

    public static boolean swipeUpToUnlock() {
        AlexAccessibilityService service = instance;
        if (service == null) return false;
        int[] screen = service.getScreenSize();
        float x = screen[0] * 0.5f;
        float startY = screen[1] * 0.85f;
        float endY = screen[1] * 0.20f;
        Path path = new Path();
        path.moveTo(x, startY);
        path.lineTo(x, endY);
        GestureDescription gesture = new GestureDescription.Builder()
                .addStroke(new GestureDescription.StrokeDescription(path, 0, 280))
                .build();
        try {
            return service.dispatchGesture(gesture, null, service.handler);
        } catch (Throwable t) {
            Log.w(TAG, "Не удалось выполнить свайп разблокировки", t);
            return false;
        }
    }

    public static boolean isOverlayListening() {
        AlexAccessibilityService service = instance;
        return service != null && (service.isListening || service.overlayHandOffPending);
    }

    private static boolean isTikTokPackage(String pkg) {
        if (pkg == null || pkg.isEmpty()) return false;
        String lower = pkg.toLowerCase(Locale.ROOT);
        return lower.contains("tiktok") || lower.contains("musically") || lower.contains("trill");
    }

    private static void sendMediaKey(Context context, int keyCode) {
        if (context == null) return;
        AudioManager am = (AudioManager) context.getApplicationContext().getSystemService(Context.AUDIO_SERVICE);
        if (am == null) return;
        long now = System.currentTimeMillis();
        am.dispatchMediaKeyEvent(new KeyEvent(now, now, KeyEvent.ACTION_DOWN, keyCode, 0));
        am.dispatchMediaKeyEvent(new KeyEvent(now, now, KeyEvent.ACTION_UP, keyCode, 0));
    }

    public static boolean pauseActiveMediaIfPlaying(Context context) {
        if (context == null || activePauseMethod != PAUSE_NONE) return false;
        try {
            AlexAccessibilityService service = instance;
            if (service != null) {
                service.handler.removeCallbacks(service.pendingTikTokResumeRunnable);
            }
            AudioManager am = (AudioManager) context.getApplicationContext().getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return false;
            boolean musicActive = am.isMusicActive();
            String activePkg = service != null ? service.getActiveAppPackage() : "";
            Log.i(TAG, "pauseActiveMediaIfPlaying: pkg=" + activePkg + ", musicActive=" + musicActive);
            if (!musicActive) return false;
            if (service != null && isTikTokPackage(activePkg)) {
                boolean tapped = service.dispatchCenterTap();
                if (tapped) {
                    activePauseMethod = PAUSE_TIKTOK_TAP;
                    return true;
                }
            }
            sendMediaKey(context, KeyEvent.KEYCODE_MEDIA_PAUSE);
            activePauseMethod = PAUSE_MEDIA_KEY;
            return true;
        } catch (Throwable t) {
            Log.w(TAG, "Не удалось поставить медиа на паузу", t);
            return false;
        }
    }

    public static void resumeMediaIfPausedByAlex(Context context, boolean allowResume) {
        int method = activePauseMethod;
        activePauseMethod = PAUSE_NONE;
        AlexAccessibilityService service = instance;
        if (service != null) {
            service.handler.removeCallbacks(service.pendingTikTokResumeRunnable);
        }
        if (method == PAUSE_NONE || !allowResume || context == null) return;
        try {
            if (method == PAUSE_TIKTOK_TAP) {
                if (service != null && isTikTokPackage(service.getActiveAppPackage())) {
                    long elapsed = System.currentTimeMillis() - lastTikTokTapMs;
                    long delay = elapsed < MIN_TIKTOK_TAP_GAP_MS ? (MIN_TIKTOK_TAP_GAP_MS - elapsed) : 0L;
                    if (delay > 0L) {
                        service.handler.postDelayed(service.pendingTikTokResumeRunnable, delay);
                    } else {
                        service.handler.post(service.pendingTikTokResumeRunnable);
                    }
                }
            } else if (method == PAUSE_MEDIA_KEY) {
                sendMediaKey(context, KeyEvent.KEYCODE_MEDIA_PLAY);
            }
        } catch (Throwable t) {
            Log.w(TAG, "Не удалось возобновить медиа", t);
        }
    }

    public static boolean isTikTokPausedByAlex() {
        return activePauseMethod == PAUSE_TIKTOK_TAP;
    }

    private static final String SWIPE_VERB_GROUP =
            "(?:про\\s*лис(?:т?(?:ни|ний|тай|тать|нуть|нул)|н[ие]|а[йть])"
            + "|про\\s*лес(?:т?(?:ни|ний|тай|тать|нуть|нул)|н[ие])"
            + "|пере\\s*лис(?:т?(?:ни|ний|тай|тать|нуть|нул)|н[ие]|а[йть])"
            + "|пере\\s*лес(?:т?(?:ни|ний|тай|тать|нуть|нул)|н[ие])"
            + "|прокрут(?:и|ить|ил)|подтян(?:и|уть|ул)|свайпн(?:и|уть|ул)|листай|полиста(?:й|ть|л)|крути)";

    private static final String SWIPE_TRAIL_WORDS =
            "(?:страниц[а-я]*|видео|ролик[а-я]*|ленту|лента|экран|вниз|дальше|вперед|давай|следующ[а-я]*|на|здесь|тут|сейчас|щас|уже|пожалуйста|спасибо)";

    private static String normalizeWakeCommand(String raw) {
        if (raw == null) return "";
        String clean = raw.toLowerCase(Locale.ROOT)
                .replace('ё', 'е')
                .replaceAll("[!?.…,;:«»\\\"()]+", " ")
                .replaceAll("\\s+", " ")
                .trim();
        if (clean.matches("^" + SWIPE_VERB_GROUP + "\\s+(?:.*\\s+)?(тикток|тик ток|тик-ток|tiktok|ютуб|ютюб|youtube|телеграм|telegram)$")) {
            clean = clean.replaceFirst("\\s+(тикток|тик ток|тик-ток|tiktok|ютуб|ютюб|youtube|телеграм|telegram)$", "").trim();
        }
        if (clean.matches("^переключ(?:и|ить|ил)\\s+(?:на\\s+)?(?:следующ[а-я]*\\s+|предыдущ[а-я]*\\s+)?(?:видео|ролик[а-я]*|страниц[а-я]*)(?:\\s+(?:пожалуйста|дальше|вперед|назад|тикток|тик ток|tiktok|ютуб|youtube))*$")) {
            return clean;
        }
        return clean;
    }

    public static boolean isSwipeWakeCommand(String raw) {
        if (raw == null || raw.trim().isEmpty()) return false;
        String clean = normalizeWakeCommand(raw);
        AlexAccessibilityService service = instance;
        if (service != null) {
            String customAction = AlexWakeWordService.matchCustomCommandAction(service, clean);
            if ("tiktok_next".equals(customAction) || "tiktok_prev".equals(customAction)
                    || "youtube_next".equals(customAction) || "youtube_prev".equals(customAction)) {
                return true;
            }
        }
        return isSwipePrevPhrase(clean) || isSwipeNextPhrase(clean) || COUNT_SWIPE_PATTERN.matcher(clean).find();
    }

    public static boolean isLeavingAppCommand(String raw) {
        if (raw == null || raw.trim().isEmpty()) return false;
        String clean = raw.toLowerCase(Locale.ROOT)
                .replace('ё', 'е')
                .replaceAll("[!?.…,;:«»\\\"()]+", " ")
                .replaceAll("\\s+", " ")
                .trim();
        AlexAccessibilityService service = instance;
        if (service != null) {
            String customAction = AlexWakeWordService.matchCustomCommandAction(service, clean);
            if ("tiktok_open".equals(customAction) || "youtube_open".equals(customAction)
                    || "tiktok_close".equals(customAction) || "youtube_close".equals(customAction)
                    || "tiktok_pause".equals(customAction) || "youtube_pause".equals(customAction)
                    || "sys_home".equals(customAction) || "sys_back".equals(customAction)
                    || "sys_recents".equals(customAction) || "sys_lock".equals(customAction)
                    || "sys_unlock".equals(customAction) || "custom_open_app".equals(customAction)) {
                return true;
            }
        }
        return isHomePhrase(clean) || isBackPhrase(clean) || isRecentsPhrase(clean)
                || isLockScreenPhrase(clean) || isUnlockScreenPhrase(clean)
                || clean.startsWith("открой ") || clean.startsWith("открыть ") || clean.startsWith("открыл ")
                || clean.startsWith("запусти ") || clean.startsWith("запустить ") || clean.startsWith("запустил ")
                || clean.startsWith("включи ") || clean.startsWith("включить ") || clean.startsWith("включил ")
                || clean.startsWith("зайди в ") || clean.startsWith("войди в ");
    }

    private static boolean isHomePhrase(String clean) {
        if (clean.equals("домой") || clean.equals("на главную") || clean.equals("рабочий стол")
                || clean.equals("главный экран") || clean.equals("сверни")
                || clean.equals("сверни все") || clean.equals("сверни всё")
                || clean.equals("сверни приложение") || clean.equals("сверни программу")
                || clean.equals("закрой приложение") || clean.equals("закрой программу")
                || clean.equals("закрыть приложение") || clean.equals("закрыть программу")
                || clean.equals("на рабочий стол") || clean.equals("открой рабочий стол")
                || clean.equals("перейди на рабочий стол") || clean.equals("выйди на рабочий стол")
                || clean.equals("вернись на рабочий стол") || clean.equals("покажи рабочий стол")
                || clean.equals("рабочий стол телефона") || clean.equals("на главную страницу")
                || clean.equals("на главную страницу телефона") || clean.equals("главная страница")
                || clean.equals("главная страница телефона") || clean.equals("главный экран телефона")
                || clean.equals("на главный экран") || clean.equals("открой главный экран")
                || clean.equals("выйди на главный экран") || clean.equals("перейди на главный экран")
                || clean.equals("вернись на главный экран") || clean.equals("домой на рабочий стол")) {
            return true;
        }
        return clean.matches("^(?:(?:перейди|выйди|вернись|открой|покажи|зайди|сверни(?:\\s+все)?\\s+и\\s+выйди)\\s+)?(?:на\\s+)?(?:рабоч[а-я]*\\s+стол|главн(?:ую|ая)\\s+страниц[а-я]*|главн(?:ый|ом)\\s+экран)(?:\\s+(?:телефона|смартфона|пожалуйста))?$")
                || clean.matches("^(закрой|закрыть|выйди из|выход из|убери|сверни)\\s+(?:приложение\\s+|программу\\s+)?(тикток|тиктока|тик ток|тик тока|tiktok|ютуб|ютуба|youtube|телеграм|телеграма|телеграмм|ватсап|ватсапа|whatsapp|вк|вконтакте|хром|браузер|программу|прогу|приложение|все|это)$")
                || clean.matches("^(закрой|закрыть|выйди из|сверни)\\s+(?:(?:приложение|программу)\\s+)?(?!окно\\b|видео\\b|страниц[а-я]*\\b|вкладк[а-я]*\\b|экран\\b|телефон\\b)[a-zа-я0-9][a-zа-я0-9 ._-]{1,40}$");
    }

    public static boolean isUnlockScreenCommand(String raw) {
        if (raw == null || raw.trim().isEmpty()) return false;
        return isUnlockScreenPhrase(normalizeWakeCommand(raw));
    }

    public static boolean isLockScreenCommand(String raw) {
        if (raw == null || raw.trim().isEmpty()) return false;
        return isLockScreenPhrase(normalizeWakeCommand(raw));
    }

    private static boolean isUnlockScreenPhrase(String clean) {
        if (clean == null || clean.isEmpty()) return false;
        return clean.matches("^(?:пожалуйста\\s+)?(?:разблокир(?:уй|овать|уйте)|сним(?:и|ите|ать)|убер(?:и|ите)|откр(?:ой|ыть)|включ(?:и|ить)|зажг(?:и|ить)|запусти|пробуд(?:и|ить))\\s+(?:мне\\s+)?(?:мой\\s+)?(?:экран(?:\\s+телефона|\\s+блокировки)?|телефон|смартфон|блокировк[а-я]*(?:\\s+экрана)?)(?:\\s+пожалуйста)?$")
                || clean.equals("разблокируй") || clean.equals("разблокировать")
                || clean.equals("экран разблокируй") || clean.equals("экран включи")
                || clean.equals("сними блокировку") || clean.equals("разблокировка экрана");
    }

    private static boolean isLockScreenPhrase(String clean) {
        if (clean == null || clean.isEmpty()) return false;
        if (isUnlockScreenPhrase(clean)) return false;
        return clean.matches("^(?:пожалуйста\\s+)?(?:заблокир(?:уй|овать|уйте)|погас(?:и|ить)|потуш(?:и|ить)|выключ(?:и|ить)|отключ(?:и|ить)|поставь\\s+на\\s+блокировку|увед(?:и|ите)\\s+в\\s+блокировку)\\s+(?:мне\\s+)?(?:мой\\s+)?(?:экран(?:\\s+телефона)?|телефон|смартфон)(?:\\s+пожалуйста)?$")
                || clean.equals("заблокируй") || clean.equals("заблокировать")
                || clean.equals("блокировка экрана") || clean.equals("на блокировку")
                || clean.equals("в блокировку") || clean.equals("экран выключи")
                || clean.equals("экран заблокируй") || clean.equals("выключи экран")
                || clean.equals("погаси экран") || clean.equals("поставь на блокировку");
    }

    private static boolean isBackPhrase(String clean) {
        return clean.equals("выйди") || clean.equals("выйти") || clean.equals("выход")
                || clean.equals("закрой") || clean.equals("закрой окно")
                || clean.equals("закрой видео") || clean.equals("шаг назад")
                || clean.equals("вернись в меню");
    }

    private static boolean isRecentsPhrase(String clean) {
        return clean.equals("недавние") || clean.equals("список приложений")
                || clean.equals("открытые приложения");
    }

    private static boolean isSwipePrevPhrase(String clean) {
        String prevVerb = "(?:верни(?:сь|\\s+назад|\\s+предыдущ[а-я]*)?|назад|на\\s+предыдущ[а-я]*|предыдущ[а-я]*|вверх|выше"
                + "|переключ(?:и|ить|ил)\\s+(?:на\\s+)?предыдущ[а-я]*|переключ(?:и|ить|ил)\\s+(?:видео|ролик[а-я]*|страниц[а-я]*)\\s+назад"
                + "|" + SWIPE_VERB_GROUP + "\\s+(?:вверх|выше|назад|на\\s+предыдущ[а-я]*))";
        return clean.matches("^(?:(?:давай|а ну|ну|пожалуйста)\\s+)?" + prevVerb + "(?:\\s+(?:страниц[а-я]*|видео|ролик[а-я]*|ленту|экран|назад|пожалуйста|спасибо))*$")
                || clean.matches("^" + SWIPE_VERB_GROUP + "\\s+(?:страниц[а-я]*|видео|ролик[а-я]*|ленту|экран)\\s+(?:вверх|выше|назад)(?:\\s+(?:пожалуйста|спасибо))?$");
    }

    private static boolean isSwipeNextPhrase(String clean) {
        String nextVerb = "(?:дальше|на\\s+следующ[а-я]*|следующ[а-я]*|переключ(?:и|ить|ил)\\s+(?:на\\s+)?(?:следующ[а-я]*|видео|ролик[а-я]*|страниц[а-я]*)|"
                + SWIPE_VERB_GROUP + "|еще)";
        return clean.matches("^(?:(?:давай|а ну|ну ка|ну|пожалуйста)\\s+)?" + nextVerb + "(?:\\s+" + SWIPE_TRAIL_WORDS + ")*$");
    }

    private static int parseAutoSwipeIntervalSec(String clean) {
        if (clean == null || clean.isEmpty()) return 0;
        if (!AUTO_SWIPE_CONTEXT_PATTERN.matcher(clean).find()) return 0;
        Matcher m = AUTO_SWIPE_INTERVAL_PATTERN.matcher(clean);
        if (!m.find()) {
            m = AUTO_SWIPE_EVERY_WORD_PATTERN.matcher(clean);
            if (!m.find()) {
                if (AUTO_SWIPE_HALF_MIN_PATTERN.matcher(clean).find()) return 30;
                if (clean.contains("пару секунд")) return 5;
                return 0;
            }
        }
        String numStr = m.group(1);
        String unit = m.group(2) != null ? m.group(2) : "";
        int value = 1;
        if (numStr != null && !numStr.isEmpty()) {
            try {
                value = Integer.parseInt(numStr);
            } catch (Throwable ignored) {
                value = 1;
            }
        }
        int seconds;
        if (unit.startsWith("полмин")) {
            seconds = 30;
        } else if (unit.startsWith("мин")) {
            seconds = value * 60;
        } else {
            seconds = value;
        }
        return Math.max(MIN_AUTO_SWIPE_SEC, Math.min(MAX_AUTO_SWIPE_SEC, seconds));
    }

    private static boolean isStopAutoSwipePhrase(String clean) {
        if (clean == null || clean.isEmpty()) return false;
        if (STOP_AUTO_SWIPE_PATTERN.matcher(clean).find()) return true;
        return clean.matches(".*(?:авто\\s*пролистывани[а-я]*|авто\\s*листани[а-я]*|авто\\s*скролл[а-я]*).*")
                && clean.matches(".*(?:стоп|останови|выключи|отключи|хватит|прекрати|убери).*");
    }

    public static boolean isAutoSwipeCommand(String raw) {
        if (raw == null || raw.trim().isEmpty()) return false;
        String clean = normalizeWakeCommand(raw);
        return isStopAutoSwipePhrase(clean) || parseAutoSwipeIntervalSec(clean) > 0;
    }

    private static String formatIntervalRu(int sec) {
        if (sec == 60) return "каждую минуту";
        if (sec % 60 == 0) return "каждые " + (sec / 60) + " мин";
        return "каждые " + sec + " сек";
    }

    private boolean startAutoSwipe(int sec) {
        String activePkg = getActiveAppPackage();
        if (activePkg == null || activePkg.isEmpty() || getPackageName().equals(activePkg)) {
            return false;
        }
        handler.removeCallbacks(autoSwipeRunnable);
        autoSwipeIntervalSec = Math.max(MIN_AUTO_SWIPE_SEC, Math.min(MAX_AUTO_SWIPE_SEC, sec));
        autoSwipeTargetPkg = activePkg;
        handler.postDelayed(autoSwipeRunnable, autoSwipeIntervalSec * 1000L);
        return true;
    }

    private boolean stopAutoSwipe(boolean showHint) {
        if (autoSwipeIntervalSec <= 0) return false;
        autoSwipeIntervalSec = 0;
        autoSwipeTargetPkg = "";
        handler.removeCallbacks(autoSwipeRunnable);
        if (showHint) {
            showStatusPill("Автопролистывание остановлено", 1800);
        }
        return true;
    }

    private static boolean isDirectWakeAction(String command) {
        if (command == null || command.isEmpty()) return false;
        if (isStopAutoSwipePhrase(command) || parseAutoSwipeIntervalSec(command) > 0) {
            return true;
        }
        // Составное переключение приложений обрабатывает основной маршрутизатор.
        if (command.matches("^(?:закрой|сверни|выйди из|убери)\\s+.+\\s+и\\s+(?:открой|открыть|открыл|запусти|запустить|запустил|включи|включить|включил)\\s+.+$")) {
            return false;
        }
        String leadVerbs = "(?:откр(?:ой|ыть|ыл)|запуст(?:и|ить|ил)|закр(?:ой|ыть)|сверн(?:и|уть)|выйди|нажм(?:и|ать)|кликн(?:и|уть)|тапн(?:и|уть)|выбер(?:и|ить)"
                + "|" + SWIPE_VERB_GROUP
                + "|поставь|напомни|позвони|передай|скажи|напиши|отправь|домой|назад|недавние|останови|выгрузи|прекрати|выключи|включ(?:и|ить|ил)|переключи|заверши|положи)";
        if (command.matches(".*(?:\\s+и\\s+|[,;]\\s*(?:(?:и|а)\\s+)?(?:затем|потом|после\\s+этого|следом)?\\s*|\\s+(?:(?:и|а)\\s+)?(?:затем|потом|после\\s+этого|следом)\\s+)" + leadVerbs + "(?:\\s+.*|$)")) {
            return false;
        }
        return isHomePhrase(command) || isBackPhrase(command) || isRecentsPhrase(command)
                || isLockScreenPhrase(command) || isUnlockScreenPhrase(command)
                || isSwipePrevPhrase(command) || isSwipeNextPhrase(command)
                || COUNT_SWIPE_PATTERN.matcher(command).find()
                || command.startsWith("нажми ") || command.startsWith("кликни ")
                || command.startsWith("тапни ") || command.startsWith("выбери ")
                || command.startsWith("открой ") || command.startsWith("открыть ") || command.startsWith("открыл ")
                || command.startsWith("запусти ") || command.startsWith("запустить ") || command.startsWith("запустил ")
                || command.startsWith("включи ") || command.startsWith("включить ") || command.startsWith("включил ")
                || command.startsWith("зайди в ") || command.startsWith("войди в ");
    }

    private static boolean isExecutableCustomAction(String action) {
        return "tiktok_open".equals(action)
                || "tiktok_close".equals(action)
                || "tiktok_next".equals(action)
                || "tiktok_prev".equals(action)
                || "tiktok_pause".equals(action)
                || "youtube_open".equals(action)
                || "youtube_close".equals(action)
                || "youtube_next".equals(action)
                || "youtube_prev".equals(action)
                || "youtube_pause".equals(action)
                || "sys_home".equals(action)
                || "sys_back".equals(action)
                || "sys_recents".equals(action)
                || "sys_lock".equals(action)
                || "sys_unlock".equals(action)
                || "custom_open_app".equals(action)
                || "custom_click_text".equals(action)
                || "alex_open_chat".equals(action)
                || "alex_read_last_message".equals(action);
    }

    public static boolean canExecuteCommandFromWake(String raw) {
        AlexAccessibilityService service = instance;
        if (service == null || raw == null || raw.trim().isEmpty()) return false;
        String command = normalizeWakeCommand(raw);
        if (isExecutableCustomAction(AlexWakeWordService.matchCustomCommandAction(service, command))) {
            return true;
        }
        return isDirectWakeAction(command);
    }

    public static boolean executeCommandFromWake(String raw) {
        AlexAccessibilityService service = instance;
        if (service == null || raw == null || raw.trim().isEmpty()) return false;
        final String command = normalizeWakeCommand(raw);
        boolean hasCustom = isExecutableCustomAction(
                AlexWakeWordService.matchCustomCommandAction(service, command)
        );
        if (!hasCustom && !isDirectWakeAction(command)) {
            return false;
        }
        service.handler.post(() -> service.handleOverlayVoiceCommand(command, "wake"));
        return true;
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                value,
                getResources().getDisplayMetrics()
        ));
    }

    private int[] getScreenSize() {
        int width = 1080;
        int height = 2340;
        if (windowManager == null) return new int[]{width, height};
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Rect bounds = windowManager.getCurrentWindowMetrics().getBounds();
                width = bounds.width();
                height = bounds.height();
            } else {
                DisplayMetrics metrics = new DisplayMetrics();
                windowManager.getDefaultDisplay().getRealMetrics(metrics);
                width = metrics.widthPixels;
                height = metrics.heightPixels;
            }
        } catch (Throwable ignored) {
        }
        return new int[]{width, height};
    }

    private void syncOverlayVisibility() {
        boolean enabled = isFloatingMicEnabled(this);
        String activePkg = getActiveAppPackage();
        boolean insideAlex = getPackageName().equals(activePkg);
        boolean appAlive = !taskDismissed
                && (MainActivity.isActivityAlive() || AlexWakeWordService.isRunning());
        // Если пользователь выгрузил Алекс из недавних (или выключил кнопку в настройках) — убираем синий кружок сразу.
        // Когда приложение просто свёрнуто (TikTok/YouTube/Chrome), appAlive == true и кнопка остаётся на экране.
        if (!enabled || !appAlive || insideAlex) {
            stopOverlayListening();
            removeOverlayViews();
            return;
        }
        ensureOverlayButton();
    }

    private void ensureOverlayButton() {
        if (windowManager == null || floatingButton != null) return;
        try {
            int size = dp(56);
            int[] screen = getScreenSize();

            ImageView btn = new ImageView(this);
            btn.setImageResource(android.R.drawable.ic_btn_speak_now);
            btn.setColorFilter(Color.WHITE);
            btn.setScaleType(ImageView.ScaleType.CENTER_INSIDE);
            int pad = dp(13);
            btn.setPadding(pad, pad, pad, pad);
            btn.setContentDescription("Голосовая кнопка Алекса");
            btn.setBackground(makeCircleDrawable("#0E7BFF"));
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                btn.setElevation(dp(8));
            }

            WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                    size,
                    size,
                    WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                            | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
                    PixelFormat.TRANSLUCENT
            );
            lp.gravity = Gravity.TOP | Gravity.START;
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            int maxXInit = Math.max(0, screen[0] - size);
            int maxYInit = Math.max(dp(40), screen[1] - size - dp(40));
            float xPct = Math.max(0f, Math.min(100f, prefs.getFloat(KEY_BTN_X_PCT, DEFAULT_BTN_X_PCT)));
            float yPct = Math.max(0f, Math.min(100f, prefs.getFloat(KEY_BTN_Y_PCT, DEFAULT_BTN_Y_PCT)));
            int initX = Math.round(maxXInit * (xPct / 100f));
            int initY = dp(40) + Math.round(Math.max(0, maxYInit - dp(40)) * (yPct / 100f));
            lp.x = Math.max(0, Math.min(maxXInit, initX));
            lp.y = Math.max(dp(40), Math.min(maxYInit, initY));

            btn.setOnTouchListener(new View.OnTouchListener() {
                private int startX;
                private int startY;
                private float touchStartX;
                private float touchStartY;
                private boolean moved;
                private final int slop = dp(10);

                @Override
                public boolean onTouch(View v, MotionEvent event) {
                    if (floatingParams == null || windowManager == null) return false;
                    switch (event.getActionMasked()) {
                        case MotionEvent.ACTION_DOWN:
                            wakeButtonAlpha();
                            startX = floatingParams.x;
                            startY = floatingParams.y;
                            touchStartX = event.getRawX();
                            touchStartY = event.getRawY();
                            moved = false;
                            longPressTriggered = false;
                            handler.removeCallbacks(longPressRunnable);
                            handler.postDelayed(longPressRunnable, LONG_PRESS_MS);
                            return true;
                        case MotionEvent.ACTION_MOVE: {
                            int dx = Math.round(event.getRawX() - touchStartX);
                            int dy = Math.round(event.getRawY() - touchStartY);
                            if (Math.abs(dx) > slop || Math.abs(dy) > slop) {
                                moved = true;
                                handler.removeCallbacks(longPressRunnable);
                            }
                            if (moved) {
                                int[] s = getScreenSize();
                                int maxX = Math.max(0, s[0] - floatingParams.width);
                                int maxY = Math.max(dp(40), s[1] - floatingParams.height - dp(40));
                                floatingParams.x = Math.max(0, Math.min(maxX, startX + dx));
                                floatingParams.y = Math.max(dp(40), Math.min(maxY, startY + dy));
                                try {
                                    windowManager.updateViewLayout(v, floatingParams);
                                } catch (Throwable ignored) {
                                }
                            }
                            return true;
                        }
                        case MotionEvent.ACTION_UP:
                            handler.removeCallbacks(longPressRunnable);
                            if (longPressTriggered) {
                                scheduleIdleFade();
                                return true;
                            }
                            if (moved) {
                                // Свободное расположение без принудительного прилипания к краям.
                                int[] s = getScreenSize();
                                int maxX = Math.max(1, s[0] - floatingParams.width);
                                int maxYRange = Math.max(1, s[1] - floatingParams.height - dp(80));
                                float nextXPct = Math.max(0f, Math.min(100f, (floatingParams.x * 100f) / maxX));
                                float nextYPct = Math.max(0f, Math.min(100f, ((floatingParams.y - dp(40)) * 100f) / maxYRange));
                                getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                                        .edit()
                                        .putInt(KEY_BTN_X, floatingParams.x)
                                        .putInt(KEY_BTN_Y, floatingParams.y)
                                        .putFloat(KEY_BTN_X_PCT, nextXPct)
                                        .putFloat(KEY_BTN_Y_PCT, nextYPct)
                                        .apply();
                                scheduleIdleFade();
                            } else {
                                toggleOverlayListening();
                            }
                            return true;
                        case MotionEvent.ACTION_CANCEL:
                            handler.removeCallbacks(longPressRunnable);
                            scheduleIdleFade();
                            return true;
                        default:
                            return false;
                    }
                }
            });

            windowManager.addView(btn, lp);
            floatingButton = btn;
            floatingParams = lp;
            scheduleIdleFade();
        } catch (Throwable t) {
            Log.w(TAG, "Не удалось показать плавающую кнопку микрофона", t);
            floatingButton = null;
            floatingParams = null;
        }
    }

    private void applyFloatingConfig() {
        if (floatingButton == null || floatingParams == null || windowManager == null) return;
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        int[] screen = getScreenSize();
        int maxX = Math.max(0, screen[0] - floatingParams.width);
        int maxY = Math.max(dp(40), screen[1] - floatingParams.height - dp(40));
        float xPct = Math.max(0f, Math.min(100f, prefs.getFloat(KEY_BTN_X_PCT, DEFAULT_BTN_X_PCT)));
        float yPct = Math.max(0f, Math.min(100f, prefs.getFloat(KEY_BTN_Y_PCT, DEFAULT_BTN_Y_PCT)));
        floatingParams.x = Math.max(0, Math.min(maxX, Math.round(maxX * (xPct / 100f))));
        floatingParams.y = Math.max(dp(40), Math.min(maxY, dp(40) + Math.round(Math.max(0, maxY - dp(40)) * (yPct / 100f))));
        try {
            windowManager.updateViewLayout(floatingButton, floatingParams);
        } catch (Throwable ignored) {
        }
        wakeButtonAlpha();
    }

    private void wakeButtonAlpha() {
        handler.removeCallbacks(idleFadeRunnable);
        if (floatingButton != null) {
            floatingButton.animate().alpha(1f).setDuration(140L).start();
        }
        scheduleIdleFade();
    }

    private void scheduleIdleFade() {
        handler.removeCallbacks(idleFadeRunnable);
        if (floatingButton == null || isListening || overlayHandOffPending) return;
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        int delaySec = Math.max(0, Math.min(120, prefs.getInt(KEY_BTN_IDLE_DELAY, DEFAULT_BTN_IDLE_DELAY)));
        if (delaySec <= 0) {
            applyIdleFadeNow();
            return;
        }
        handler.postDelayed(idleFadeRunnable, delaySec * 1000L);
    }

    private void applyIdleFadeNow() {
        if (floatingButton == null || isListening || overlayHandOffPending) return;
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        int opacity = Math.max(0, Math.min(100, prefs.getInt(KEY_BTN_IDLE_OPACITY, DEFAULT_BTN_IDLE_OPACITY)));
        float targetAlpha = opacity / 100f;
        floatingButton.animate().alpha(targetAlpha).setDuration(260L).start();
    }

    private void removeOverlayViews() {
        hideStatusPill();
        hideIncomingCallBannerInternal();
        if (windowManager != null && floatingButton != null) {
            try {
                windowManager.removeView(floatingButton);
            } catch (Throwable ignored) {
            }
        }
        floatingButton = null;
        floatingParams = null;
    }

    private void showIncomingCallBannerInternal(String peerTitle, String statusText, boolean isVideo, String peerId) {
        if (windowManager == null) return;
        hideIncomingCallBannerInternal();
        try {
            LinearLayout card = new LinearLayout(this);
            card.setOrientation(LinearLayout.HORIZONTAL);
            card.setGravity(Gravity.CENTER_VERTICAL);
            card.setPadding(dp(14), dp(12), dp(12), dp(12));

            GradientDrawable cardBg = new GradientDrawable();
            cardBg.setColor(Color.parseColor("#EE0B1B34"));
            cardBg.setCornerRadius(dp(18));
            cardBg.setStroke(dp(1), Color.parseColor("#44FFFFFF"));
            card.setBackground(cardBg);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                card.setElevation(dp(12));
            }

            LinearLayout textCol = new LinearLayout(this);
            textCol.setOrientation(LinearLayout.VERTICAL);
            LinearLayout.LayoutParams textLp = new LinearLayout.LayoutParams(
                    0,
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    1f
            );
            textLp.setMarginEnd(dp(10));
            textCol.setLayoutParams(textLp);

            TextView titleView = new TextView(this);
            titleView.setText((peerTitle != null && !peerTitle.trim().isEmpty()) ? peerTitle.trim() : "Входящий звонок");
            titleView.setTextColor(Color.WHITE);
            titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            titleView.setSingleLine(true);

            TextView subView = new TextView(this);
            String defaultSub = isVideo ? "Входящий видеозвонок" : "Входящий аудиозвонок";
            subView.setText((statusText != null && !statusText.trim().isEmpty()) ? statusText.trim() : defaultSub);
            subView.setTextColor(Color.parseColor("#CCFFFFFF"));
            subView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            subView.setSingleLine(true);

            textCol.addView(titleView);
            textCol.addView(subView);
            card.addView(textCol);

            TextView declineBtn = makeBannerCircleButton(
                    "✕",
                    "#EF4444",
                    "Отклонить звонок"
            );
            LinearLayout.LayoutParams declineLp = new LinearLayout.LayoutParams(dp(42), dp(42));
            declineLp.setMarginEnd(dp(8));
            declineBtn.setLayoutParams(declineLp);
            declineBtn.setOnClickListener(v -> {
                hideIncomingCallBannerInternal();
                if (!MainActivity.dispatchDeclineCallDirect(peerId)) {
                    openAlexWithCallAction(MainActivity.ACTION_DECLINE_CALL, peerId);
                }
            });

            TextView acceptBtn = makeBannerCircleButton(
                    isVideo ? "▶" : "✆",
                    "#10B981",
                    "Ответить на звонок"
            );
            LinearLayout.LayoutParams acceptLp = new LinearLayout.LayoutParams(dp(42), dp(42));
            acceptBtn.setLayoutParams(acceptLp);
            acceptBtn.setOnClickListener(v -> {
                hideIncomingCallBannerInternal();
                openAlexWithCallAction(MainActivity.ACTION_ACCEPT_CALL, peerId);
            });

            card.addView(declineBtn);
            card.addView(acceptBtn);

            card.setOnClickListener(v -> {
                hideIncomingCallBannerInternal();
                openAlexWithCallAction(null, peerId);
            });

            int[] screen = getScreenSize();
            int width = Math.max(dp(260), screen[0] - dp(20));
            WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                    width,
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                            | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                            | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                    PixelFormat.TRANSLUCENT
            );
            lp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
            lp.y = dp(34);

            windowManager.addView(card, lp);
            callBannerView = card;
            callBannerParams = lp;
        } catch (Throwable t) {
            Log.w(TAG, "Не удалось показать верхний баннер входящего звонка", t);
            callBannerView = null;
            callBannerParams = null;
        }
    }

    private TextView makeBannerCircleButton(String label, String hexColor, String contentDesc) {
        TextView btn = new TextView(this);
        btn.setText(label);
        btn.setTextColor(Color.WHITE);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        btn.setGravity(Gravity.CENTER);
        btn.setContentDescription(contentDesc);
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(Color.parseColor(hexColor));
        btn.setBackground(bg);
        return btn;
    }

    private void hideIncomingCallBannerInternal() {
        if (windowManager != null && callBannerView != null) {
            try {
                windowManager.removeView(callBannerView);
            } catch (Throwable ignored) {
            }
        }
        callBannerView = null;
        callBannerParams = null;
    }

    private void openAlexWithCallAction(String action, String peerId) {
        try {
            Intent launch = new Intent(this, MainActivity.class);
            launch.setFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK
                            | Intent.FLAG_ACTIVITY_SINGLE_TOP
                            | Intent.FLAG_ACTIVITY_CLEAR_TOP
            );
            if (action != null && !action.isEmpty()) {
                launch.setAction(action);
            }
            if (peerId != null && !peerId.trim().isEmpty()) {
                launch.putExtra(MainActivity.EXTRA_OPEN_CHAT_PEER_ID, peerId.trim());
            }
            startActivity(launch);
        } catch (Throwable ignored) {
            openAlexApp();
        }
    }

    private GradientDrawable makeCircleDrawable(String hexColor) {
        GradientDrawable d = new GradientDrawable();
        d.setShape(GradientDrawable.OVAL);
        d.setColor(Color.parseColor(hexColor));
        d.setStroke(dp(2), Color.WHITE);
        return d;
    }

    private void updateFloatingButtonColor() {
        if (floatingButton == null) return;
        boolean active = isListening || overlayHandOffPending;
        floatingButton.setBackground(makeCircleDrawable(active ? "#DC2626" : "#0E7BFF"));
        if (active) {
            handler.removeCallbacks(idleFadeRunnable);
            floatingButton.animate().alpha(1f).setDuration(120L).start();
        } else {
            scheduleIdleFade();
        }
    }

    private void showStatusPill(String text, long durationMs) {
        if (windowManager == null || text == null || text.isEmpty()) return;
        handler.removeCallbacks(hideStatusRunnable);
        try {
            if (statusPill == null) {
                TextView tv = new TextView(this);
                tv.setTextColor(Color.WHITE);
                tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
                tv.setPadding(dp(14), dp(8), dp(14), dp(8));
                GradientDrawable bg = new GradientDrawable();
                bg.setShape(GradientDrawable.RECTANGLE);
                bg.setCornerRadius(dp(18));
                bg.setColor(Color.parseColor("#E60B2242"));
                tv.setBackground(bg);

                WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                        WindowManager.LayoutParams.WRAP_CONTENT,
                        WindowManager.LayoutParams.WRAP_CONTENT,
                        WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                                | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE,
                        PixelFormat.TRANSLUCENT
                );
                lp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
                lp.y = dp(92);

                windowManager.addView(tv, lp);
                statusPill = tv;
                statusParams = lp;
            }
            statusPill.setText(text);
            statusPill.setVisibility(View.VISIBLE);
            if (durationMs > 0) {
                handler.postDelayed(hideStatusRunnable, durationMs);
            }
        } catch (Throwable ignored) {
        }
    }

    private void hideStatusPill() {
        if (windowManager != null && statusPill != null) {
            try {
                windowManager.removeView(statusPill);
            } catch (Throwable ignored) {
            }
        }
        statusPill = null;
        statusParams = null;
    }

    private void toggleOverlayListening() {
        if (isListening || overlayHandOffPending) {
            stopOverlayListening();
            resumeMediaIfPausedByAlex(this, true);
            return;
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            showStatusPill("Сначала разрешите микрофон в Алексе", 2800);
            openAlexApp();
            return;
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            showStatusPill("На телефоне нет распознавания речи", 2800);
            return;
        }
        retriedOverlayAfterBusy = false;
        overlayHandOffPending = true;
        updateFloatingButtonColor();
        showStatusPill("Подключаю микрофон…", 0);
        // Сначала забираем микрофон у фоновой службы отклика, иначе Android сразу вернёт ERROR_RECOGNIZER_BUSY.
        AlexWakeWordService.pauseForExternalListening();
        pauseActiveMediaIfPlaying(this);
        playOverlayChime();
        handler.removeCallbacks(overlayStartRunnable);
        handler.postDelayed(overlayStartRunnable, OVERLAY_HANDOFF_DELAY_MS);
    }

    private void playOverlayChime() {
        new Thread(() -> {
            ToneGenerator tone = null;
            try {
                tone = new ToneGenerator(AudioManager.STREAM_MUSIC, 55);
                tone.startTone(ToneGenerator.TONE_PROP_BEEP, 90);
                Thread.sleep(130);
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

    private void startOverlayListening() {
        stopOverlayListening();
        try {
            speechRecognizer = SpeechRecognizer.createSpeechRecognizer(this);
            speechRecognizer.setRecognitionListener(new RecognitionListener() {
                @Override
                public void onReadyForSpeech(Bundle params) {
                    isListening = true;
                    updateFloatingButtonColor();
                    showStatusPill("Слушаю… скажите команду", 0);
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
                    Log.w(TAG, "Overlay SpeechRecognizer error=" + error);
                    boolean isBusy = (error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY
                            || error == SpeechRecognizer.ERROR_AUDIO);
                    if (isBusy && !retriedOverlayAfterBusy) {
                        retriedOverlayAfterBusy = true;
                        destroyOverlayRecognizerOnly();
                        overlayHandOffPending = true;
                        updateFloatingButtonColor();
                        showStatusPill("Подключаю микрофон…", 0);
                        AlexWakeWordService.pauseForExternalListening();
                        handler.removeCallbacks(overlayStartRunnable);
                        handler.postDelayed(overlayStartRunnable, OVERLAY_RETRY_DELAY_MS);
                        return;
                    }
                    stopOverlayListening();
                    resumeMediaIfPausedByAlex(AlexAccessibilityService.this, true);
                    if (isBusy) {
                        showStatusPill("Микрофон занят, попробуйте ещё раз", 2200);
                    } else if (error != SpeechRecognizer.ERROR_NO_MATCH
                            && error != SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                        showStatusPill("Не удалось услышать, попробуйте ещё раз", 2000);
                    } else {
                        hideStatusPill();
                    }
                }

                @Override
                public void onResults(Bundle results) {
                    ArrayList<String> matches =
                            results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    stopOverlayListening();
                    if (matches != null && !matches.isEmpty()) {
                        handleOverlayVoiceCommand(matches.get(0), "overlay");
                    } else {
                        resumeMediaIfPausedByAlex(AlexAccessibilityService.this, true);
                        hideStatusPill();
                    }
                }

                @Override
                public void onPartialResults(Bundle partialResults) {}

                @Override
                public void onEvent(int eventType, Bundle params) {}
            });

            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ru-RU");
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "ru-RU");
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 6000L);
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 4800L);
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 2500L);

            isListening = true;
            updateFloatingButtonColor();
            showStatusPill("Слушаю…", 0);
            speechRecognizer.startListening(intent);
        } catch (Throwable t) {
            stopOverlayListening();
            resumeMediaIfPausedByAlex(this, true);
            showStatusPill("Не удалось включить микрофон", 2200);
        }
    }

    private void destroyOverlayRecognizerOnly() {
        isListening = false;
        if (speechRecognizer != null) {
            try {
                speechRecognizer.cancel();
            } catch (Throwable ignored) {
            }
            try {
                speechRecognizer.destroy();
            } catch (Throwable ignored) {
            }
            speechRecognizer = null;
        }
    }

    private void stopOverlayListening() {
        handler.removeCallbacks(overlayStartRunnable);
        overlayHandOffPending = false;
        retriedOverlayAfterBusy = false;
        destroyOverlayRecognizerOnly();
        updateFloatingButtonColor();
    }

    private void handleOverlayVoiceCommand(String raw, String origin) {
        if (raw == null) return;
        String clean = raw.toLowerCase(Locale.ROOT)
                .replace('ё', 'е')
                .replaceAll("[!?.…,;:«»\"()]+", " ")
                .replaceAll("\\s+", " ")
                .trim();
        // Убираем необязательное обращение «алекс» в начале.
        if (clean.startsWith("алекс ")) {
            clean = clean.substring("алекс ".length()).trim();
        } else if ("алекс".equals(clean)) {
            showStatusPill("Я слушаю. Скажите «пролистни», «назад» или «домой».", 2400);
            return;
        }
        if (clean.isEmpty()) return;

        String logOrigin = "wake".equals(origin) ? "wake" : "overlay";
        String displayHeard = raw.trim();

        // 0. Пользовательские фразы из раздела «Команды и обучение» имеют высший приоритет.
        JSONObject customEntry = AlexWakeWordService.matchCustomCommandEntry(this, clean);
        String customAction = customEntry != null ? customEntry.optString("action", "").trim() : null;
        if (customAction != null && !customAction.isEmpty()
                && executeCustomAction(customAction, customEntry, displayHeard, logOrigin)) {
            return;
        }

        // 0.5. Автопролистывание по таймеру (включение и остановка)
        if (isStopAutoSwipePhrase(clean)) {
            boolean wasActive = stopAutoSwipe(false);
            resumeMediaIfPausedByAlex(this, true);
            String msg = wasActive ? "Автопролистывание остановлено" : "Автопролистывание не было включено";
            showStatusPill(msg, 1800);
            AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
            return;
        }
        int autoSec = parseAutoSwipeIntervalSec(clean);
        if (autoSec > 0) {
            boolean started = startAutoSwipe(autoSec);
            resumeMediaIfPausedByAlex(this, started);
            String msg = started
                    ? ("Автопролистывание: " + formatIntervalRu(autoSec))
                    : "Сначала откройте TikTok или YouTube";
            showStatusPill(msg, 2400);
            AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
            return;
        }

        // 1. Блокировка, разблокировка и системная навигация
        if (isUnlockScreenPhrase(clean)) {
            resumeMediaIfPausedByAlex(this, true);
            showStatusPill("Экран уже разблокирован", 1600);
            AlexWakeWordService.appendWakeLog(this, displayHeard, "Экран уже разблокирован", logOrigin);
            return;
        }
        if (isLockScreenPhrase(clean)) {
            stopAutoSwipe(false);
            resumeMediaIfPausedByAlex(this, false);
            boolean ok = lockScreen();
            String msg = ok ? "Блокирую экран" : "Блокировка экрана доступна на Android 9+";
            showStatusPill(msg, 1800);
            AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
            return;
        }
        if (isHomePhrase(clean)) {
            stopAutoSwipe(false);
            resumeMediaIfPausedByAlex(this, false);
            performGlobalAction(GLOBAL_ACTION_HOME);
            showStatusPill("На рабочий стол", 1400);
            AlexWakeWordService.appendWakeLog(this, displayHeard, "На рабочий стол", logOrigin);
            return;
        }
        if (isBackPhrase(clean)) {
            stopAutoSwipe(false);
            resumeMediaIfPausedByAlex(this, false);
            performGlobalAction(GLOBAL_ACTION_BACK);
            showStatusPill("Назад", 1400);
            AlexWakeWordService.appendWakeLog(this, displayHeard, "Назад", logOrigin);
            return;
        }
        if (isRecentsPhrase(clean)) {
            stopAutoSwipe(false);
            resumeMediaIfPausedByAlex(this, false);
            performGlobalAction(GLOBAL_ACTION_RECENTS);
            showStatusPill("Недавние приложения", 1400);
            AlexWakeWordService.appendWakeLog(this, displayHeard, "Недавние приложения", logOrigin);
            return;
        }

        // 2. Перелистывание экрана / видео (сначала проверяем «назад/вверх», потом «дальше/вниз»)
        if (isSwipePrevPhrase(clean)) {
            // Для TikTok при свайпе новое видео запускается само — повторный тап не нужен, чтобы не поставить его снова на паузу.
            resumeMediaIfPausedByAlex(this, !isTikTokPausedByAlex());
            boolean ok = dispatchSwipe("down", 1);
            String msg = ok ? "Пролистнул назад" : "Не удалось пролистнуть";
            showStatusPill(ok ? "Назад" : msg, 1300);
            AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
            return;
        }
        if (isSwipeNextPhrase(clean)) {
            resumeMediaIfPausedByAlex(this, !isTikTokPausedByAlex());
            boolean ok = dispatchSwipe("up", 1);
            String msg = ok ? "Пролистнул дальше" : "Не удалось пролистнуть";
            showStatusPill(ok ? "Дальше" : msg, 1300);
            AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
            return;
        }
        Matcher m = COUNT_SWIPE_PATTERN.matcher(clean);
        if (m.find()) {
            resumeMediaIfPausedByAlex(this, !isTikTokPausedByAlex());
            int count = 1;
            try {
                count = Math.max(1, Math.min(MAX_SWIPE_COUNT, Integer.parseInt(m.group(1))));
            } catch (Throwable ignored) {
            }
            String dirWord = m.group(2);
            String direction = ("выше".equals(dirWord) || "вверх".equals(dirWord) || "назад".equals(dirWord))
                    ? "down" : "up";
            boolean ok = dispatchSwipe(direction, count);
            String msg = ok ? ("Листаю (" + count + ")") : "Не удалось пролистнуть";
            showStatusPill(msg, 1500);
            AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
            return;
        }

        // 3. Нажатие видимой кнопки или пункта меню на текущем экране
        if (clean.startsWith("нажми ") || clean.startsWith("кликни ")
                || clean.startsWith("тапни ") || clean.startsWith("выбери ")) {
            String target = clean.replaceFirst("^(нажми|кликни|тапни|выбери)\\s+(?:на\\s+|пункт\\s+|кнопку\\s+)?", "").trim();
            resumeMediaIfPausedByAlex(this, true);
            boolean clicked = performClickByText(target);
            String msg = clicked ? ("Нажал: " + target) : ("Не нашёл кнопку «" + target + "»");
            showStatusPill(msg, 2000);
            AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
            return;
        }

        // 4. «открой X» / «зайди в X» / «запусти X»:
        //    сначала пытаемся нажать видимый пункт на текущем экране (например, «Настройки» в TikTok),
        //    если не нашли — открываем установленное приложение по названию.
        if (clean.startsWith("открой ") || clean.startsWith("открыть ") || clean.startsWith("открыл ")
                || clean.startsWith("запусти ") || clean.startsWith("запустить ") || clean.startsWith("запустил ")
                || clean.startsWith("включи ") || clean.startsWith("включить ") || clean.startsWith("включил ")
                || clean.startsWith("зайди в ") || clean.startsWith("войди в ")) {
            String target = clean
                    .replaceFirst("^(открой|открыть|открыл|запусти|запустить|запустил|включи|включить|включил|зайди в|войди в)\\s+(?:мне\\s+|приложение\\s+|программу\\s+)?", "")
                    .trim();
            resumeMediaIfPausedByAlex(this, false);
            if ("алекс".equals(target) || "помощника".equals(target)) {
                openAlexApp();
                AlexWakeWordService.appendWakeLog(this, displayHeard, "Открываю Алекса", logOrigin);
                return;
            }
            String launchedLabel = launchAppByVoiceQuery(target);
            if (launchedLabel != null) {
                stopAutoSwipe(false);
                String msg = "Открываю " + launchedLabel;
                showStatusPill(msg, 1800);
                AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
                return;
            }
            if (performClickByText(target)) {
                String msg = "Открыл: " + target;
                showStatusPill(msg, 1800);
                AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
                return;
            }
            String msg = "Не нашёл «" + target + "»";
            showStatusPill(msg, 2200);
            AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
            return;
        }

        // 5. Непонятая команда: возобновляем звук и показываем короткую подсказку
        resumeMediaIfPausedByAlex(this, true);
        String msg = "Скажите: «пролистни», «назад», «нажми …» или «домой»";
        showStatusPill(msg, 2600);
        AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
    }

    private boolean executeCustomAction(String action, JSONObject customEntry, String displayHeard, String logOrigin) {
        switch (action) {
            case "tiktok_open": {
                stopAutoSwipe(false);
                resumeMediaIfPausedByAlex(this, false);
                String launched = launchAppByVoiceQuery("tiktok");
                String msg = launched != null ? ("Открываю " + launched) : "Не нашёл TikTok";
                showStatusPill(msg, 1800);
                AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
                return true;
            }
            case "youtube_open": {
                stopAutoSwipe(false);
                resumeMediaIfPausedByAlex(this, false);
                String launched = launchAppByVoiceQuery("youtube");
                String msg = launched != null ? ("Открываю " + launched) : "Не нашёл YouTube";
                showStatusPill(msg, 1800);
                AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
                return true;
            }
            case "tiktok_close":
            case "youtube_close":
            case "sys_home":
                stopAutoSwipe(false);
                resumeMediaIfPausedByAlex(this, false);
                performGlobalAction(GLOBAL_ACTION_HOME);
                showStatusPill("На рабочий стол", 1400);
                AlexWakeWordService.appendWakeLog(this, displayHeard, "На рабочий стол", logOrigin);
                return true;
            case "sys_lock": {
                stopAutoSwipe(false);
                resumeMediaIfPausedByAlex(this, false);
                boolean ok = lockScreen();
                String msg = ok ? "Блокирую экран" : "Блокировка экрана доступна на Android 9+";
                showStatusPill(msg, 1800);
                AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
                return true;
            }
            case "sys_unlock":
                resumeMediaIfPausedByAlex(this, true);
                showStatusPill("Экран уже разблокирован", 1600);
                AlexWakeWordService.appendWakeLog(this, displayHeard, "Экран уже разблокирован", logOrigin);
                return true;
            case "sys_back":
                stopAutoSwipe(false);
                resumeMediaIfPausedByAlex(this, false);
                performGlobalAction(GLOBAL_ACTION_BACK);
                showStatusPill("Назад", 1400);
                AlexWakeWordService.appendWakeLog(this, displayHeard, "Назад", logOrigin);
                return true;
            case "sys_recents":
                stopAutoSwipe(false);
                resumeMediaIfPausedByAlex(this, false);
                performGlobalAction(GLOBAL_ACTION_RECENTS);
                showStatusPill("Недавние приложения", 1400);
                AlexWakeWordService.appendWakeLog(this, displayHeard, "Недавние приложения", logOrigin);
                return true;
            case "tiktok_next":
            case "youtube_next": {
                resumeMediaIfPausedByAlex(this, !isTikTokPausedByAlex());
                boolean ok = dispatchSwipe("up", 1);
                String msg = ok ? "Пролистнул дальше" : "Не удалось пролистнуть";
                showStatusPill(ok ? "Дальше" : msg, 1300);
                AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
                return true;
            }
            case "tiktok_prev":
            case "youtube_prev": {
                resumeMediaIfPausedByAlex(this, !isTikTokPausedByAlex());
                boolean ok = dispatchSwipe("down", 1);
                String msg = ok ? "Пролистнул назад" : "Не удалось пролистнуть";
                showStatusPill(ok ? "Назад" : msg, 1300);
                AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
                return true;
            }
            case "tiktok_pause":
                resumeMediaIfPausedByAlex(this, false);
                if (isTikTokPackage(getActiveAppPackage())) {
                    dispatchCenterTap();
                } else {
                    sendMediaKey(this, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE);
                }
                showStatusPill("Пауза / пуск", 1400);
                AlexWakeWordService.appendWakeLog(this, displayHeard, "Пауза / пуск", logOrigin);
                return true;
            case "youtube_pause":
                resumeMediaIfPausedByAlex(this, false);
                sendMediaKey(this, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE);
                showStatusPill("Пауза / пуск", 1400);
                AlexWakeWordService.appendWakeLog(this, displayHeard, "Пауза / пуск", logOrigin);
                return true;
            case "alex_open_chat":
            case "alex_read_last_message": {
                stopAutoSwipe(false);
                resumeMediaIfPausedByAlex(this, false);
                Intent open = new Intent(this, MainActivity.class);
                open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                open.putExtra(AlexWakeWordService.EXTRA_WAKE_COMMAND, displayHeard);
                startActivity(open);
                String msg = "alex_open_chat".equals(action) ? "Открываю свой чат" : "Читаю сообщение из чата";
                showStatusPill(msg, 1600);
                AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
                return true;
            }
            case "custom_open_app": {
                stopAutoSwipe(false);
                resumeMediaIfPausedByAlex(this, false);
                String pkg = customEntry != null ? customEntry.optString("packageName", "").trim() : "";
                String appName = customEntry != null ? customEntry.optString("appName", "").trim() : "";
                boolean opened = false;
                String label = !appName.isEmpty() ? appName : pkg;
                if (!pkg.isEmpty()) {
                    try {
                        Intent launch = getPackageManager().getLaunchIntentForPackage(pkg);
                        if (launch != null) {
                            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(launch);
                            opened = true;
                        }
                    } catch (Throwable ignored) {
                    }
                }
                if (!opened && !appName.isEmpty()) {
                    String launched = launchAppByVoiceQuery(appName);
                    if (launched != null) {
                        opened = true;
                        label = launched;
                    }
                }
                String msg = opened ? ("Открываю " + label) : ("Не нашёл " + (label.isEmpty() ? "приложение" : label));
                showStatusPill(msg, 1800);
                AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
                return true;
            }
            case "custom_click_text": {
                String target = customEntry != null ? customEntry.optString("clickTarget", "").trim() : "";
                if (target.isEmpty()) return false;
                resumeMediaIfPausedByAlex(this, true);
                boolean clicked = performClickByText(target);
                String msg = clicked ? ("Нажал «" + target + "»") : ("Не нашёл кнопку «" + target + "»");
                showStatusPill(msg, 1800);
                AlexWakeWordService.appendWakeLog(this, displayHeard, msg, logOrigin);
                return true;
            }
            default:
                return false;
        }
    }

    private void openAlexApp() {
        try {
            Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
            if (launch != null) {
                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                startActivity(launch);
            }
        } catch (Throwable ignored) {
        }
    }

    private String launchAppByVoiceQuery(String query) {
        if (query == null || query.isEmpty()) return null;
        try {
            PackageManager pm = getPackageManager();
            Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
            mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);
            List<ResolveInfo> apps = pm.queryIntentActivities(mainIntent, 0);

            String q = query.toLowerCase(Locale.ROOT).replace('ё', 'е').replaceAll("[^a-zа-я0-9]+", "");
            String aliasToken = mapPopularAlias(query);

            String bestPkg = null;
            String bestLabel = null;
            int bestScore = 0;

            for (ResolveInfo info : apps) {
                if (info.activityInfo == null) continue;
                String pkg = info.activityInfo.packageName;
                if (pkg == null) continue;
                CharSequence rawLabel = info.loadLabel(pm);
                String label = rawLabel != null ? rawLabel.toString().trim() : pkg;
                String labelLower = label.toLowerCase(Locale.ROOT);
                String labelCompact = labelLower.replaceAll("[^a-zа-я0-9]+", "");
                String pkgLower = pkg.toLowerCase(Locale.ROOT);
                boolean isLite = labelLower.contains("lite") || pkgLower.contains("lite");

                int score = 0;
                if (labelCompact.equals(q) && !q.isEmpty()) {
                    score = 100;
                } else if (!q.isEmpty() && q.length() >= 3 && labelCompact.contains(q)) {
                    score = 80;
                } else if (aliasToken != null && (labelLower.contains(aliasToken) || pkgLower.contains(aliasToken))) {
                    score = 70;
                }

                if (score > 0) {
                    if (isLite && !query.contains("лайт") && !query.contains("lite")) score -= 12;
                    if (score > bestScore) {
                        bestScore = score;
                        bestPkg = pkg;
                        bestLabel = label;
                    }
                }
            }

            if (bestPkg != null) {
                Intent launch = pm.getLaunchIntentForPackage(bestPkg);
                if (launch != null) {
                    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(launch);
                    return bestLabel;
                }
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    private String mapPopularAlias(String query) {
        String q = query.toLowerCase(Locale.ROOT).replace('ё', 'е');
        if (q.contains("тикток") || q.contains("тик ток") || q.contains("тик-ток") || q.contains("tiktok")) return "musically";
        if (q.contains("ютуб") || q.contains("ютюб") || q.contains("youtube")) return "youtube";
        if (q.contains("телеграм") || q.contains("телега") || q.equals("тг")) return "telegram";
        if (q.contains("ватсап") || q.contains("вотсап") || q.contains("вацап")) return "whatsapp";
        if (q.contains("вайбер")) return "viber";
        if (q.contains("вконтакте") || q.equals("вк")) return "vkontakte";
        if (q.contains("инстаграм") || q.contains("инста")) return "instagram";
        if (q.contains("хром") || q.contains("браузер")) return "chrome";
        if (q.contains("настройки")) return "settings";
        if (q.contains("камер")) return "camera";
        if (q.contains("галере")) return "gallery";
        if (q.contains("калькулятор")) return "calculator";
        if (q.contains("проводник") || q.contains("файловый") || q.contains("файлы")) return "file";
        return null;
    }

    private boolean performClickByText(String rawQuery) {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return false;

        String qNorm = rawQuery.toLowerCase(Locale.ROOT).replace('ё', 'е').trim();
        if (qNorm.isEmpty()) return false;

        List<String> candidates = new ArrayList<>();
        candidates.add(qNorm);
        for (Map.Entry<String, String[]> entry : UI_SYNONYMS.entrySet()) {
            if (qNorm.contains(entry.getKey())) {
                for (String syn : entry.getValue()) {
                    if (!candidates.contains(syn)) candidates.add(syn);
                }
            }
        }

        MatchHolder best = new MatchHolder();
        int[] visited = new int[]{0};
        findBestClickableNode(root, candidates, 0, visited, best);

        if (best.node == null) return false;
        AccessibilityNodeInfo clickable = findClickableAncestor(best.node);
        if (clickable != null) {
            return clickable.performAction(AccessibilityNodeInfo.ACTION_CLICK);
        }
        return best.node.performAction(AccessibilityNodeInfo.ACTION_CLICK);
    }

    private void findBestClickableNode(
            AccessibilityNodeInfo node,
            List<String> candidates,
            int depth,
            int[] visited,
            MatchHolder best
    ) {
        if (node == null || depth > MAX_TREE_DEPTH || visited[0] >= MAX_TREE_NODES) return;
        visited[0]++;

        CharSequence textSeq = node.getText();
        CharSequence descSeq = node.getContentDescription();
        String label = textSeq != null ? textSeq.toString().trim() : "";
        String desc = descSeq != null ? descSeq.toString().trim() : "";

        int score = Math.max(scoreLabel(label, candidates), scoreLabel(desc, candidates));
        if (score > 0 && node.isVisibleToUser()) {
            if (node.isClickable()) score += 5;
            if (score > best.score) {
                best.score = score;
                best.node = node;
            }
        }

        int childCount = node.getChildCount();
        for (int i = 0; i < childCount; i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child != null) {
                findBestClickableNode(child, candidates, depth + 1, visited, best);
            }
        }
    }

    private int scoreLabel(String raw, List<String> candidates) {
        if (raw == null || raw.isEmpty()) return 0;
        String lower = raw.toLowerCase(Locale.ROOT).replace('ё', 'е').trim();
        int best = 0;
        for (String c : candidates) {
            if (lower.equals(c)) {
                best = Math.max(best, 100);
            } else if (lower.startsWith(c)) {
                best = Math.max(best, 85);
            } else if (c.length() >= 3 && lower.contains(c)) {
                best = Math.max(best, 70);
            }
        }
        return best;
    }

    private AccessibilityNodeInfo findClickableAncestor(AccessibilityNodeInfo node) {
        AccessibilityNodeInfo cur = node;
        for (int i = 0; i < 6 && cur != null; i++) {
            if (cur.isClickable()) return cur;
            cur = cur.getParent();
        }
        return null;
    }

    private boolean dispatchSwipe(String direction, int remaining) {
        if (remaining <= 0) return false;
        int[] screen = getScreenSize();
        int width = screen[0];
        int height = screen[1];
        float x = width * 0.5f;
        float startY = "up".equals(direction) ? height * 0.78f : height * 0.25f;
        float endY = "up".equals(direction) ? height * 0.25f : height * 0.78f;
        Path path = new Path();
        path.moveTo(x, startY);
        path.lineTo(x, endY);
        GestureDescription gesture = new GestureDescription.Builder()
                .addStroke(new GestureDescription.StrokeDescription(path, 0, 320))
                .build();
        return dispatchGesture(gesture, new GestureResultCallback() {
            @Override
            public void onCompleted(GestureDescription description) {
                if (remaining > 1) handler.postDelayed(() -> dispatchSwipe(direction, remaining - 1), 320);
            }
        }, handler);
    }

    private boolean dispatchCenterTap() {
        try {
            lastTikTokTapMs = System.currentTimeMillis();
            int[] screen = getScreenSize();
            float x = screen[0] * 0.5f;
            float y = screen[1] * 0.45f;
            Path path = new Path();
            path.moveTo(x, y);
            path.lineTo(x, y);
            GestureDescription gesture = new GestureDescription.Builder()
                    .addStroke(new GestureDescription.StrokeDescription(path, 0, 70))
                    .build();
            return dispatchGesture(gesture, null, handler);
        } catch (Throwable t) {
            Log.w(TAG, "Не удалось выполнить тап по центру для паузы TikTok", t);
            return false;
        }
    }

    private static final class MatchHolder {
        AccessibilityNodeInfo node;
        int score = 0;
    }
}
