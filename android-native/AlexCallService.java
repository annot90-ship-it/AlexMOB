package com.alexmob.assistant;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

/**
 * Keeps the native Wi-Fi call listener alive after MainActivity is dismissed.
 * The Activity/WebView are optional and are attached only while the UI is open.
 */
public final class AlexCallService extends Service {
    private static final String TAG = "AlexCallService";
    private static final String CHANNEL_ID = "alex_background_calls";
    private static final int NOTIFICATION_ID = 4210;
    private static final String PREFS_NAME = "alex_call_service";
    private static final String KEY_SERVER_ENABLED = "server_enabled";
    private static final String KEY_DEVICE_JSON = "device_json";

    private static volatile AlexNativeWifiBridge bridge;
    private static volatile boolean running;

    public static synchronized AlexNativeWifiBridge obtainBridge(Context context) {
        if (bridge == null) {
            bridge = new AlexNativeWifiBridge(context.getApplicationContext());
        }
        return bridge;
    }

    public static synchronized void setBridge(AlexNativeWifiBridge value) {
        bridge = value;
    }

    public static synchronized AlexNativeWifiBridge getBridge() {
        return bridge;
    }

    public static boolean isRunning() {
        return running;
    }

    public static synchronized void clearBridge(AlexNativeWifiBridge expected) {
        if (bridge == expected) bridge = null;
    }

    public static void startServiceCompat(Context context) {
        try {
            Intent intent = new Intent(context, AlexCallService.class);
            ContextCompat.startForegroundService(context, intent);
        } catch (Throwable t) {
            Log.w(TAG, "Не удалось запустить фоновый приём звонков", t);
        }
    }

    public static void stopServiceCompat(Context context) {
        try {
            context.getApplicationContext().stopService(new Intent(context, AlexCallService.class));
        } catch (Throwable ignored) {
        }
    }

    public static void saveServerConfig(Context context, String deviceJson, boolean enabled) {
        try {
            context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_DEVICE_JSON, deviceJson != null ? deviceJson : "{}")
                    .putBoolean(KEY_SERVER_ENABLED, enabled)
                    .apply();
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        createNotificationChannel();
        startForeground(NOTIFICATION_ID, buildNotification());
        restoreListenerIfNeeded();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForeground(NOTIFICATION_ID, buildNotification());
        }
        restoreListenerIfNeeded();
        return START_STICKY;
    }

    private void restoreListenerIfNeeded() {
        try {
            AlexNativeWifiBridge current = bridge;
            boolean enabled = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                    .getBoolean(KEY_SERVER_ENABLED, false);
            if (current == null && enabled) {
                current = obtainBridge(this);
                String deviceJson = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                        .getString(KEY_DEVICE_JSON, "{}");
                current.startServerAndAdvertise(deviceJson);
            }
        } catch (Throwable t) {
            Log.w(TAG, "Не удалось восстановить приём звонков", t);
        }
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pending = PendingIntent.getActivity(this, 4210, open, flags);
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_phone_call)
                .setContentTitle("Алекс готов принимать звонки")
                .setContentText("Приём ALEXCALL и ALEXVIDEO работает в фоне")
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setOngoing(true)
                .setContentIntent(pending)
                .build();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID, "Фоновый приём звонков", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("Постоянный локальный приём входящих аудио- и видеозвонков");
        channel.setSound(null, null);
        channel.enableVibration(false);
        manager.createNotificationChannel(channel);
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        running = false;
        AlexNativeWifiBridge current = bridge;
        if (current != null) {
            if (MainActivity.isActivityAlive()) {
                current.stop();
            } else {
                synchronized (AlexCallService.class) {
                    if (bridge == current) bridge = null;
                }
                current.release();
            }
        }
        super.onDestroy();
    }
}
