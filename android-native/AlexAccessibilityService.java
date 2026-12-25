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
        return service.dispatchSwipe(direction, safeCount);
    }

    private boolean dispatchSwipe(String direction, int remaining) {
        if (remaining <= 0) return false;
        WindowManager manager = (WindowManager) getSystemService(WINDOW_SERVICE);
        if (manager == null) return false;
        int width;
        int height;
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R) {
            Rect bounds = manager.getCurrentWindowMetrics().getBounds();
            width = bounds.width();
            height = bounds.height();
        } else {
            DisplayMetrics metrics = new DisplayMetrics();
            manager.getDefaultDisplay().getRealMetrics(metrics);
            width = metrics.widthPixels;
            height = metrics.heightPixels;
        }
        float x = width * 0.5f;
        float startY = "up".equals(direction) ? height * 0.78f : height * 0.25f;
        float endY = "up".equals(direction) ? height * 0.25f : height * 0.78f;
        Path path = new Path();
        path.moveTo(x, startY);
        path.lineTo(x, endY);
        GestureDescription gesture = new GestureDescription.Builder()
                .addStroke(new GestureDescription.StrokeDescription(path, 0, 350))
                .build();
        return dispatchGesture(gesture, new GestureResultCallback() {
            @Override
            public void onCompleted(GestureDescription description) {
                if (remaining > 1) handler.postDelayed(() -> dispatchSwipe(direction, remaining - 1), 300);
            }
        }, handler);
    }
}
