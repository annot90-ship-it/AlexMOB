package com.alexmob.assistant;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.graphics.Path;
import android.graphics.Rect;
import android.os.Handler;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;

public final class AlexAccessibilityService extends AccessibilityService {
    private static volatile AlexAccessibilityService instance;
    private final Handler handler = new Handler(Looper.getMainLooper());

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) { }

    @Override
    public void onInterrupt() { }

    @Override
    public void onDestroy() {
        if (instance == this) instance = null;
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    public static boolean isConnected() {
        return instance != null;
    }

    public static boolean swipePages(String direction, int count) {
        AlexAccessibilityService service = instance;
        if (service == null || (!"up".equals(direction) && !"down".equals(direction))) return false;
        int safeCount = Math.max(1, Math.min(20, count));
        service.dispatchSwipe(direction, safeCount);
        return true;
    }

    private void dispatchSwipe(String direction, int remaining) {
        if (remaining <= 0) return;
        DisplayMetrics metrics = new DisplayMetrics();
        WindowManager manager = (WindowManager) getSystemService(WINDOW_SERVICE);
        if (manager == null) return;
        manager.getDefaultDisplay().getRealMetrics(metrics);
        float x = metrics.widthPixels * 0.5f;
        float startY = "up".equals(direction) ? metrics.heightPixels * 0.78f : metrics.heightPixels * 0.25f;
        float endY = "up".equals(direction) ? metrics.heightPixels * 0.25f : metrics.heightPixels * 0.78f;
        Path path = new Path();
        path.moveTo(x, startY);
        path.lineTo(x, endY);
        GestureDescription gesture = new GestureDescription.Builder()
                .addStroke(new GestureDescription.StrokeDescription(path, 0, 350))
                .build();
        dispatchGesture(gesture, new GestureResultCallback() {
            @Override
            public void onCompleted(GestureDescription description) {
                if (remaining > 1) handler.postDelayed(() -> dispatchSwipe(direction, remaining - 1), 300);
            }
        }, handler);
    }
}
