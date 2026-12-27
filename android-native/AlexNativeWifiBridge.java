package com.alexmob.assistant;

import android.Manifest;
import android.app.Activity;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaRecorder;
import android.media.RingtoneManager;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.NoiseSuppressor;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkInfo;
import android.net.Uri;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.net.wifi.WpsInfo;
import android.net.wifi.p2p.WifiP2pConfig;
import android.net.wifi.p2p.WifiP2pDevice;
import android.net.wifi.p2p.WifiP2pDeviceList;
import android.net.wifi.p2p.WifiP2pInfo;
import android.net.wifi.p2p.WifiP2pManager;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.StatFs;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.lang.ref.WeakReference;
import java.net.ConnectException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.NoRouteToHostException;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Локальный Wi-Fi мост для Алекса:
 * - Wi-Fi Direct (WifiP2pManager) для прямой связи телефон-телефон в обход роутера и VPN;
 * - поиск устройств в домашней сети через UDP-маяк (порт 8090), скан подсети и NsdManager (_alexmob._tcp.);
 * - постоянный локальный TCP-сервер (порт 8089, резервный 21210) с живым HTTP-ответом (проверка в Chrome как FTP);
 * - прямое подключение по IP:порт (обход ограничений mDNS на точках доступа MIUI);
 * - обмен JSON-пакетами (сообщения, сопряжение, голосовые, обмен библиотекой, сигналинг звонков, таймеры, SOS);
 * - потоковая бинарная передача файлов БЕЗ ограничения размера (фото 10+ МБ, видео, архивы 20+ ГБ)
 *   через фиксированный буфер 64 КБ напрямую между диском и TCP-сокетом, без base64 и без нагрузки на ОЗУ.
 */
public final class AlexNativeWifiBridge {
    private static final String TAG = "AlexNativeWifi";
    private static final String SERVICE_TYPE = "_alexmob._tcp.";
    private static final String SERVICE_PREFIX = "AlexMOB-";
    private static final String FILE_STREAM_MAGIC = "ALEXFILE";
    private static final String CALL_AUDIO_MAGIC = "ALEXCALL";
    private static final String CALL_VIDEO_MAGIC = "ALEXVIDEO";
    private static final int CALL_AUDIO_SAMPLE_RATE = 16000;
    private static final int CALL_AUDIO_FRAME_BYTES = 640;
    private static final int MAX_VIDEO_FRAME_BYTES = 512 * 1024;
    private static final String UDP_BEACON_PREFIX = "ALEXBEACON:";
    private static final String UDP_DISCOVER_MAGIC = "ALEXDISCOVER:";
    private static final int DEFAULT_PORT = 8089;
    private static final int FALLBACK_PORT = 21210;
    private static final int UDP_DISCOVERY_PORT = 8090;
    private static final int CONNECT_TIMEOUT_MS = 4500;
    private static final int SIGNAL_CONNECT_TIMEOUT_MS = 2000;
    private static final int SWEEP_TIMEOUT_MS = 380;
    private static final int READ_TIMEOUT_MS = 18000;
    private static final int SIGNAL_READ_TIMEOUT_MS = 3500;
    private static final int STREAM_IO_TIMEOUT_MS = 60000;
    private static final int STREAM_BUFFER_BYTES = 64 * 1024;
    private static final int FILE_STREAM_BUFFER_BYTES = 256 * 1024;
    private static final int FILE_SOCKET_BUFFER_BYTES = 512 * 1024;
    private static final int MAX_LINE_BYTES = 10 * 1024 * 1024;
    private static final int MAX_META_LINE_BYTES = 256 * 1024;
    private static final long PROGRESS_THROTTLE_MS = 350L;
    private static final int REQ_PICK_WIFI_FILE = 47381;
    private static final int REQ_WIFI_PERMISSIONS = 47382;
    private static final String CHAT_NOTIFICATION_CHANNEL_ID = "alex_chat_messages";
    private static final String CALL_NOTIFICATION_CHANNEL_ID = "alex_ongoing_call_v2";
    private static final String INCOMING_CALL_CHANNEL_ID = "alex_incoming_call_v2";
    private static final int CALL_NOTIFICATION_ID = 50999;
    private static final int INCOMING_CALL_NOTIFICATION_ID = 50998;
    private volatile String pendingCallAction = "";
    private volatile String pendingCallPeerId = "";

    private volatile WeakReference<Activity> activityRef = new WeakReference<>(null);
    private volatile WeakReference<WebView> webViewRef = new WeakReference<>(null);
    private final Context appContext;
    private static final String PENDING_CALL_PREFS = "alex_pending_call";
    private static final String PENDING_CALL_PACKET = "packet";
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService executor = Executors.newCachedThreadPool();
    // Отдельная очередь гарантирует строгий порядок offer -> answer -> call_end.
    private final ExecutorService signalExecutor = Executors.newSingleThreadExecutor();
    // Параллельный пул для ICE-кандидатов, чтобы задержка одного кандидата не стопорила весь звонок.
    private final ExecutorService iceSignalExecutor = Executors.newFixedThreadPool(3);
    private final AtomicBoolean serverRunning = new AtomicBoolean(false);
    private final AtomicBoolean discoveryRunning = new AtomicBoolean(false);
    private final AtomicBoolean activeDiscovery = new AtomicBoolean(false);
    private final AtomicBoolean udpRunning = new AtomicBoolean(false);
    private final AtomicBoolean sweepRunning = new AtomicBoolean(false);
    private final AtomicBoolean p2pReceiverRegistered = new AtomicBoolean(false);
    private final Runnable discoveryResetRunnable = () -> activeDiscovery.set(false);
    private final Set<String> resolvingServices = ConcurrentHashMap.newKeySet();
    private final Set<String> trustedPeerIds = ConcurrentHashMap.newKeySet();
    private final Map<String, String> trustedPeerIps = new ConcurrentHashMap<>();

    private NsdManager nsdManager;
    private NsdManager.RegistrationListener registrationListener;
    private NsdManager.DiscoveryListener discoveryListener;
    private WifiManager.MulticastLock multicastLock;
    private WifiManager.WifiLock wifiLock;
    private WifiP2pManager p2pManager;
    private WifiP2pManager.Channel p2pChannel;
    private BroadcastReceiver p2pReceiver;
    private volatile boolean p2pConnected = false;
    private volatile boolean p2pIsGroupOwner = false;
    private volatile String p2pGroupOwnerIp = "";
    private volatile String p2pOwnDeviceName = "";
    private ServerSocket serverSocket;
    private DatagramSocket udpSocket;
    private volatile int serverPort = 0;
    private volatile String ownDeviceJson = "{}";
    private volatile String registeredServiceName = "";

    private volatile PendingFileSend pendingFileSend;
    private final Map<String, Socket> activeFileSockets = new ConcurrentHashMap<>();
    private final Set<String> cancelledFileTransfers = ConcurrentHashMap.newKeySet();

    // Состояние прямого нативного голосового канала ALEXCALL (резерв поверх TCP 8089, когда WebRTC не соединяется)
    private final AtomicBoolean audioCallRunning = new AtomicBoolean(false);
    private volatile boolean audioCallMicMuted = false;
    private volatile boolean audioCallSpeakerMuted = false;
    private volatile boolean audioCallSpeakerphone = true;
    private volatile String audioCallId = "";
    private volatile String activeTrustedAudioCallId = "";
    private volatile Socket audioCallSocket = null;
    private volatile AudioRecord audioCallRecord = null;
    private volatile AudioTrack audioCallTrack = null;
    private volatile AcousticEchoCanceler audioAec = null;
    private volatile NoiseSuppressor audioNs = null;
    private volatile int savedAudioMode = AudioManager.MODE_NORMAL;
    private volatile boolean savedSpeakerphone = false;
    private volatile boolean audioModeChanged = false;
    private final Object audioRouteLock = new Object();

    // Состояние прямого нативного видеопотока ALEXVIDEO (JPEG-кадры поверх TCP 8089, без WebRTC)
    private final AtomicBoolean videoCallRunning = new AtomicBoolean(false);
    private volatile String videoCallId = "";
    private volatile String activeTrustedVideoCallId = "";
    private volatile Socket videoCallSocket = null;
    private final Object videoFrameLock = new Object();
    private volatile byte[] pendingVideoFrame = null;
    private volatile long lastVideoDispatchMs = 0L;

    // Тихий приёмник кнопок «Отклонить» / «Завершить» из шторки уведомлений (без мигания Activity).
    private final AtomicBoolean callActionReceiverRegistered = new AtomicBoolean(false);
    private BroadcastReceiver callActionReceiver;
    private volatile long ongoingCallChronometerBase = 0L;

    private static final class PendingFileSend {
        final String ip;
        final int port;
        final String senderId;
        final String senderName;

        PendingFileSend(String ip, int port, String senderId, String senderName) {
            this.ip = ip;
            this.port = port;
            this.senderId = senderId;
            this.senderName = senderName;
        }
    }

    public AlexNativeWifiBridge(Activity activity, WebView webView) {
        this(activity.getApplicationContext());
        attachActivity(activity, webView);
    }

    public AlexNativeWifiBridge(Context context) {
        this.appContext = context.getApplicationContext();
        try {
            this.nsdManager = (NsdManager) appContext.getSystemService(Context.NSD_SERVICE);
        } catch (Throwable t) {
            Log.w(TAG, "NsdManager недоступен", t);
            this.nsdManager = null;
        }
        initWifiP2p(appContext);
        registerCallActionReceiver();
        try {
            String trusted = appContext.getSharedPreferences("alex_call_service", Context.MODE_PRIVATE)
                    .getString("trusted_peers", "[]");
            JSONArray savedPeers = new JSONArray(trusted);
            if (savedPeers.length() > 0 && savedPeers.optJSONObject(0) != null) {
                setTrustedPeerMap(trusted);
            } else {
                setTrustedPeerIds(trusted);
            }
        } catch (Throwable ignored) {
        }
    }

    public void attachActivity(Activity activity, WebView webView) {
        if (activity == null) return;
        activityRef = new WeakReference<>(activity);
        webViewRef = new WeakReference<>(webView);
    }

    public void detachActivity(Activity activity) {
        if (activityRef.get() == activity) {
            activityRef = new WeakReference<>(null);
            webViewRef = new WeakReference<>(null);
        }
    }

    private void registerCallActionReceiver() {
        if (callActionReceiverRegistered.get()) return;
        try {
            Context appCtx = appContext;
            callActionReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    if (intent == null || intent.getAction() == null) return;
                    String action = intent.getAction();
                    String peerId = intent.getStringExtra(MainActivity.EXTRA_OPEN_CHAT_PEER_ID);
                    if (MainActivity.ACTION_DECLINE_CALL.equals(action)) {
                        cancelCallNotifications();
                        stopNativeMediaForCallAction();
                        Activity act = activityRef.get();
                        if (act instanceof MainActivity) {
                            ((MainActivity) act).exitPipIfActive(true);
                        }
                        queuePendingCallAction("decline_call", peerId != null ? peerId : "");
                        dispatchCallAction("decline_call", peerId != null ? peerId : "");
                    } else if (MainActivity.ACTION_END_CALL.equals(action)) {
                        cancelCallNotifications();
                        stopNativeMediaForCallAction();
                        Activity act = activityRef.get();
                        if (act instanceof MainActivity) {
                            ((MainActivity) act).exitPipIfActive(true);
                        }
                        queuePendingCallAction("end_call", "");
                        dispatchCallAction("end_call", "");
                    }
                }
            };
            IntentFilter filter = new IntentFilter();
            filter.addAction(MainActivity.ACTION_DECLINE_CALL);
            filter.addAction(MainActivity.ACTION_END_CALL);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                appCtx.registerReceiver(callActionReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                appCtx.registerReceiver(callActionReceiver, filter);
            }
            callActionReceiverRegistered.set(true);
        } catch (Throwable t) {
            Log.w(TAG, "Не удалось зарегистрировать приёмник кнопок уведомления звонка", t);
        }
    }

    private void unregisterCallActionReceiver() {
        if (!callActionReceiverRegistered.compareAndSet(true, false)) return;
        if (callActionReceiver == null) return;
        try {
            appContext.unregisterReceiver(callActionReceiver);
        } catch (Throwable ignored) {
        }
        callActionReceiver = null;
    }

    @JavascriptInterface
    public boolean isAvailable() {
        return true;
    }

    @JavascriptInterface
    public boolean isAppInForeground() {
        return MainActivity.isActivityResumed();
    }

    @JavascriptInterface
    public void setMediaActive(boolean active) {
        AlexNativeSpeechBridge.setExternalMediaActive(active);
    }

    @JavascriptInterface
    public void showIncomingNotification(String title, String body, String peerId) {
        try {
            Context ctx = appContext;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                    && ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                return;
            }
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel existing = nm.getNotificationChannel(CHAT_NOTIFICATION_CHANNEL_ID);
                if (existing == null) {
                    NotificationChannel ch = new NotificationChannel(
                            CHAT_NOTIFICATION_CHANNEL_ID,
                            "Сообщения и звонки в чате",
                            NotificationManager.IMPORTANCE_HIGH
                    );
                    ch.setDescription("Уведомления о входящих сообщениях, голосовых и звонках по Wi-Fi");
                    Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                    ch.setSound(
                            soundUri,
                            new AudioAttributes.Builder()
                                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                    .build()
                    );
                    ch.enableVibration(true);
                    nm.createNotificationChannel(ch);
                }
            }

            Intent openIntent = new Intent(ctx, MainActivity.class);
            openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            if (peerId != null && !peerId.trim().isEmpty()) {
                openIntent.putExtra(MainActivity.EXTRA_OPEN_CHAT_PEER_ID, peerId.trim());
            }
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                flags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent pi = PendingIntent.getActivity(ctx, (peerId != null ? peerId.hashCode() : 101), openIntent, flags);

            String safeTitle = (title != null && !title.trim().isEmpty()) ? title.trim() : "Новое сообщение";
            String safeBody = (body != null && !body.trim().isEmpty()) ? body.trim() : "Откройте чат";
            int icon = ctx.getApplicationInfo().icon != 0
                    ? ctx.getApplicationInfo().icon
                    : android.R.drawable.stat_notify_chat;

            Notification notification = new NotificationCompat.Builder(ctx, CHAT_NOTIFICATION_CHANNEL_ID)
                    .setSmallIcon(icon)
                    .setContentTitle(safeTitle)
                    .setContentText(safeBody)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(safeBody))
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                    .setDefaults(NotificationCompat.DEFAULT_SOUND | NotificationCompat.DEFAULT_VIBRATE)
                    .setAutoCancel(true)
                    .setContentIntent(pi)
                    .build();

            int notifId = 51000 + Math.abs((peerId != null ? peerId.hashCode() : 0) % 5000);
            nm.notify(notifId, notification);
        } catch (Throwable t) {
            Log.w(TAG, "Не удалось показать уведомление чата", t);
        }
    }

    public void dispatchOpenChat(String peerId) {
        if (peerId == null || peerId.trim().isEmpty()) return;
        dispatchEvent("open_chat", peerId.trim(), "");
    }

    public void dispatchPipMode(boolean inPip) {
        dispatchEvent("pip_mode", inPip ? "true" : "false", "");
    }

    public void dispatchEndCallFromNotification() {
        dispatchCallAction("end_call", "");
    }

    public void queuePendingCallAction(String action, String peerId) {
        this.pendingCallAction = action != null ? action : "";
        this.pendingCallPeerId = peerId != null ? peerId : "";
    }

    public void dispatchCallAction(String action, String peerId) {
        if (action == null || action.trim().isEmpty()) return;
        final String cleanAction = action.trim();
        final String cleanPeerId = peerId != null ? peerId.trim() : "";
        mainHandler.post(() -> {
            WebView wv = webViewRef.get();
            if (wv == null) return;
            String js = "(function(){if(typeof window.__alexOnWifiEvent==='function'){window.__alexOnWifiEvent("
                    + JSONObject.quote(cleanAction) + ","
                    + JSONObject.quote(cleanPeerId) + ",'');return 'ok';}return 'missing';})()";
            try {
                wv.evaluateJavascript(js, value -> {
                    if ("\"ok\"".equals(value) && cleanAction.equals(pendingCallAction)) {
                        pendingCallAction = "";
                        pendingCallPeerId = "";
                    }
                });
            } catch (Throwable ignored) {
            }
        });
    }

    @JavascriptInterface
    public String consumePendingCallAction() {
        String action = pendingCallAction;
        String peerId = pendingCallPeerId;
        pendingCallAction = "";
        pendingCallPeerId = "";
        if (action == null || action.isEmpty()) return "";
        try {
            JSONObject obj = new JSONObject();
            obj.put("action", action);
            obj.put("peerId", peerId != null ? peerId : "");
            return obj.toString();
        } catch (Throwable ignored) {
            return "";
        }
    }

    public void cancelCallNotifications() {
        AlexAccessibilityService.hideIncomingCallBanner();
        try {
            NotificationManager nm = (NotificationManager) appContext.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(INCOMING_CALL_NOTIFICATION_ID);
                nm.cancel(CALL_NOTIFICATION_ID);
            }
        } catch (Throwable ignored) {
        }
    }

    public void cancelIncomingCallNotification() {
        AlexAccessibilityService.hideIncomingCallBanner();
        try {
            NotificationManager nm = (NotificationManager) appContext.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(INCOMING_CALL_NOTIFICATION_ID);
            }
        } catch (Throwable ignored) {
        }
    }

    private boolean isDeviceLocked(Context ctx) {
        try {
            KeyguardManager km = (KeyguardManager) ctx.getSystemService(Context.KEYGUARD_SERVICE);
            return km != null && km.isKeyguardLocked();
        } catch (Throwable ignored) {
            return false;
        }
    }

    @JavascriptInterface
    public void updateCallNotification(boolean active, String peerTitle, String statusText, boolean isVideo, String peerId) {
        updateCallNotificationState(active, peerTitle, statusText, isVideo, peerId, active ? "connected" : "none");
    }

    @JavascriptInterface
    public void updateCallNotificationState(
            boolean active,
            String peerTitle,
            String statusText,
            boolean isVideo,
            String peerId,
            String callState
    ) {
        Activity activity = activityRef.get();
        if (activity instanceof MainActivity) {
            ((MainActivity) activity).setCallActive(active, isVideo);
        }
        try {
            Context ctx = appContext;
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (!active) {
                ongoingCallChronometerBase = 0L;
                nm.cancel(INCOMING_CALL_NOTIFICATION_ID);
                nm.cancel(CALL_NOTIFICATION_ID);
                AlexAccessibilityService.hideIncomingCallBanner();
                return;
            }
            boolean isIncoming = "incoming".equals(callState);
            boolean appResumed = MainActivity.isActivityResumed();
            boolean deviceLocked = isDeviceLocked(ctx);
            if (isIncoming) {
                ongoingCallChronometerBase = 0L;
                AlexAccessibilityService.hideIncomingCallBanner();
                if (appResumed) {
                    // Внутри открытого приложения показывается только полноэкранный экран вызова.
                    nm.cancel(INCOMING_CALL_NOTIFICATION_ID);
                    nm.cancel(CALL_NOTIFICATION_ID);
                    return;
                }
            } else {
                nm.cancel(INCOMING_CALL_NOTIFICATION_ID);
                AlexAccessibilityService.hideIncomingCallBanner();
                if (ongoingCallChronometerBase <= 0L) {
                    ongoingCallChronometerBase = System.currentTimeMillis();
                }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                    && ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                return;
            }

            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                flags |= PendingIntent.FLAG_IMMUTABLE;
            }

            Intent openIntent = new Intent(ctx, MainActivity.class);
            openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            if (peerId != null && !peerId.trim().isEmpty()) {
                openIntent.putExtra(MainActivity.EXTRA_OPEN_CHAT_PEER_ID, peerId.trim());
            }
            PendingIntent openPi = PendingIntent.getActivity(ctx, 50991, openIntent, flags);

            String safeTitle = (peerTitle != null && !peerTitle.trim().isEmpty())
                    ? peerTitle.trim()
                    : (isVideo ? "Видеозвонок" : "Аудиозвонок");
            int icon = ctx.getApplicationInfo().icon != 0
                    ? ctx.getApplicationInfo().icon
                    : android.R.drawable.stat_sys_phone_call;

            if (isIncoming) {
                nm.cancel(CALL_NOTIFICATION_ID);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    NotificationChannel existing = nm.getNotificationChannel(INCOMING_CALL_CHANNEL_ID);
                    if (existing == null) {
                        NotificationChannel ch = new NotificationChannel(
                                INCOMING_CALL_CHANNEL_ID,
                                "Входящие звонки",
                                NotificationManager.IMPORTANCE_HIGH
                        );
                        ch.setDescription("Уведомления входящих аудио- и видеозвонков в шторке");
                        Uri ringtoneUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
                        if (ringtoneUri != null) {
                            ch.setSound(
                                    ringtoneUri,
                                    new AudioAttributes.Builder()
                                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                            .build()
                            );
                        }
                        ch.enableVibration(true);
                        ch.setVibrationPattern(new long[]{0L, 600L, 400L, 600L});
                        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                        nm.createNotificationChannel(ch);
                    }
                }

                Intent acceptIntent = new Intent(ctx, MainActivity.class);
                acceptIntent.setAction(MainActivity.ACTION_ACCEPT_CALL);
                acceptIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                if (peerId != null && !peerId.trim().isEmpty()) {
                    acceptIntent.putExtra(MainActivity.EXTRA_OPEN_CHAT_PEER_ID, peerId.trim());
                }
                PendingIntent acceptPi = PendingIntent.getActivity(ctx, 50993, acceptIntent, flags);

                // Activity обрабатывает отказ и при закрытом интерфейсе, когда WebView ещё не подключён.
                Intent declineIntent = new Intent(ctx, MainActivity.class);
                declineIntent.setAction(MainActivity.ACTION_DECLINE_CALL);
                declineIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                if (peerId != null && !peerId.trim().isEmpty()) {
                    declineIntent.putExtra(MainActivity.EXTRA_OPEN_CHAT_PEER_ID, peerId.trim());
                }
                PendingIntent declinePi = PendingIntent.getActivity(ctx, 50994, declineIntent, flags);

                String safeStatus = (statusText != null && !statusText.trim().isEmpty())
                        ? statusText.trim()
                        : (isVideo ? "Входящий видеозвонок" : "Входящий аудиозвонок");

                NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, INCOMING_CALL_CHANNEL_ID)
                        .setSmallIcon(icon)
                        .setContentTitle(safeTitle)
                        .setContentText(safeStatus)
                        .setPriority(NotificationCompat.PRIORITY_MAX)
                        .setCategory(NotificationCompat.CATEGORY_CALL)
                        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                        .setOngoing(true)
                        .setAutoCancel(false)
                        .setOnlyAlertOnce(true)
                        .setContentIntent(openPi)
                        .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Отклонить", declinePi)
                        .addAction(android.R.drawable.sym_call_incoming, "Ответить", acceptPi);

                // Full-screen intent ставим ТОЛЬКО когда экран заблокирован,
                // чтобы при разблокированном телефоне звонок висел в шторке как в Telegram.
                if (deviceLocked) {
                    builder.setFullScreenIntent(openPi, true);
                }

                Notification incomingNotification = builder.build();
                incomingNotification.flags |= Notification.FLAG_INSISTENT;

                nm.notify(INCOMING_CALL_NOTIFICATION_ID, incomingNotification);
                return;
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel existing = nm.getNotificationChannel(CALL_NOTIFICATION_CHANNEL_ID);
                if (existing == null) {
                    NotificationChannel ch = new NotificationChannel(
                            CALL_NOTIFICATION_CHANNEL_ID,
                            "Активный звонок",
                            NotificationManager.IMPORTANCE_DEFAULT
                    );
                    ch.setDescription("Постоянное уведомление с возвратом и завершением звонка");
                    ch.setSound(null, null);
                    ch.enableVibration(false);
                    ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                    nm.createNotificationChannel(ch);
                }
            }

            // Тихий Broadcast для «Завершить» — завершает звонок и закрывает мини-окно без мигания MainActivity.
            Intent endIntent = new Intent(MainActivity.ACTION_END_CALL);
            endIntent.setPackage(ctx.getPackageName());
            PendingIntent endPi = PendingIntent.getBroadcast(ctx, 50992, endIntent, flags);

            String safeStatus = (statusText != null && !statusText.trim().isEmpty())
                    ? statusText.trim()
                    : (isVideo ? "Идёт видеозвонок — нажмите, чтобы вернуться" : "Идёт аудиозвонок — нажмите, чтобы вернуться");

            NotificationCompat.Builder ongoingBuilder = new NotificationCompat.Builder(ctx, CALL_NOTIFICATION_CHANNEL_ID)
                    .setSmallIcon(icon)
                    .setContentTitle(safeTitle)
                    .setContentText(safeStatus)
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setCategory(NotificationCompat.CATEGORY_CALL)
                    .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                    .setOngoing(true)
                    .setAutoCancel(false)
                    .setOnlyAlertOnce(true)
                    .setSound(null)
                    .setContentIntent(openPi)
                    .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Завершить", endPi);
            if ("connected".equals(callState) && ongoingCallChronometerBase > 0L) {
                ongoingBuilder.setWhen(ongoingCallChronometerBase).setUsesChronometer(true);
            }

            nm.notify(CALL_NOTIFICATION_ID, ongoingBuilder.build());
        } catch (Throwable t) {
            Log.w(TAG, "Не удалось обновить уведомление звонка", t);
        }
    }

    @JavascriptInterface
    public void setTrustedPeerIds(String peerIdsJson) {
        try {
            appContext.getSharedPreferences("alex_call_service", Context.MODE_PRIVATE)
                    .edit().putString("trusted_peers", peerIdsJson != null ? peerIdsJson : "[]").apply();
        } catch (Throwable ignored) {
        }
        trustedPeerIds.clear();
        try {
            JSONArray ids = new JSONArray(peerIdsJson);
            for (int i = 0; i < ids.length(); i++) {
                String id = ids.optString(i, "").trim();
                if (!id.isEmpty()) trustedPeerIds.add(id);
            }
        } catch (Throwable t) {
            Log.w(TAG, "Не удалось обновить список подтверждённых Wi-Fi устройств", t);
        }
    }

    @JavascriptInterface
    public void setTrustedPeerMap(String peersJson) {
        try {
            appContext.getSharedPreferences("alex_call_service", Context.MODE_PRIVATE)
                    .edit().putString("trusted_peers", peersJson != null ? peersJson : "[]").apply();
        } catch (Throwable ignored) {
        }
        trustedPeerIds.clear();
        trustedPeerIps.clear();
        try {
            JSONArray arr = new JSONArray(peersJson);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj == null) continue;
                String id = obj.optString("id", "").trim();
                String ip = obj.optString("ip", "").trim();
                if (!id.isEmpty()) {
                    trustedPeerIds.add(id);
                    if (!ip.isEmpty()) {
                        trustedPeerIps.put(id, ip);
                    }
                }
            }
        } catch (Throwable t) {
            Log.w(TAG, "Не удалось обновить карту подтверждённых Wi-Fi устройств", t);
        }
    }

    private boolean isTrustedPeer(String senderId, String remoteIp) {
        String cleanId = senderId != null ? senderId.trim() : "";
        String cleanIp = stripIpv6MappedPrefix(remoteIp != null ? remoteIp.trim() : "");
        if (cleanId.isEmpty() && cleanIp.isEmpty()) return false;
        if (!cleanId.isEmpty() && trustedPeerIds.contains(cleanId)) {
            String expectedIp = trustedPeerIps.get(cleanId);
            return expectedIp == null || expectedIp.trim().isEmpty()
                    || stripIpv6MappedPrefix(expectedIp.trim()).equalsIgnoreCase(cleanIp);
        }
        if (cleanIp.isEmpty()) return false;
        String matchedId = null;
        for (Map.Entry<String, String> entry : trustedPeerIps.entrySet()) {
            String allowedIp = stripIpv6MappedPrefix(entry.getValue() != null ? entry.getValue().trim() : "");
            if (trustedPeerIds.contains(entry.getKey()) && !allowedIp.isEmpty()
                    && allowedIp.equalsIgnoreCase(cleanIp)) {
                if (matchedId != null && !matchedId.equals(entry.getKey())) return false;
                matchedId = entry.getKey();
            }
        }
        return matchedId != null;
    }

    @JavascriptInterface
    public String getLocalIp() {
        try {
            String fallbackSiteLocal = "";
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            if (interfaces == null) return "";
            for (NetworkInterface nif : Collections.list(interfaces)) {
                if (nif == null || nif.isLoopback() || !nif.isUp()) continue;
                String name = nif.getName() != null ? nif.getName().toLowerCase() : "";
                boolean isWifiOrHotspot = name.startsWith("wlan")
                        || name.startsWith("ap")
                        || name.startsWith("swlan")
                        || name.startsWith("p2p")
                        || name.startsWith("eth");
                Enumeration<InetAddress> addrs = nif.getInetAddresses();
                for (InetAddress addr : Collections.list(addrs)) {
                    if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress()) continue;
                    String host = addr.getHostAddress();
                    if (host == null || host.isEmpty()) continue;
                    if (isWifiOrHotspot) {
                        return host;
                    }
                    if (addr.isSiteLocalAddress() && fallbackSiteLocal.isEmpty()) {
                        fallbackSiteLocal = host;
                    }
                }
            }
            return fallbackSiteLocal;
        } catch (Throwable t) {
            Log.w(TAG, "Не удалось определить локальный IP", t);
            return "";
        }
    }

    @JavascriptInterface
    public int getServerPort() {
        return serverPort;
    }

    public boolean isServerRunning() {
        return serverRunning.get() && serverSocket != null && !serverSocket.isClosed();
    }

    @JavascriptInterface
    public String getNetworkDiagnostics() {
        try {
            JSONObject info = new JSONObject();
            String ip = getLocalIp();
            boolean vpn = isVpnActive();
            boolean wifi = isWifiTransportConnected();
            boolean running = serverRunning.get() && serverSocket != null && !serverSocket.isClosed();
            info.put("ip", ip);
            info.put("port", serverPort);
            info.put("vpnActive", vpn);
            info.put("wifiConnected", wifi);
            info.put("serverRunning", running);
            StringBuilder sb = new StringBuilder();
            if (!running) {
                sb.append("Wi-Fi сервер выключен.");
            } else if (ip.isEmpty()) {
                sb.append("Телефон не видит адрес в Wi-Fi сети.");
            } else {
                sb.append("Сервер слушает ").append(ip).append(":").append(serverPort).append(".");
            }
            if (vpn) {
                sb.append(" Обнаружен активный VPN — он может мешать прямой связи дома.");
            }
            info.put("summary", sb.toString());
            return info.toString();
        } catch (Throwable t) {
            return "{}";
        }
    }

    @JavascriptInterface
    public boolean startServerAndAdvertise(String deviceJson) {
        if (deviceJson != null && !deviceJson.trim().isEmpty()) {
            ownDeviceJson = deviceJson.trim();
        }
        AlexCallService.saveServerConfig(appContext, ownDeviceJson, true);
        if (!AlexCallService.isRunning()) AlexCallService.startServiceCompat(appContext);
        if (serverRunning.get() && serverSocket != null && !serverSocket.isClosed()) {
            updateOwnDeviceJsonWithPort();
            registerNsdService();
            startUdpDiscoveryListener();
            return true;
        }
        executor.execute(() -> {
            try {
                acquireWifiLock();
                acquireMulticastLock();
                stopServerSocketOnly();
                ServerSocket ss;
                try {
                    ss = new ServerSocket();
                    ss.setReuseAddress(true);
                    ss.bind(new InetSocketAddress(DEFAULT_PORT), 50);
                } catch (Throwable busyPrimary) {
                    try {
                        ss = new ServerSocket();
                        ss.setReuseAddress(true);
                        ss.bind(new InetSocketAddress(FALLBACK_PORT), 50);
                    } catch (Throwable busyFallback) {
                        ss = new ServerSocket();
                        ss.setReuseAddress(true);
                        ss.bind(new InetSocketAddress(0), 50);
                    }
                }
                serverSocket = ss;
                serverPort = ss.getLocalPort();
                serverRunning.set(true);

                updateOwnDeviceJsonWithPort();
                AlexCallService.saveServerConfig(appContext, ownDeviceJson, true);
                registerNsdService();
                startUdpDiscoveryListener();

                while (serverRunning.get() && serverSocket != null && !serverSocket.isClosed()) {
                    try {
                        final Socket client = serverSocket.accept();
                        executor.execute(() -> handleIncomingSocket(client));
                    } catch (Throwable acceptErr) {
                        if (!serverRunning.get()) break;
                    }
                }
            } catch (Throwable t) {
                serverRunning.set(false);
                serverPort = 0;
                dispatchEvent("error", "Не удалось запустить Wi-Fi сервер: " + describeNetworkError(t, isVpnActive()), "");
            }
        });
        return true;
    }

    @JavascriptInterface
    public boolean discoverPeers() {
        activeDiscovery.set(true);
        mainHandler.removeCallbacks(discoveryResetRunnable);
        mainHandler.postDelayed(discoveryResetRunnable, 15000L);
        executor.execute(() -> {
            acquireWifiLock();
            acquireMulticastLock();
            String vpnHint = isVpnActive() ? " (обнаружен VPN — лучше временно выключить)" : "";
            dispatchEvent("status", "Ищу устройства рядом (Wi-Fi Direct + UDP-маяк + скан подсети + NSD)…" + vpnHint, "");
            // 0) Wi-Fi Direct (находит телефон напрямую по радио без роутера)
            startDirectDiscoveryInternal();
            // 1) UDP broadcast маяк и запрос отклика (работает даже когда mDNS сломан на MIUI)
            startUdpDiscoveryListener();
            sendUdpDiscoverAndBeacon();
            // 2) Параллельный скан локальной подсети /24 по постоянному порту 8089 (находит напрямую по TCP за ~2-3 сек)
            sweepSubnetForPeers();
            // 3) Стандартный NSD (_alexmob._tcp.)
            if (nsdManager == null) {
                return;
            }
            try {
                stopDiscoveryOnly();
                discoveryListener = new NsdManager.DiscoveryListener() {
                    @Override
                    public void onDiscoveryStarted(String regType) {
                        discoveryRunning.set(true);
                    }

                    @Override
                    public void onServiceFound(NsdServiceInfo serviceInfo) {
                        if (serviceInfo == null) return;
                        String name = serviceInfo.getServiceName() != null ? serviceInfo.getServiceName() : "";
                        if (!registeredServiceName.isEmpty() && name.equals(registeredServiceName)) {
                            return;
                        }
                        if (!resolvingServices.add(name)) {
                            return;
                        }
                        try {
                            nsdManager.resolveService(serviceInfo, new NsdManager.ResolveListener() {
                                @Override
                                public void onResolveFailed(NsdServiceInfo info, int errorCode) {
                                    resolvingServices.remove(name);
                                }

                                @Override
                                public void onServiceResolved(NsdServiceInfo info) {
                                    resolvingServices.remove(name);
                                    handleResolvedPeer(info);
                                }
                            });
                        } catch (Throwable t) {
                            resolvingServices.remove(name);
                        }
                    }

                    @Override
                    public void onServiceLost(NsdServiceInfo serviceInfo) {
                    }

                    @Override
                    public void onDiscoveryStopped(String serviceType) {
                        discoveryRunning.set(false);
                    }

                    @Override
                    public void onStartDiscoveryFailed(String serviceType, int errorCode) {
                        discoveryRunning.set(false);
                    }

                    @Override
                    public void onStopDiscoveryFailed(String serviceType, int errorCode) {
                        discoveryRunning.set(false);
                    }
                };
                nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, discoveryListener);
            } catch (Throwable t) {
                discoveryRunning.set(false);
                Log.w(TAG, "Ошибка запуска NSD", t);
            }
        });
        return true;
    }

    @JavascriptInterface
    public boolean probePeer(String ip, int port) {
        final String cleanIp = ip != null ? ip.trim() : "";
        final int targetPort = port > 0 && port <= 65535 ? port : DEFAULT_PORT;
        if (cleanIp.isEmpty()) {
            dispatchEvent("error", "Укажите IP-адрес второго телефона для проверки", "");
            return false;
        }
        executor.execute(() -> {
            Socket socket = null;
            long started = System.currentTimeMillis();
            boolean vpn = isVpnActive();
            try {
                socket = openConnectedSocket(cleanIp, targetPort, CONNECT_TIMEOUT_MS);
                long ms = System.currentTimeMillis() - started;
                dispatchEvent("status", "Связь есть! " + cleanIp + ":" + targetPort + " ответил за " + ms + " мс.", cleanIp);
            } catch (Throwable t) {
                dispatchEvent("error", "Нет связи с " + cleanIp + ":" + targetPort + ". " + describeNetworkError(t, vpn), cleanIp);
            } finally {
                closeQuietly(socket);
            }
        });
        return true;
    }

    @JavascriptInterface
    public boolean connectManual(String ip, int port, String deviceJson) {
        final String cleanIp = ip != null ? ip.trim() : "";
        final int targetPort = port > 0 && port <= 65535 ? port : DEFAULT_PORT;
        if (cleanIp.isEmpty()) {
            dispatchEvent("error", "Укажите IP-адрес второго устройства", "");
            return false;
        }
        if (deviceJson != null && !deviceJson.trim().isEmpty()) {
            ownDeviceJson = deviceJson.trim();
            updateOwnDeviceJsonWithPort();
        }
        executor.execute(() -> {
            Socket socket = null;
            boolean vpn = isVpnActive();
            try {
                JSONObject hello = new JSONObject(ownDeviceJson);
                hello.put("type", "hello");
                String localIp = getLocalIp();
                if (!localIp.isEmpty()) hello.put("ip", localIp);
                if (serverPort > 0) hello.put("port", serverPort);

                socket = openConnectedSocket(cleanIp, targetPort, CONNECT_TIMEOUT_MS);
                socket.setSoTimeout(READ_TIMEOUT_MS);

                BufferedWriter writer = new BufferedWriter(new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8));
                writer.write(hello.toString());
                writer.write('\n');
                writer.flush();

                BufferedReader reader = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
                String reply = reader.readLine();
                if (reply != null && !reply.trim().isEmpty()) {
                    try {
                        JSONObject peer = new JSONObject(reply);
                        if (!peer.has("ip") || peer.optString("ip", "").isEmpty()) {
                            peer.put("ip", cleanIp);
                        }
                        if (peer.optInt("port", 0) <= 0) {
                            peer.put("port", targetPort);
                        }
                        if (!peer.has("connectionKind")) {
                            peer.put("connectionKind", isWifiDirectIp(cleanIp) ? "wifi_direct" : "lan");
                        }
                        if (peer.has("deviceId") || peer.has("assistantName")) {
                            dispatchEvent("peer_found", peer.toString(), cleanIp);
                            dispatchEvent("status", "Канал Wi-Fi открыт: " + cleanIp + ":" + targetPort + ". Нажмите «Запросить» у помощника ниже.", cleanIp);
                            return;
                        }
                    } catch (Throwable ignored) {
                    }
                }
                JSONObject fallback = new JSONObject();
                fallback.put("deviceId", "peer-" + cleanIp + "-" + targetPort);
                fallback.put("assistantName", "Алекс");
                fallback.put("ownerName", cleanIp);
                fallback.put("ip", cleanIp);
                fallback.put("port", targetPort);
                fallback.put("connectionKind", isWifiDirectIp(cleanIp) ? "wifi_direct" : "lan");
                dispatchEvent("peer_found", fallback.toString(), cleanIp);
                dispatchEvent("status", "Канал Wi-Fi открыт: " + cleanIp + ":" + targetPort + ". Нажмите «Запросить» у помощника ниже.", cleanIp);
            } catch (Throwable t) {
                dispatchEvent("error", "Не удалось подключиться к " + cleanIp + ":" + targetPort + ". " + describeNetworkError(t, vpn), cleanIp);
            } finally {
                closeQuietly(socket);
            }
        });
        return true;
    }

    @JavascriptInterface
    public boolean sendPacket(String ip, int port, String packetJson) {
        final String cleanIp = ip != null ? ip.trim() : "";
        if (cleanIp.isEmpty() || port <= 0 || packetJson == null || packetJson.trim().isEmpty()) {
            return false;
        }
        final String line = packetJson.replace("\r", "").replace("\n", "");
        String extractedPacketId = "";
        String extractedType = "";
        String extractedSignalType = "";
        try {
            JSONObject meta = new JSONObject(line);
            extractedPacketId = meta.optString("packetId", "");
            extractedType = meta.optString("type", "");
            if ("call_signal".equals(extractedType)) {
                JSONObject payload = meta.optJSONObject("payload");
                if (payload != null) {
                    extractedSignalType = payload.optString("signalType", "");
                }
            }
        } catch (Throwable ignored) {
        }
        final String trackingId = extractedPacketId;
        final boolean isCallPacket = extractedType.startsWith("call_");
        final boolean isIceCandidate = "call_signal".equals(extractedType) && "ice".equals(extractedSignalType);
        final ExecutorService targetPool = isIceCandidate
                ? iceSignalExecutor
                : isCallPacket
                        ? signalExecutor
                        : executor;
        final int connectTimeout = isCallPacket ? SIGNAL_CONNECT_TIMEOUT_MS : CONNECT_TIMEOUT_MS;
        final int readTimeout = isCallPacket
                ? SIGNAL_READ_TIMEOUT_MS
                : (line.length() > 65536 ? STREAM_IO_TIMEOUT_MS : READ_TIMEOUT_MS);
        targetPool.execute(() -> {
            Socket socket = null;
            boolean vpn = isVpnActive();
            try {
                socket = openConnectedSocket(cleanIp, port, connectTimeout);
                socket.setSoTimeout(readTimeout);
                BufferedWriter writer = new BufferedWriter(new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8));
                writer.write(line);
                writer.write('\n');
                writer.flush();

                BufferedReader reader = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
                String ack = reader.readLine();
                if (ack == null || ack.trim().isEmpty()) {
                    throw new IllegalStateException("Собеседник не подтвердил получение пакета");
                }
                if (!trackingId.isEmpty()) {
                    JSONObject res = new JSONObject();
                    res.put("packetId", trackingId);
                    res.put("ok", true);
                    dispatchEvent("packet_result", res.toString(), cleanIp);
                }
            } catch (Throwable t) {
                String errMsg = describeNetworkError(t, vpn);
                if (!trackingId.isEmpty()) {
                    try {
                        JSONObject res = new JSONObject();
                        res.put("packetId", trackingId);
                        res.put("ok", false);
                        res.put("error", errMsg);
                        dispatchEvent("packet_result", res.toString(), cleanIp);
                    } catch (Throwable ignored) {
                    }
                }
                if (!isIceCandidate) {
                    dispatchEvent("error", "Ошибка отправки по Wi-Fi (" + cleanIp + "): " + errMsg, cleanIp);
                }
            } finally {
                closeQuietly(socket);
            }
        });
        return true;
    }

    /**
     * Открывает системный выбор файла (фото, видео, архив любого размера — без лимита 5 МБ).
     * Выбранный файл отправляется потоково с диска чанками по 64 КБ без загрузки в память WebView.
     */
    @JavascriptInterface
    public boolean pickAndSendFile(String ip, int port, String senderId, String senderName) {
        Activity activity = activityRef.get();
        final String cleanIp = ip != null ? ip.trim() : "";
        if (activity == null || cleanIp.isEmpty() || port <= 0) {
            return false;
        }
        pendingFileSend = new PendingFileSend(
                cleanIp,
                port,
                senderId != null ? senderId : "",
                senderName != null ? senderName : "Алекс"
        );
        activity.runOnUiThread(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                activity.startActivityForResult(intent, REQ_PICK_WIFI_FILE);
            } catch (Throwable t) {
                pendingFileSend = null;
                dispatchEvent("error", "Не удалось открыть выбор файла: " + safeMsg(t), cleanIp);
            }
        });
        return true;
    }

    public void handleFilePickActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != REQ_PICK_WIFI_FILE) return;
        final PendingFileSend target = pendingFileSend;
        pendingFileSend = null;
        if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null || target == null) {
            return;
        }
        final Uri uri = data.getData();
        executor.execute(() -> streamFileUriToPeer(uri, target));
    }

    private void streamFileUriToPeer(Uri uri, PendingFileSend target) {
        Activity activity = activityRef.get();
        if (activity == null) return;
        ContentResolver resolver = activity.getContentResolver();
        String displayName = "file";
        long totalSize = -1L;
        String mimeType = "application/octet-stream";

        try {
            String detectedMime = resolver.getType(uri);
            if (detectedMime != null && !detectedMime.trim().isEmpty()) {
                mimeType = detectedMime.trim();
            }
        } catch (Throwable ignored) {
        }

        try (Cursor cursor = resolver.query(
                uri,
                new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE},
                null,
                null,
                null
        )) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                    String rawName = cursor.getString(nameIdx);
                    if (rawName != null && !rawName.trim().isEmpty()) {
                        displayName = rawName.trim();
                    }
                }
                int sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                    totalSize = cursor.getLong(sizeIdx);
                }
            }
        } catch (Throwable ignored) {
        }

        final String transferId = "file-" + System.currentTimeMillis() + "-" + (int) (Math.random() * 10000);
        final long timestamp = System.currentTimeMillis();
        Socket socket = null;
        long transferred = 0L;

        try {
            JSONObject meta = new JSONObject();
            meta.put("transferId", transferId);
            meta.put("peerIp", target.ip);
            meta.put("fileName", displayName);
            meta.put("mimeType", mimeType);
            meta.put("size", totalSize);
            meta.put("senderId", target.senderId);
            meta.put("senderName", target.senderName);
            meta.put("timestamp", timestamp);
            socket = openConnectedSocket(target.ip, target.port, CONNECT_TIMEOUT_MS);
            socket.setSoTimeout(STREAM_IO_TIMEOUT_MS);
            socket.setSendBufferSize(FILE_SOCKET_BUFFER_BYTES);
            socket.setReceiveBufferSize(FILE_SOCKET_BUFFER_BYTES);
            activeFileSockets.put(transferId, socket);
            if (cancelledFileTransfers.contains(transferId)) {
                throw new IllegalStateException("Передача отменена");
            }
            dispatchEvent("file_send_start", meta.toString(), target.ip);

            OutputStream rawOut = socket.getOutputStream();
            BufferedOutputStream out = new BufferedOutputStream(rawOut, FILE_STREAM_BUFFER_BYTES);
            String header = FILE_STREAM_MAGIC + "\n" + meta.toString() + "\n";
            out.write(header.getBytes(StandardCharsets.UTF_8));
            out.flush();

            try (InputStream in = resolver.openInputStream(uri)) {
                if (in == null) {
                    throw new IllegalStateException("Не удалось открыть выбранный файл");
                }
                byte[] buffer = new byte[FILE_STREAM_BUFFER_BYTES];
                long lastEmit = 0L;
                int read;
                while (!cancelledFileTransfers.contains(transferId) && (read = in.read(buffer)) != -1) {
                    if (cancelledFileTransfers.contains(transferId)) break;
                    out.write(buffer, 0, read);
                    transferred += read;
                    long now = System.currentTimeMillis();
                    if (now - lastEmit >= PROGRESS_THROTTLE_MS) {
                        lastEmit = now;
                        emitFileProgress(transferId, "send", transferred, totalSize, "active", null, target.ip);
                    }
                }
                out.flush();
            }
            if (cancelledFileTransfers.contains(transferId)) {
                throw new IllegalStateException("Передача отменена");
            }

            try {
                socket.shutdownOutput();
            } catch (Throwable ignored) {
            }

            // Ждём подтверждение от получателя: отказ/ошибка НЕ должны проглатываться!
            String ack = null;
            try {
                BufferedInputStream ackIn = new BufferedInputStream(socket.getInputStream(), 4096);
                ack = readRawLineUtf8(ackIn, 4096);
            } catch (Throwable readErr) {
                throw new IllegalStateException("Нет подтверждения приёма файла от получателя");
            }
            if (ack == null || ack.trim().isEmpty()) {
                throw new IllegalStateException("Получатель закрыл соединение до подтверждения файла");
            }
            try {
                JSONObject ackObj = new JSONObject(ack.trim());
                if (!ackObj.optBoolean("ok", true) || ackObj.has("error")) {
                    String reason = ackObj.optString("error", "Получатель отклонил файл");
                    throw new IllegalStateException(reason);
                }
            } catch (IllegalStateException rejectErr) {
                throw rejectErr;
            } catch (Throwable ignored) {
                if (ack.contains("\"error\"") || ack.contains("\"ok\":false")) {
                    throw new IllegalStateException("Получатель отклонил файл");
                }
            }

            emitFileProgress(transferId, "send", transferred, totalSize >= 0 ? totalSize : transferred, "done", null, target.ip);
            meta.put("size", totalSize >= 0 ? totalSize : transferred);
            dispatchEvent("file_sent", meta.toString(), target.ip);
        } catch (Throwable t) {
            if (cancelledFileTransfers.remove(transferId)) {
                emitFileProgress(transferId, "send", transferred, totalSize, "cancelled", "Передача отменена", target.ip);
            } else {
                String err = "Ошибка отправки файла: " + safeMsg(t);
                emitFileProgress(transferId, "send", transferred, totalSize, "error", err, target.ip);
                dispatchEvent("error", err, target.ip);
            }
        } finally {
            if (socket != null) activeFileSockets.remove(transferId, socket);
            cancelledFileTransfers.remove(transferId);
            closeQuietly(socket);
        }
    }

    @JavascriptInterface
    public void cancelFileTransfer(String transferId) {
        String id = transferId != null ? transferId.trim() : "";
        if (!id.isEmpty()) cancelFileTransferInternal(id);
    }

    private void cancelFileTransferInternal(String transferId) {
        if (transferId == null || transferId.trim().isEmpty()) return;
        activeFileSockets.computeIfPresent(transferId, (id, active) -> {
            cancelledFileTransfers.add(id);
            closeQuietly(active);
            return active;
        });
    }

    /**
     * Открывает принятый файл системным приложением через FileProvider (без загрузки в WebView).
     */
    @JavascriptInterface
    public boolean openReceivedFile(String localPath, String mimeType) {
        Activity activity = activityRef.get();
        if (activity == null || localPath == null || localPath.trim().isEmpty()) return false;
        try {
            File target = new File(localPath).getCanonicalFile();
            if (!target.exists() || !target.isFile()) {
                dispatchEvent("error", "Файл не найден на телефоне", "");
                return false;
            }
            if (!isAllowedReceivedFile(activity, target)) {
                dispatchEvent("error", "Доступ к этому пути запрещён", "");
                return false;
            }
            String authority = activity.getPackageName() + ".fileprovider";
            Uri uri = FileProvider.getUriForFile(activity, authority, target);
            String safeMime = (mimeType != null && !mimeType.trim().isEmpty()) ? mimeType.trim() : "*/*";

            Intent viewIntent = new Intent(Intent.ACTION_VIEW);
            viewIntent.setDataAndType(uri, safeMime);
            viewIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);

            activity.runOnUiThread(() -> {
                try {
                    activity.startActivity(Intent.createChooser(viewIntent, "Открыть файл"));
                } catch (Throwable fallbackErr) {
                    try {
                        Intent shareIntent = new Intent(Intent.ACTION_SEND);
                        shareIntent.setType(safeMime);
                        shareIntent.putExtra(Intent.EXTRA_STREAM, uri);
                        shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        activity.startActivity(Intent.createChooser(shareIntent, "Открыть или сохранить файл"));
                    } catch (Throwable ignored) {
                        dispatchEvent("error", "Нет приложения для открытия этого файла", "");
                    }
                }
            });
            return true;
        } catch (Throwable t) {
            dispatchEvent("error", "Не удалось открыть файл: " + safeMsg(t), "");
            return false;
        }
    }

    private boolean isAllowedReceivedFile(Context context, File canonicalTarget) {
        try {
            String targetPath = canonicalTarget.getPath();
            File extDir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (extDir != null) {
                File allowedExt = new File(extDir, "AlexMOB").getCanonicalFile();
                if (targetPath.startsWith(allowedExt.getPath() + File.separator)) return true;
            }
            File allowedInt = new File(context.getFilesDir(), "received-files").getCanonicalFile();
            return targetPath.startsWith(allowedInt.getPath() + File.separator);
        } catch (Throwable ignored) {
            return false;
        }
    }

    private File resolveReceiveDirectory() {
        try {
            File extDir = appContext.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (extDir != null) {
                File out = new File(extDir, "AlexMOB");
                if (out.exists() || out.mkdirs()) {
                    return out;
                }
            }
        } catch (Throwable ignored) {
        }
        try {
            File internal = new File(appContext.getFilesDir(), "received-files");
            if (internal.exists() || internal.mkdirs()) {
                return internal;
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    @JavascriptInterface
    public void stop() {
        AlexCallService.saveServerConfig(appContext, ownDeviceJson, false);
        AlexCallService.stopServiceCompat(appContext);
        activeDiscovery.set(false);
        mainHandler.removeCallbacks(discoveryResetRunnable);
        serverRunning.set(false);
        stopUdpListener();
        stopDiscoveryOnly();
        unregisterNsdService();
        stopServerSocketOnly();
        releaseMulticastLock();
        releaseWifiLock();
    }

    public void release() {
        stopNativeAudioCallInternal(false, true);
        stopNativeVideoCallInternal(false);
        unregisterCallActionReceiver();
        stop();
        unregisterP2pReceiver();
        try {
            executor.shutdownNow();
            signalExecutor.shutdownNow();
            iceSignalExecutor.shutdownNow();
        } catch (Throwable ignored) {
        }
    }

    private void handleIncomingSocket(Socket socket) {
        String remoteIp = "";
        try {
            socket.setSoTimeout(READ_TIMEOUT_MS);
            InetAddress remote = socket.getInetAddress();
            if (remote != null) {
                remoteIp = remote.getHostAddress() != null ? remote.getHostAddress() : "";
                remoteIp = stripIpv6MappedPrefix(remoteIp);
            }
            // Важно: используем один BufferedInputStream и для первой строки, и для потока ALEXFILE,
            // чтобы не терять байты и не читать пакеты по одному байту за системный вызов.
            InputStream rawIn = new BufferedInputStream(socket.getInputStream(), STREAM_BUFFER_BYTES);
            String firstLine = readRawLineUtf8(rawIn, MAX_LINE_BYTES);
            if (firstLine == null || firstLine.trim().isEmpty()) {
                return;
            }
            String trimmed = firstLine.trim();

            if (FILE_STREAM_MAGIC.equals(trimmed)) {
                socket.setSoTimeout(STREAM_IO_TIMEOUT_MS);
                socket.setReceiveBufferSize(FILE_SOCKET_BUFFER_BYTES);
                socket.setSendBufferSize(FILE_SOCKET_BUFFER_BYTES);
                handleIncomingFileStream(socket, rawIn, remoteIp);
                return;
            }

            if (CALL_AUDIO_MAGIC.equals(trimmed)) {
                handleIncomingAudioCall(socket, rawIn, remoteIp);
                return;
            }

            if (CALL_VIDEO_MAGIC.equals(trimmed)) {
                handleIncomingVideoCall(socket, rawIn, remoteIp);
                return;
            }

            // Живой HTTP-ответ (как проверка FTP): открыв http://IP:8089 в Chrome,
            // можно за 1 секунду проверить, пропускает ли роутер сигнал между устройствами.
            if (trimmed.startsWith("GET ") || trimmed.startsWith("HEAD ")) {
                respondHttpStatus(socket, rawIn, trimmed.startsWith("HEAD "));
                return;
            }

            String response = "{\"ok\":true}\n";
            try {
                JSONObject obj = new JSONObject(trimmed);
                String type = obj.optString("type", "");
                if ("file_transfer_cancel".equals(type)) {
                    JSONObject payload = obj.optJSONObject("payload");
                    String transferId = payload != null ? payload.optString("transferId", "").trim() : "";
                    String senderId = obj.optString("senderId", "").trim();
                    if (transferId.isEmpty() || !isTrustedPeer(senderId, remoteIp)) {
                        response = "{\"ok\":false,\"error\":\"Устройство не подтверждено\"}\n";
                    } else {
                        cancelFileTransferInternal(transferId);
                    }
                } else if ("hello".equals(type)) {
                    if (!obj.has("ip") || obj.optString("ip", "").isEmpty()) {
                        obj.put("ip", remoteIp);
                    }
                    if (!obj.has("connectionKind")) {
                        obj.put("connectionKind", isWifiDirectIp(remoteIp) ? "wifi_direct" : "lan");
                    }
                    dispatchEvent("peer_found", obj.toString(), remoteIp);
                    JSONObject reply = new JSONObject(ownDeviceJson);
                    String myIp = getLocalIp();
                    if (!myIp.isEmpty()) reply.put("ip", myIp);
                    if (serverPort > 0) reply.put("port", serverPort);
                    reply.put("connectionKind", isWifiDirectIp(remoteIp) ? "wifi_direct" : "lan");
                    reply.put("ok", true);
                    response = reply.toString() + "\n";
                } else {
                    if ("call_invite".equals(type)) {
                        handleBackgroundCallInvite(obj, trimmed, remoteIp);
                    }
                    dispatchEvent("packet", trimmed, remoteIp);
                }
            } catch (Throwable parseErr) {
                dispatchEvent("packet", trimmed, remoteIp);
            }

            OutputStream out = socket.getOutputStream();
            out.write(response.getBytes(StandardCharsets.UTF_8));
            out.flush();
        } catch (Throwable t) {
            Log.w(TAG, "Ошибка чтения входящего соединения от " + remoteIp, t);
        } finally {
            closeQuietly(socket);
        }
    }

    private void handleIncomingFileStream(Socket socket, InputStream rawIn, String remoteIp) {
        File partFile = null;
        File finalFile = null;
        String transferId = "in-" + System.currentTimeMillis();
        long expectedSize = -1L;
        long received = 0L;

        try {
            String metaLine = readRawLineUtf8(rawIn, MAX_META_LINE_BYTES);
            if (metaLine == null || metaLine.trim().isEmpty()) {
                throw new IllegalStateException("Пустой заголовок файла");
            }
            JSONObject meta = new JSONObject(metaLine.trim());
            transferId = meta.optString("transferId", transferId);
            String rawName = meta.optString("fileName", "file");
            String safeName = sanitizeFileName(rawName);
            String mimeType = meta.optString("mimeType", "application/octet-stream");
            expectedSize = meta.optLong("size", -1L);
            String senderId = meta.optString("senderId", "peer-" + remoteIp);
            if (!isTrustedPeer(senderId, remoteIp)) {
                throw new IllegalStateException("Файл отклонён: устройство не подтверждено владельцем.");
            }
            String senderName = meta.optString("senderName", "Устройство");
            long timestamp = meta.optLong("timestamp", System.currentTimeMillis());

            File dir = resolveReceiveDirectory();
            if (dir == null) {
                throw new IllegalStateException("Не удалось подготовить папку для сохранения файла");
            }

            if (expectedSize > 0) {
                try {
                    StatFs stat = new StatFs(dir.getAbsolutePath());
                    long available = stat.getAvailableBytes();
                    if (available > 0 && expectedSize > available) {
                        throw new IllegalStateException("Недостаточно свободного места на телефоне");
                    }
                } catch (IllegalStateException full) {
                    throw full;
                } catch (Throwable ignored) {
                }
            }

            finalFile = allocateUniqueFile(dir, safeName);
            partFile = new File(finalFile.getParentFile(), finalFile.getName() + ".part");
            activeFileSockets.put(transferId, socket);
            if (cancelledFileTransfers.contains(transferId)) {
                throw new IllegalStateException("Передача отменена");
            }

            JSONObject startPayload = new JSONObject();
            startPayload.put("transferId", transferId);
            startPayload.put("peerIp", remoteIp);
            startPayload.put("fileName", finalFile.getName());
            startPayload.put("mimeType", mimeType);
            startPayload.put("size", expectedSize);
            startPayload.put("senderId", senderId);
            startPayload.put("senderName", senderName);
            startPayload.put("timestamp", timestamp);
            dispatchEvent("file_received", startPayload.toString(), remoteIp);

            byte[] buffer = new byte[FILE_STREAM_BUFFER_BYTES];
            long lastEmit = 0L;
            try (FileOutputStream fos = new FileOutputStream(partFile)) {
                while (!cancelledFileTransfers.contains(transferId) && (expectedSize < 0 || received < expectedSize)) {
                    int maxRead = buffer.length;
                    if (expectedSize >= 0) {
                        long remain = expectedSize - received;
                        if (remain < maxRead) maxRead = (int) remain;
                    }
                    int read = rawIn.read(buffer, 0, maxRead);
                    if (read == -1) break;
                    fos.write(buffer, 0, read);
                    received += read;
                    long now = System.currentTimeMillis();
                    if (now - lastEmit >= PROGRESS_THROTTLE_MS) {
                        lastEmit = now;
                        emitFileProgress(transferId, "receive", received, expectedSize, "active", null, remoteIp);
                    }
                }
                fos.flush();
            }

            if (cancelledFileTransfers.contains(transferId)) {
                throw new IllegalStateException("Передача отменена");
            }
            if (expectedSize >= 0 && received < expectedSize) {
                throw new IllegalStateException("Передача прервалась (" + received + " из " + expectedSize + " байт)");
            }

            if (!partFile.renameTo(finalFile)) {
                throw new IllegalStateException("Не удалось завершить сохранение файла");
            }
            partFile = null;

            JSONObject donePayload = new JSONObject();
            donePayload.put("transferId", transferId);
            donePayload.put("peerIp", remoteIp);
            donePayload.put("fileName", finalFile.getName());
            donePayload.put("mimeType", mimeType);
            donePayload.put("size", received);
            donePayload.put("senderId", senderId);
            donePayload.put("senderName", senderName);
            donePayload.put("timestamp", timestamp);
            donePayload.put("localPath", finalFile.getAbsolutePath());
            dispatchEvent("file_received", donePayload.toString(), remoteIp);
            emitFileProgress(transferId, "receive", received, received, "done", null, remoteIp);

            OutputStream out = socket.getOutputStream();
            out.write("{\"ok\":true}\n".getBytes(StandardCharsets.UTF_8));
            out.flush();
        } catch (Throwable t) {
            if (partFile != null && partFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                partFile.delete();
            }
            boolean cancelled = cancelledFileTransfers.remove(transferId);
            if (cancelled) {
                if (finalFile != null && finalFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    finalFile.delete();
                }
                emitFileProgress(transferId, "receive", received, expectedSize, "cancelled", "Передача отменена", remoteIp);
            } else {
                String err = "Ошибка приёма файла: " + safeMsg(t);
                emitFileProgress(transferId, "receive", received, expectedSize, "error", err, remoteIp);
                dispatchEvent("error", err, remoteIp);
                try {
                    OutputStream out = socket.getOutputStream();
                    JSONObject errObj = new JSONObject();
                    errObj.put("ok", false);
                    errObj.put("error", err);
                    out.write((errObj.toString() + "\n").getBytes(StandardCharsets.UTF_8));
                    out.flush();
                } catch (Throwable ignored) {
                }
            }
        } finally {
            activeFileSockets.remove(transferId, socket);
            cancelledFileTransfers.remove(transferId);
        }
    }

    private void emitFileProgress(
            String transferId,
            String direction,
            long transferred,
            long total,
            String state,
            String error,
            String peerIp
    ) {
        try {
            int percent = 0;
            if ("done".equals(state)) {
                percent = 100;
            } else if (total > 0) {
                percent = (int) Math.max(0, Math.min(100, (transferred * 100L) / total));
            }
            JSONObject obj = new JSONObject();
            obj.put("transferId", transferId);
            obj.put("direction", direction);
            obj.put("transferred", transferred);
            obj.put("total", total);
            obj.put("percent", percent);
            obj.put("state", state);
            if (error != null && !error.isEmpty()) {
                obj.put("error", error);
            }
            dispatchEvent("file_progress", obj.toString(), peerIp != null ? peerIp : "");
        } catch (Throwable ignored) {
        }
    }

    private static String sanitizeFileName(String raw) {
        String name = raw != null ? raw.trim() : "file";
        // Убираем разделители путей и опасные символы.
        name = name.replace('\\', '_').replace('/', '_').replaceAll("[\\r\\n\\t:*?\"<>|]", "_");
        while (name.startsWith(".")) {
            name = name.substring(1);
        }
        if (name.isEmpty()) name = "file";
        if (name.length() > 140) {
            int dot = name.lastIndexOf('.');
            if (dot > 0 && name.length() - dot <= 12) {
                String ext = name.substring(dot);
                name = name.substring(0, 140 - ext.length()) + ext;
            } else {
                name = name.substring(0, 140);
            }
        }
        return name;
    }

    private static File allocateUniqueFile(File dir, String fileName) {
        File candidate = new File(dir, fileName);
        if (!candidate.exists()) return candidate;
        int dot = fileName.lastIndexOf('.');
        String base = dot > 0 ? fileName.substring(0, dot) : fileName;
        String ext = dot > 0 ? fileName.substring(dot) : "";
        for (int i = 1; i <= 999; i++) {
            File next = new File(dir, base + " (" + i + ")" + ext);
            if (!next.exists()) return next;
        }
        return new File(dir, System.currentTimeMillis() + "_" + fileName);
    }

    private static String readRawLineUtf8(InputStream in, int maxBytes) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream(256);
        int b;
        while ((b = in.read()) != -1) {
            if (b == '\n') break;
            if (b == '\r') continue;
            baos.write(b);
            if (baos.size() > maxBytes) {
                throw new IllegalStateException("Строка протокола превышает допустимый размер");
            }
        }
        if (b == -1 && baos.size() == 0) return null;
        return new String(baos.toByteArray(), StandardCharsets.UTF_8);
    }

    private void handleResolvedPeer(NsdServiceInfo info) {
        if (info == null) return;
        InetAddress host = info.getHost();
        if (host == null) return;
        final String ip = host.getHostAddress();
        final int port = info.getPort();
        if (ip == null || ip.isEmpty() || port <= 0) return;

        String myIp = getLocalIp();
        if (!myIp.isEmpty() && myIp.equals(ip) && port == serverPort) {
            return;
        }
        connectManual(ip, port, ownDeviceJson);
    }

    private void registerNsdService() {
        if (nsdManager == null || serverPort <= 0) return;
        unregisterNsdService();
        acquireMulticastLock();
        try {
            String shortId = String.valueOf(Math.abs(ownDeviceJson.hashCode()) % 10000);
            try {
                JSONObject obj = new JSONObject(ownDeviceJson);
                String devId = obj.optString("deviceId", "");
                if (devId.length() >= 4) {
                    shortId = devId.substring(Math.max(0, devId.length() - 6)).replaceAll("[^a-zA-Z0-9]", "");
                }
            } catch (Throwable ignored) {
            }
            if (shortId.isEmpty()) shortId = "dev";
            String serviceName = SERVICE_PREFIX + shortId;

            NsdServiceInfo serviceInfo = new NsdServiceInfo();
            serviceInfo.setServiceName(serviceName);
            serviceInfo.setServiceType(SERVICE_TYPE);
            serviceInfo.setPort(serverPort);

            registrationListener = new NsdManager.RegistrationListener() {
                @Override
                public void onServiceRegistered(NsdServiceInfo info) {
                    registeredServiceName = info != null && info.getServiceName() != null
                            ? info.getServiceName()
                            : serviceName;
                }

                @Override
                public void onRegistrationFailed(NsdServiceInfo info, int errorCode) {
                    Log.w(TAG, "NSD registration failed: " + errorCode);
                }

                @Override
                public void onServiceUnregistered(NsdServiceInfo info) {
                    registeredServiceName = "";
                }

                @Override
                public void onUnregistrationFailed(NsdServiceInfo info, int errorCode) {
                }
            };
            nsdManager.registerService(serviceInfo, NsdManager.PROTOCOL_DNS_SD, registrationListener);
        } catch (Throwable t) {
            Log.w(TAG, "Ошибка регистрации NSD сервиса", t);
        }
    }

    private void unregisterNsdService() {
        if (nsdManager != null && registrationListener != null) {
            try {
                nsdManager.unregisterService(registrationListener);
            } catch (Throwable ignored) {
            }
        }
        registrationListener = null;
        registeredServiceName = "";
    }

    private void stopDiscoveryOnly() {
        if (nsdManager != null && discoveryListener != null && discoveryRunning.get()) {
            try {
                nsdManager.stopServiceDiscovery(discoveryListener);
            } catch (Throwable ignored) {
            }
        }
        discoveryListener = null;
        discoveryRunning.set(false);
        resolvingServices.clear();
    }

    private void stopServerSocketOnly() {
        if (serverSocket != null) {
            try {
                serverSocket.close();
            } catch (Throwable ignored) {
            }
            serverSocket = null;
        }
    }

    private void acquireMulticastLock() {
        Activity activity = activityRef.get();
        if (activity == null) return;
        try {
            if (multicastLock == null) {
                WifiManager wm = (WifiManager) activity.getApplicationContext()
                        .getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    multicastLock = wm.createMulticastLock("AlexMOB_NSD");
                    multicastLock.setReferenceCounted(false);
                }
            }
            if (multicastLock != null && !multicastLock.isHeld()) {
                multicastLock.acquire();
            }
        } catch (Throwable ignored) {
        }
    }

    private void releaseMulticastLock() {
        try {
            if (multicastLock != null && multicastLock.isHeld()) {
                multicastLock.release();
            }
        } catch (Throwable ignored) {
        }
    }

    private void acquireWifiLock() {
        Activity activity = activityRef.get();
        if (activity == null) return;
        try {
            if (wifiLock == null) {
                WifiManager wm = (WifiManager) activity.getApplicationContext()
                        .getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "AlexMOB_WIFI");
                    wifiLock.setReferenceCounted(false);
                }
            }
            if (wifiLock != null && !wifiLock.isHeld()) {
                wifiLock.acquire();
            }
        } catch (Throwable ignored) {
        }
    }

    private void releaseWifiLock() {
        try {
            if (wifiLock != null && wifiLock.isHeld()) {
                wifiLock.release();
            }
        } catch (Throwable ignored) {
        }
    }

    private Network findWifiNetwork() {
        Activity activity = activityRef.get();
        if (activity == null) return null;
        try {
            ConnectivityManager cm = (ConnectivityManager) activity.getApplicationContext()
                    .getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return null;
            Network active = cm.getActiveNetwork();
            if (active != null) {
                NetworkCapabilities activeCaps = cm.getNetworkCapabilities(active);
                if (activeCaps != null
                        && activeCaps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                        && !activeCaps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                    return active;
                }
            }
            Network[] networks = cm.getAllNetworks();
            if (networks == null) return null;
            for (Network net : networks) {
                NetworkCapabilities caps = cm.getNetworkCapabilities(net);
                if (caps == null) continue;
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                        && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                    return net;
                }
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    private boolean isWifiTransportConnected() {
        return findWifiNetwork() != null;
    }

    private boolean isVpnActive() {
        Activity activity = activityRef.get();
        if (activity == null) return false;
        try {
            ConnectivityManager cm = (ConnectivityManager) activity.getApplicationContext()
                    .getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            Network[] networks = cm.getAllNetworks();
            if (networks == null) return false;
            for (Network net : networks) {
                NetworkCapabilities caps = cm.getNetworkCapabilities(net);
                if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                    return true;
                }
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    private Socket openConnectedSocket(String ip, int port, int timeoutMs) throws Exception {
        // Для Wi-Fi Direct (192.168.49.x) и точки доступа используем прямой сокет:
        // Android ConnectivityManager часто не относит p2p-wlan0 к TRANSPORT_WIFI.
        boolean directP2p = isWifiDirectIp(ip);
        Throwable wifiErr = null;
        if (!directP2p) {
            Network wifiNet = findWifiNetwork();
            if (wifiNet != null) {
                Socket bound = null;
                try {
                    bound = wifiNet.getSocketFactory().createSocket();
                    bound.connect(new InetSocketAddress(ip, port), timeoutMs);
                    return bound;
                } catch (Throwable err) {
                    wifiErr = err;
                    closeQuietly(bound);
                }
            }
        }
        Socket plain = new Socket();
        try {
            plain.connect(new InetSocketAddress(ip, port), timeoutMs);
            return plain;
        } catch (Throwable plainErr) {
            closeQuietly(plain);
            if (wifiErr != null) {
                throw new Exception(
                        "Wi-Fi: " + safeMsg(wifiErr) + " | прямой: " + safeMsg(plainErr),
                        plainErr
                );
            }
            throw (plainErr instanceof Exception ? (Exception) plainErr : new RuntimeException(plainErr));
        }
    }

    private void startUdpDiscoveryListener() {
        if (udpRunning.get()) return;
        executor.execute(() -> {
            try {
                stopUdpListener();
                DatagramSocket ds = new DatagramSocket(null);
                ds.setReuseAddress(true);
                ds.setBroadcast(true);
                ds.bind(new InetSocketAddress(UDP_DISCOVERY_PORT));
                udpSocket = ds;
                udpRunning.set(true);

                byte[] buf = new byte[4096];
                while (udpRunning.get() && serverRunning.get() && udpSocket != null && !udpSocket.isClosed()) {
                    try {
                        DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                        ds.receive(pkt);
                        String text = new String(pkt.getData(), pkt.getOffset(), pkt.getLength(), StandardCharsets.UTF_8).trim();
                        String fromIp = pkt.getAddress() != null ? pkt.getAddress().getHostAddress() : "";
                        if (fromIp == null || fromIp.isEmpty() || fromIp.equals(getLocalIp())) continue;

                        if (text.startsWith(UDP_DISCOVER_MAGIC)) {
                            sendUdpBeaconTo(fromIp);
                            if (activeDiscovery.get()) {
                                handleBeaconJson(text.substring(UDP_DISCOVER_MAGIC.length()), fromIp);
                            }
                        } else if (text.startsWith(UDP_BEACON_PREFIX)) {
                            if (activeDiscovery.get()) {
                                handleBeaconJson(text.substring(UDP_BEACON_PREFIX.length()), fromIp);
                            }
                        }
                    } catch (Throwable recvErr) {
                        if (!udpRunning.get()) break;
                    }
                }
            } catch (Throwable t) {
                Log.w(TAG, "UDP discovery listener unavailable", t);
            } finally {
                udpRunning.set(false);
            }
        });
    }

    private void stopUdpListener() {
        udpRunning.set(false);
        if (udpSocket != null) {
            try {
                udpSocket.close();
            } catch (Throwable ignored) {
            }
            udpSocket = null;
        }
    }

    private void sendUdpBeaconBurst() {
        executor.execute(() -> {
            sendUdpBroadcast(UDP_BEACON_PREFIX + buildOwnBeaconJson());
        });
    }

    private void sendUdpDiscoverAndBeacon() {
        executor.execute(() -> {
            sendUdpBroadcast(UDP_DISCOVER_MAGIC + buildOwnBeaconJson());
        });
    }

    private void sendUdpBeaconTo(String ip) {
        executor.execute(() -> {
            DatagramSocket ds = null;
            try {
                byte[] data = (UDP_BEACON_PREFIX + buildOwnBeaconJson()).getBytes(StandardCharsets.UTF_8);
                ds = new DatagramSocket();
                ds.setBroadcast(true);
                DatagramPacket pkt = new DatagramPacket(data, data.length, InetAddress.getByName(ip), UDP_DISCOVERY_PORT);
                ds.send(pkt);
            } catch (Throwable ignored) {
            } finally {
                if (ds != null) {
                    try { ds.close(); } catch (Throwable ignored) {}
                }
            }
        });
    }

    private void sendUdpBroadcast(String payload) {
        DatagramSocket ds = null;
        try {
            byte[] data = payload.getBytes(StandardCharsets.UTF_8);
            ds = new DatagramSocket();
            ds.setBroadcast(true);
            for (String target : getBroadcastTargets()) {
                try {
                    DatagramPacket pkt = new DatagramPacket(data, data.length, InetAddress.getByName(target), UDP_DISCOVERY_PORT);
                    ds.send(pkt);
                } catch (Throwable ignored) {
                }
            }
        } catch (Throwable ignored) {
        } finally {
            if (ds != null) {
                try { ds.close(); } catch (Throwable ignored) {}
            }
        }
    }

    private List<String> getBroadcastTargets() {
        List<String> targets = new ArrayList<>();
        targets.add("255.255.255.255");
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            if (interfaces != null) {
                for (NetworkInterface nif : Collections.list(interfaces)) {
                    if (nif == null || nif.isLoopback() || !nif.isUp()) continue;
                    for (InterfaceAddress ia : nif.getInterfaceAddresses()) {
                        InetAddress bcast = ia != null ? ia.getBroadcast() : null;
                        if (bcast instanceof Inet4Address) {
                            String host = bcast.getHostAddress();
                            if (host != null && !host.isEmpty() && !targets.contains(host)) {
                                targets.add(host);
                            }
                        }
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        String myIp = getLocalIp();
        int lastDot = myIp.lastIndexOf('.');
        if (lastDot > 0) {
            String guess = myIp.substring(0, lastDot) + ".255";
            if (!targets.contains(guess)) targets.add(guess);
        }
        return targets;
    }

    private String buildOwnBeaconJson() {
        try {
            JSONObject obj = new JSONObject(ownDeviceJson);
            String ip = getLocalIp();
            if (!ip.isEmpty()) obj.put("ip", ip);
            if (serverPort > 0) obj.put("port", serverPort);
            return obj.toString();
        } catch (Throwable t) {
            return ownDeviceJson;
        }
    }

    private void handleBeaconJson(String json, String fromIp) {
        if (!activeDiscovery.get()) return;
        try {
            JSONObject peer = new JSONObject(json);
            String peerIp = peer.optString("ip", fromIp);
            if (peerIp == null || peerIp.isEmpty()) peerIp = fromIp;
            int peerPort = peer.optInt("port", DEFAULT_PORT);
            if (peerIp.equals(getLocalIp()) && peerPort == serverPort) return;
            peer.put("ip", peerIp);
            peer.put("port", peerPort > 0 ? peerPort : DEFAULT_PORT);
            dispatchEvent("peer_found", peer.toString(), peerIp);
            // Подтверждаем двустороннее рукопожатие по TCP, чтобы убедиться что канал реально работает
            connectManual(peerIp, peerPort > 0 ? peerPort : DEFAULT_PORT, ownDeviceJson);
        } catch (Throwable ignored) {
        }
    }

    private void sweepSubnetForPeers() {
        final String myIp = getLocalIp();
        if (myIp.isEmpty()) return;
        int lastDot = myIp.lastIndexOf('.');
        if (lastDot <= 0) return;
        if (!sweepRunning.compareAndSet(false, true)) return;

        final String prefix = myIp.substring(0, lastDot + 1);
        final int targetPort = serverPort > 0 ? serverPort : DEFAULT_PORT;
        final ExecutorService pool = Executors.newFixedThreadPool(28);
        final AtomicInteger foundCount = new AtomicInteger(0);
        final AtomicInteger doneCount = new AtomicInteger(0);
        try {
            for (int i = 1; i <= 254; i++) {
                final String candidate = prefix + i;
                if (candidate.equals(myIp)) {
                    doneCount.incrementAndGet();
                    continue;
                }
                pool.execute(() -> {
                    Socket s = null;
                    try {
                        s = openConnectedSocket(candidate, targetPort, SWEEP_TIMEOUT_MS);
                        closeQuietly(s);
                        s = null;
                        foundCount.incrementAndGet();
                        connectManual(candidate, targetPort, ownDeviceJson);
                    } catch (Throwable ignored) {
                    } finally {
                        closeQuietly(s);
                        if (doneCount.incrementAndGet() >= 254) {
                            sweepRunning.set(false);
                            pool.shutdown();
                            if (foundCount.get() == 0) {
                                dispatchEvent("status", "В сети " + prefix + "x никто не ответил на порту " + targetPort + ". Проверьте, что оба телефона в одной сети без изоляции клиентов (или попробуйте точку доступа).", "");
                            }
                        }
                    }
                });
            }
        } catch (Throwable t) {
            sweepRunning.set(false);
            pool.shutdownNow();
        }
    }

    private static String describeNetworkError(Throwable t, boolean vpnActive) {
        String raw = safeMsg(t);
        String lower = raw.toLowerCase();
        if (t instanceof ConnectException || lower.contains("econnrefused") || lower.contains("refused")) {
            return "Второй телефон отказал в соединении — откройте на нём Алекс и убедитесь, что включён «Приём сообщений по Wi-Fi». [" + raw + "]";
        }
        if (t instanceof SocketTimeoutException || t instanceof NoRouteToHostException
                || lower.contains("timed out") || lower.contains("etimedout") || lower.contains("ehostunreach")) {
            return (vpnActive
                    ? "Обнаружен включённый VPN — выключите его и повторите. "
                    : "")
                    + "Время ожидания вышло: роутер может блокировать связь телефон-телефон (изоляция клиентов / 2.4 и 5 ГГц). Используйте кнопку «Найти рядом (Wi-Fi Direct)» — она работает напрямую без роутера. [" + raw + "]";
        }
        if (lower.contains("eperm") || lower.contains("eacces") || lower.contains("permission denied")) {
            return "Android заблокировал локальное соединение — проверьте разрешения Wi-Fi и местоположения в настройках приложения. [" + raw + "]";
        }
        if (lower.contains("enetunreach") || lower.contains("network is unreachable")) {
            return "Локальная Wi-Fi сеть недоступна. Проверьте, что оба телефона подключены к Wi-Fi или используйте Wi-Fi Direct. [" + raw + "]";
        }
        return (vpnActive ? "[VPN активен] " : "") + raw;
    }

    private static boolean isWifiDirectIp(String ip) {
        return ip != null && ip.trim().startsWith("192.168.49.");
    }

    private void respondHttpStatus(Socket socket, InputStream rawIn, boolean headOnly) {
        try {
            // Дочитываем заголовки HTTP-запроса до пустой строки.
            for (int i = 0; i < 64; i++) {
                String hdr = readRawLineUtf8(rawIn, 4096);
                if (hdr == null || hdr.isEmpty()) break;
            }
            String assistantName = "Алекс";
            try {
                JSONObject own = new JSONObject(ownDeviceJson);
                String name = own.optString("assistantName", "").trim();
                if (!name.isEmpty()) assistantName = name;
            } catch (Throwable ignored) {
            }
            String myIp = getLocalIp();
            String safeName = assistantName.replace("<", "&lt;").replace(">", "&gt;");
            String body = "<!DOCTYPE html><html lang=\"ru\"><head><meta charset=\"utf-8\">"
                    + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                    + "<title>Алекс на связи</title></head>"
                    + "<body style=\"font-family:sans-serif;background:#EAF3FF;color:#0B2242;padding:24px\">"
                    + "<div style=\"max-width:420px;margin:0 auto;background:#fff;border-radius:16px;padding:20px;border:1px solid #DCEBFF\">"
                    + "<h2 style=\"margin:0 0 8px;color:#0E7BFF\">" + safeName + " на связи!</h2>"
                    + "<p style=\"margin:0;line-height:1.5\">Локальный Wi-Fi канал открыт.<br>"
                    + "Адрес: <b>" + (myIp.isEmpty() ? "—" : myIp) + ":" + serverPort + "</b><br>"
                    + "Wi-Fi Direct: <b>" + (p2pConnected ? "подключён" : "готов к поиску") + "</b></p>"
                    + "</div></body></html>";
            byte[] bodyBytes = body.getBytes(StandardCharsets.UTF_8);
            String headers = "HTTP/1.1 200 OK\r\n"
                    + "Content-Type: text/html; charset=utf-8\r\n"
                    + "Content-Length: " + bodyBytes.length + "\r\n"
                    + "Connection: close\r\n\r\n";
            OutputStream out = socket.getOutputStream();
            out.write(headers.getBytes(StandardCharsets.UTF_8));
            if (!headOnly) {
                out.write(bodyBytes);
            }
            out.flush();
        } catch (Throwable ignored) {
        }
    }

    // ==================== Wi-Fi Direct (работает как Bluetooth без роутера) ====================

    private void initWifiP2p(Context context) {
        if (context == null) return;
        try {
            Context appCtx = context.getApplicationContext();
            p2pManager = (WifiP2pManager) appCtx.getSystemService(Context.WIFI_P2P_SERVICE);
            if (p2pManager == null) return;
            p2pChannel = p2pManager.initialize(appCtx, Looper.getMainLooper(), null);
            p2pReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    if (intent == null || intent.getAction() == null) return;
                    String action = intent.getAction();
                    if (WifiP2pManager.WIFI_P2P_STATE_CHANGED_ACTION.equals(action)) {
                        int state = intent.getIntExtra(WifiP2pManager.EXTRA_WIFI_STATE, -1);
                        if (state != WifiP2pManager.WIFI_P2P_STATE_ENABLED) {
                            dispatchEvent("p2p_state", "{\"enabled\":false,\"connected\":false}", "");
                        }
                    } else if (WifiP2pManager.WIFI_P2P_PEERS_CHANGED_ACTION.equals(action)) {
                        requestP2pPeersSafe();
                    } else if (WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION.equals(action)) {
                        NetworkInfo networkInfo = intent.getParcelableExtra(WifiP2pManager.EXTRA_NETWORK_INFO);
                        if (networkInfo != null && networkInfo.isConnected()) {
                            requestP2pConnectionInfoSafe();
                        } else {
                            if (p2pConnected) {
                                p2pConnected = false;
                                p2pIsGroupOwner = false;
                                p2pGroupOwnerIp = "";
                                dispatchEvent("p2p_state", "{\"enabled\":true,\"connected\":false}", "");
                            }
                        }
                    } else if (WifiP2pManager.WIFI_P2P_THIS_DEVICE_CHANGED_ACTION.equals(action)) {
                        WifiP2pDevice dev = intent.getParcelableExtra(WifiP2pManager.EXTRA_WIFI_P2P_DEVICE);
                        if (dev != null && dev.deviceName != null) {
                            p2pOwnDeviceName = dev.deviceName;
                        }
                    }
                }
            };
            IntentFilter filter = new IntentFilter();
            filter.addAction(WifiP2pManager.WIFI_P2P_STATE_CHANGED_ACTION);
            filter.addAction(WifiP2pManager.WIFI_P2P_PEERS_CHANGED_ACTION);
            filter.addAction(WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION);
            filter.addAction(WifiP2pManager.WIFI_P2P_THIS_DEVICE_CHANGED_ACTION);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                appCtx.registerReceiver(p2pReceiver, filter, Context.RECEIVER_EXPORTED);
            } else {
                appCtx.registerReceiver(p2pReceiver, filter);
            }
            p2pReceiverRegistered.set(true);
        } catch (Throwable t) {
            Log.w(TAG, "Wi-Fi Direct недоступен на этом устройстве", t);
        }
    }

    private void unregisterP2pReceiver() {
        if (!p2pReceiverRegistered.compareAndSet(true, false)) return;
        if (p2pReceiver == null) return;
        try {
            appContext.unregisterReceiver(p2pReceiver);
        } catch (Throwable ignored) {
        }
        p2pReceiver = null;
    }

    @JavascriptInterface
    public boolean hasWifiDirectPermission() {
        Activity activity = activityRef.get();
        if (activity == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return ContextCompat.checkSelfPermission(activity, Manifest.permission.NEARBY_WIFI_DEVICES)
                    == PackageManager.PERMISSION_GRANTED
                    || ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_FINE_LOCATION)
                    == PackageManager.PERMISSION_GRANTED;
        }
        return ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    @JavascriptInterface
    public boolean requestWifiPermissions() {
        Activity activity = activityRef.get();
        if (activity == null) return false;
        if (hasWifiDirectPermission()) return true;
        final String[] perms = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                ? new String[]{Manifest.permission.NEARBY_WIFI_DEVICES, Manifest.permission.ACCESS_FINE_LOCATION}
                : new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION};
        activity.runOnUiThread(() -> {
            try {
                ActivityCompat.requestPermissions(activity, perms, REQ_WIFI_PERMISSIONS);
            } catch (Throwable t) {
                dispatchEvent("error", "Не удалось запросить разрешение Wi-Fi: " + safeMsg(t), "");
            }
        });
        return true;
    }

    public void onPermissionResult(int requestCode, int[] grantResults) {
        if (requestCode != REQ_WIFI_PERMISSIONS) return;
        if (hasWifiDirectPermission()) {
            dispatchEvent("status", "Разрешение на прямой поиск по Wi-Fi выдано — запускаю поиск…", "");
            startDirectDiscovery();
        } else {
            dispatchEvent("error", "Без разрешения на поиск устройств рядом Wi-Fi Direct не сможет найти второй телефон.", "");
        }
    }

    @JavascriptInterface
    public boolean startDirectDiscovery() {
        if (!hasWifiDirectPermission()) {
            requestWifiPermissions();
            return false;
        }
        return startDirectDiscoveryInternal();
    }

    private boolean startDirectDiscoveryInternal() {
        if (p2pManager == null || p2pChannel == null) {
            dispatchEvent("status", "Wi-Fi Direct не поддерживается этим телефоном — использую поиск по сети.", "");
            return false;
        }
        if (!hasWifiDirectPermission()) {
            dispatchEvent("status", "Для поиска напрямую без роутера разрешите доступ к устройствам рядом (геолокация на Android 11).", "");
            return false;
        }
        try {
            p2pManager.discoverPeers(p2pChannel, new WifiP2pManager.ActionListener() {
                @Override
                public void onSuccess() {
                    dispatchEvent("p2p_state", "{\"enabled\":true,\"searching\":true,\"connected\":" + p2pConnected + "}", "");
                }

                @Override
                public void onFailure(int reason) {
                    String msg = describeP2pError(reason);
                    dispatchEvent("status", "Wi-Fi Direct: " + msg, "");
                }
            });
            return true;
        } catch (SecurityException se) {
            dispatchEvent("error", "Нет разрешения для Wi-Fi Direct: " + safeMsg(se), "");
            return false;
        } catch (Throwable t) {
            dispatchEvent("status", "Wi-Fi Direct недоступен: " + safeMsg(t), "");
            return false;
        }
    }

    @JavascriptInterface
    public boolean connectDirectPeer(String deviceAddress) {
        final String cleanAddr = deviceAddress != null ? deviceAddress.trim() : "";
        if (cleanAddr.isEmpty() || p2pManager == null || p2pChannel == null) {
            return false;
        }
        if (!hasWifiDirectPermission()) {
            requestWifiPermissions();
            return false;
        }
        try {
            WifiP2pConfig config = new WifiP2pConfig();
            config.deviceAddress = cleanAddr;
            config.wps.setup = WpsInfo.PBC;
            p2pManager.connect(p2pChannel, config, new WifiP2pManager.ActionListener() {
                @Override
                public void onSuccess() {
                    dispatchEvent("status", "Запрос на прямое подключение отправлен — подтвердите его на втором телефоне.", cleanAddr);
                }

                @Override
                public void onFailure(int reason) {
                    dispatchEvent("error", "Не удалось подключиться по Wi-Fi Direct: " + describeP2pError(reason), cleanAddr);
                }
            });
            return true;
        } catch (SecurityException se) {
            dispatchEvent("error", "Нет разрешения для подключения по Wi-Fi Direct.", cleanAddr);
            return false;
        } catch (Throwable t) {
            dispatchEvent("error", "Ошибка Wi-Fi Direct: " + safeMsg(t), cleanAddr);
            return false;
        }
    }

    @JavascriptInterface
    public void disconnectDirect() {
        if (p2pManager == null || p2pChannel == null) return;
        try {
            p2pManager.removeGroup(p2pChannel, new WifiP2pManager.ActionListener() {
                @Override
                public void onSuccess() {
                    p2pConnected = false;
                    p2pIsGroupOwner = false;
                    p2pGroupOwnerIp = "";
                    dispatchEvent("p2p_state", "{\"enabled\":true,\"connected\":false}", "");
                }

                @Override
                public void onFailure(int reason) {
                }
            });
        } catch (Throwable ignored) {
        }
    }

    private void requestP2pPeersSafe() {
        if (p2pManager == null || p2pChannel == null || !hasWifiDirectPermission()) return;
        try {
            p2pManager.requestPeers(p2pChannel, new WifiP2pManager.PeerListListener() {
                @Override
                public void onPeersAvailable(WifiP2pDeviceList peerList) {
                    try {
                        JSONArray arr = new JSONArray();
                        if (peerList != null) {
                            for (WifiP2pDevice dev : peerList.getDeviceList()) {
                                if (dev == null || dev.deviceAddress == null) continue;
                                JSONObject item = new JSONObject();
                                item.put("deviceAddress", dev.deviceAddress);
                                item.put("deviceName", dev.deviceName != null && !dev.deviceName.isEmpty() ? dev.deviceName : dev.deviceAddress);
                                item.put("status", dev.status);
                                arr.put(item);
                            }
                        }
                        dispatchEvent("p2p_peers", arr.toString(), "");
                    } catch (Throwable ignored) {
                    }
                }
            });
        } catch (Throwable ignored) {
        }
    }

    private void requestP2pConnectionInfoSafe() {
        if (p2pManager == null || p2pChannel == null) return;
        try {
            p2pManager.requestConnectionInfo(p2pChannel, new WifiP2pManager.ConnectionInfoListener() {
                @Override
                public void onConnectionInfoAvailable(WifiP2pInfo info) {
                    if (info == null || !info.groupFormed || info.groupOwnerAddress == null) return;
                    final String ownerIp = info.groupOwnerAddress.getHostAddress();
                    if (ownerIp == null || ownerIp.isEmpty()) return;
                    p2pConnected = true;
                    p2pIsGroupOwner = info.isGroupOwner;
                    p2pGroupOwnerIp = ownerIp;
                    try {
                        JSONObject payload = new JSONObject();
                        payload.put("enabled", true);
                        payload.put("connected", true);
                        payload.put("isGroupOwner", info.isGroupOwner);
                        payload.put("groupOwnerIp", ownerIp);
                        payload.put("ownDeviceName", p2pOwnDeviceName);
                        dispatchEvent("p2p_connected", payload.toString(), ownerIp);
                    } catch (Throwable ignored) {
                    }
                    if (!serverRunning.get()) {
                        startServerAndAdvertise(ownDeviceJson);
                    }
                    if (!info.isGroupOwner) {
                        dispatchEvent("status", "Канал Wi-Fi Direct открыт с " + ownerIp + ". Сопряжение подтвердите отдельно в чате.", ownerIp);
                        connectManual(ownerIp, DEFAULT_PORT, ownDeviceJson);
                        mainHandler.postDelayed(() -> connectManual(ownerIp, DEFAULT_PORT, ownDeviceJson), 900L);
                        mainHandler.postDelayed(() -> connectManual(ownerIp, DEFAULT_PORT, ownDeviceJson), 2300L);
                    } else {
                        dispatchEvent("status", "Канал Wi-Fi Direct открыт (ведущий телефон " + ownerIp + "). Ожидается запрос сопряжения в чате.", ownerIp);
                        executor.execute(() -> sendUdpBeaconTo("192.168.49.255"));
                    }
                }
            });
        } catch (Throwable ignored) {
        }
    }

    private static String describeP2pError(int reason) {
        switch (reason) {
            case WifiP2pManager.P2P_UNSUPPORTED:
                return "не поддерживается этим телефоном";
            case WifiP2pManager.BUSY:
                return "радиомодуль занят — попробуйте через пару секунд";
            case WifiP2pManager.ERROR:
                return "внутренняя ошибка (проверьте, что включены Wi-Fi и «Геолокация» в шторке)";
            default:
                return "код " + reason;
        }
    }

    private void updateOwnDeviceJsonWithPort() {
        try {
            JSONObject obj = new JSONObject(ownDeviceJson);
            String ip = getLocalIp();
            if (!ip.isEmpty()) obj.put("ip", ip);
            if (serverPort > 0) obj.put("port", serverPort);
            ownDeviceJson = obj.toString();
        } catch (Throwable ignored) {
        }
    }

    private void handleBackgroundCallInvite(JSONObject packet, String rawJson, String remoteIp) {
        String senderId = packet.optString("senderId", "").trim();
        if (!isTrustedPeer(senderId, remoteIp) || MainActivity.isActivityAlive()) return;
        try {
            JSONObject pending = new JSONObject();
            pending.put("rawJson", rawJson);
            pending.put("fromIp", remoteIp);
            appContext.getSharedPreferences(PENDING_CALL_PREFS, Context.MODE_PRIVATE)
                    .edit().putString(PENDING_CALL_PACKET, pending.toString()).apply();
            JSONObject payload = packet.optJSONObject("payload");
            boolean video = payload != null && "video".equals(payload.optString("callType", ""));
            String title = payload != null ? payload.optString("ownerName", "") : "";
            if (title == null || title.trim().isEmpty()) title = packet.optString("senderName", "Собеседник");
            String peerId = senderId;
            String status = video ? "Входящий видеозвонок" : "Входящий аудиозвонок";
            updateCallNotificationState(true, title, status, video, peerId, "incoming");
            AlexAccessibilityService.showIncomingCallBanner(title, status, video, peerId);
        } catch (Throwable t) {
            Log.w(TAG, "Не удалось подготовить фоновое уведомление входящего звонка", t);
        }
    }

    @JavascriptInterface
    public String consumePendingWifiPacket() {
        try {
            android.content.SharedPreferences prefs = appContext.getSharedPreferences(PENDING_CALL_PREFS, Context.MODE_PRIVATE);
            String raw = prefs.getString(PENDING_CALL_PACKET, "");
            if (raw == null || raw.isEmpty()) return "";
            prefs.edit().remove(PENDING_CALL_PACKET).apply();
            return raw;
        } catch (Throwable ignored) {
            return "";
        }
    }

    private void dispatchEvent(String type, String payloadJson, String extra) {
        mainHandler.post(() -> {
            WebView wv = webViewRef.get();
            if (wv == null) return;
            String js = "if(typeof window.__alexOnWifiEvent==='function'){window.__alexOnWifiEvent("
                    + JSONObject.quote(type != null ? type : "") + ","
                    + JSONObject.quote(payloadJson != null ? payloadJson : "") + ","
                    + JSONObject.quote(extra != null ? extra : "") + ");}";
            try {
                wv.evaluateJavascript(js, null);
            } catch (Throwable ignored) {
            }
        });
    }

    private static String stripIpv6MappedPrefix(String ip) {
        if (ip == null) return "";
        String clean = ip.trim();
        if (clean.length() > 7 && clean.regionMatches(true, 0, "::ffff:", 0, 7)) {
            return clean.substring(7);
        }
        return clean;
    }

    @JavascriptInterface
    public void setCallAudioRoute(boolean active, boolean speakerOn) {
        audioCallSpeakerphone = speakerOn;
        // Выполняем AudioManager вне UI/JS-потока, чтобы WebView не подтормаживал при старте звонка.
        executor.execute(() -> applyCallAudioRouteSync(active, speakerOn));
    }

    private void applyCallAudioRouteSync(boolean active, boolean speakerOn) {
        Activity activity = activityRef.get();
        if (activity == null) return;
        synchronized (audioRouteLock) {
            try {
                AudioManager am = (AudioManager) activity.getApplicationContext()
                        .getSystemService(Context.AUDIO_SERVICE);
                if (am == null) return;
                if (active) {
                    if (!audioModeChanged) {
                        savedAudioMode = am.getMode();
                        savedSpeakerphone = am.isSpeakerphoneOn();
                        audioModeChanged = true;
                    }
                    if (am.getMode() != AudioManager.MODE_IN_COMMUNICATION) {
                        am.setMode(AudioManager.MODE_IN_COMMUNICATION);
                    }
                    if (am.isSpeakerphoneOn() != speakerOn) {
                        am.setSpeakerphoneOn(speakerOn);
                    }
                } else if (!audioCallRunning.get() && audioModeChanged) {
                    am.setSpeakerphoneOn(savedSpeakerphone);
                    am.setMode(savedAudioMode);
                    audioModeChanged = false;
                }
            } catch (Throwable t) {
                Log.w(TAG, "Не удалось переключить аудиомаршрут звонка", t);
            }
        }
    }

    public void stopNativeMediaForCallAction() {
        stopNativeAudioCallInternal(false, true);
        stopNativeVideoCallInternal(false);
    }

    @JavascriptInterface
    public void setNativeAudioCallTarget(String callId) {
        activeTrustedAudioCallId = callId != null ? callId.trim() : "";
    }

    @JavascriptInterface
    public void setNativeCallMicMuted(boolean muted) {
        audioCallMicMuted = muted;
    }

    @JavascriptInterface
    public void setNativeCallSpeakerMuted(boolean muted) {
        audioCallSpeakerMuted = muted;
    }

    @JavascriptInterface
    public void setNativeCallSpeakerphone(boolean speakerOn) {
        audioCallSpeakerphone = speakerOn;
        setCallAudioRoute(true, speakerOn);
    }

    @JavascriptInterface
    public boolean startNativeAudioCall(
            String ip,
            int port,
            String callId,
            String senderId,
            boolean speakerOn
    ) {
        final String cleanIp = stripIpv6MappedPrefix(ip);
        final String cleanCallId = callId != null ? callId.trim() : "";
        final String cleanSenderId = senderId != null ? senderId.trim() : "";
        if (cleanIp.isEmpty() || port <= 0 || cleanCallId.isEmpty()) {
            return false;
        }
        Activity activity = activityRef.get();
        if (activity == null) return false;
        if (ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            dispatchNativeCallState("error", cleanCallId, "Нет разрешения на микрофон для прямого звонка.");
            return false;
        }
        stopNativeAudioCallInternal(false, false);
        activeTrustedAudioCallId = cleanCallId;
        audioCallId = cleanCallId;
        audioCallSpeakerphone = speakerOn;
        audioCallRunning.set(true);

        executor.execute(() -> {
            Socket socket = null;
            try {
                socket = openConnectedSocket(cleanIp, port, 3200);
                socket.setTcpNoDelay(true);
                socket.setSoTimeout(12000);
                JSONObject meta = new JSONObject();
                meta.put("callId", cleanCallId);
                meta.put("senderId", cleanSenderId);
                meta.put("sampleRate", CALL_AUDIO_SAMPLE_RATE);

                OutputStream out = socket.getOutputStream();
                out.write((CALL_AUDIO_MAGIC + "\n" + meta.toString() + "\n").getBytes(StandardCharsets.UTF_8));
                out.flush();

                InputStream rawIn = new BufferedInputStream(socket.getInputStream(), 8192);
                String ackLine = readRawLineUtf8(rawIn, 4096);
                if (ackLine == null || ackLine.trim().isEmpty()) {
                    throw new IllegalStateException("Собеседник не открыл голосовой канал");
                }
                JSONObject ack = new JSONObject(ackLine.trim());
                if (!ack.optBoolean("ok", false)) {
                    throw new IllegalStateException(ack.optString("error", "Отказ голосового канала"));
                }

                if (!audioCallRunning.get() || !cleanCallId.equals(audioCallId)) {
                    closeQuietly(socket);
                    return;
                }
                runNativeAudioDuplex(socket, rawIn, cleanCallId, false);
            } catch (Throwable t) {
                closeQuietly(socket);
                if (cleanCallId.equals(audioCallId)) {
                    stopNativeAudioCallInternal(false, true);
                    dispatchNativeCallState("error", cleanCallId, "Не удалось открыть прямой звук: " + safeMsg(t));
                }
            }
        });
        return true;
    }

    @JavascriptInterface
    public void stopNativeAudioCall() {
        stopNativeAudioCallInternal(true, true);
    }

    private void handleIncomingAudioCall(Socket socket, InputStream rawIn, String remoteIp) {
        String callId = "";
        try {
            socket.setTcpNoDelay(true);
            socket.setSoTimeout(12000);
            String metaLine = readRawLineUtf8(rawIn, 4096);
            if (metaLine == null || metaLine.trim().isEmpty()) {
                sendAudioCallAck(socket, false, "Пустой заголовок звонка");
                closeQuietly(socket);
                return;
            }
            JSONObject meta = new JSONObject(metaLine.trim());
            callId = meta.optString("callId", "").trim();
            String senderId = meta.optString("senderId", "").trim();

            if (!trustedPeerIds.isEmpty() && !isTrustedPeer(senderId, remoteIp)) {
                sendAudioCallAck(socket, false, "Устройство не подтверждено");
                closeQuietly(socket);
                return;
            }
            String expectedCall = activeTrustedAudioCallId;
            if (!expectedCall.isEmpty() && !callId.isEmpty() && !expectedCall.equals(callId)) {
                sendAudioCallAck(socket, false, "Устаревший вызов");
                closeQuietly(socket);
                return;
            }

            Activity activity = activityRef.get();
            if (activity == null || ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO)
                    != PackageManager.PERMISSION_GRANTED) {
                sendAudioCallAck(socket, false, "Нет разрешения на микрофон");
                closeQuietly(socket);
                return;
            }

            stopNativeAudioCallInternal(false, false);
            audioCallId = callId;
            activeTrustedAudioCallId = callId;
            audioCallRunning.set(true);
            // Отправляем ok:true ТОЛЬКО после успешного открытия микрофона и динамика,
            // чтобы инициатор не получал ложное соединение и сразу видел реальный статус.
            runNativeAudioDuplex(socket, rawIn, callId, true);
        } catch (Throwable t) {
            try {
                sendAudioCallAck(socket, false, safeMsg(t));
            } catch (Throwable ignored) {
            }
            closeQuietly(socket);
            if (!callId.isEmpty() && callId.equals(audioCallId)) {
                stopNativeAudioCallInternal(false, true);
                dispatchNativeCallState("error", callId, "Ошибка входящего звука: " + safeMsg(t));
            }
        }
    }

    private void sendAudioCallAck(Socket socket, boolean ok, String error) {
        try {
            JSONObject res = new JSONObject();
            res.put("ok", ok);
            if (!ok && error != null && !error.isEmpty()) {
                res.put("error", error);
            }
            OutputStream out = socket.getOutputStream();
            out.write((res.toString() + "\n").getBytes(StandardCharsets.UTF_8));
            out.flush();
        } catch (Throwable ignored) {
        }
    }

    private AudioRecord openAudioRecordWithRetry(int recBufSize) {
        for (int attempt = 0; attempt < 3; attempt++) {
            AudioRecord rec = null;
            try {
                rec = new AudioRecord(
                        MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                        CALL_AUDIO_SAMPLE_RATE,
                        AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT,
                        recBufSize
                );
                if (rec.getState() == AudioRecord.STATE_INITIALIZED) {
                    return rec;
                }
                rec.release();
                rec = new AudioRecord(
                        MediaRecorder.AudioSource.MIC,
                        CALL_AUDIO_SAMPLE_RATE,
                        AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT,
                        recBufSize
                );
                if (rec.getState() == AudioRecord.STATE_INITIALIZED) {
                    return rec;
                }
                rec.release();
            } catch (Throwable ignored) {
                if (rec != null) {
                    try { rec.release(); } catch (Throwable ignored2) {}
                }
            }
            if (attempt < 2) {
                try { Thread.sleep(160L); } catch (InterruptedException ignored) { break; }
            }
        }
        return null;
    }

    @SuppressWarnings("deprecation")
    private void runNativeAudioDuplex(Socket socket, InputStream in, String callId, boolean sendAckOnReady) {
        audioCallSocket = socket;
        applyCallAudioRouteSync(true, audioCallSpeakerphone);
        int minRecBuf = AudioRecord.getMinBufferSize(
                CALL_AUDIO_SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
        );
        int recBufSize = Math.max(minRecBuf > 0 ? minRecBuf * 2 : 4096, CALL_AUDIO_FRAME_BYTES * 6);
        int minPlayBuf = AudioTrack.getMinBufferSize(
                CALL_AUDIO_SAMPLE_RATE,
                AudioFormat.CHANNEL_OUT_MONO,
                AudioFormat.ENCODING_PCM_16BIT
        );
        int playBufSize = Math.max(minPlayBuf > 0 ? minPlayBuf * 2 : 4096, CALL_AUDIO_FRAME_BYTES * 6);

        AudioRecord recorder = null;
        AudioTrack player = null;
        boolean ackSent = false;
        try {
            recorder = openAudioRecordWithRetry(recBufSize);
            if (recorder == null || recorder.getState() != AudioRecord.STATE_INITIALIZED) {
                throw new IllegalStateException("Микрофон занят или недоступен");
            }
            audioCallRecord = recorder;
            try {
                if (AcousticEchoCanceler.isAvailable()) {
                    AcousticEchoCanceler aec = AcousticEchoCanceler.create(recorder.getAudioSessionId());
                    if (aec != null) {
                        aec.setEnabled(true);
                        audioAec = aec;
                    }
                }
                if (NoiseSuppressor.isAvailable()) {
                    NoiseSuppressor ns = NoiseSuppressor.create(recorder.getAudioSessionId());
                    if (ns != null) {
                        ns.setEnabled(true);
                        audioNs = ns;
                    }
                }
            } catch (Throwable ignored) {
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                player = new AudioTrack.Builder()
                        .setAudioAttributes(new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build())
                        .setAudioFormat(new AudioFormat.Builder()
                                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                                .setSampleRate(CALL_AUDIO_SAMPLE_RATE)
                                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                                .build())
                        .setBufferSizeInBytes(playBufSize)
                        .setTransferMode(AudioTrack.MODE_STREAM)
                        .build();
            } else {
                player = new AudioTrack(
                        AudioManager.STREAM_VOICE_CALL,
                        CALL_AUDIO_SAMPLE_RATE,
                        AudioFormat.CHANNEL_OUT_MONO,
                        AudioFormat.ENCODING_PCM_16BIT,
                        playBufSize,
                        AudioTrack.MODE_STREAM
                );
            }
            if (player.getState() != AudioTrack.STATE_INITIALIZED) {
                throw new IllegalStateException("Не удалось открыть динамик звонка");
            }
            audioCallTrack = player;
            player.play();
            recorder.startRecording();

            if (sendAckOnReady) {
                sendAudioCallAck(socket, true, "");
                ackSent = true;
            }
            dispatchNativeCallState("connected", callId, "");

            final AudioRecord activeRec = recorder;
            final OutputStream rawOut = socket.getOutputStream();
            final Thread sendThread = new Thread(() -> {
                byte[] buf = new byte[CALL_AUDIO_FRAME_BYTES];
                byte[] silence = new byte[CALL_AUDIO_FRAME_BYTES];
                try {
                    while (audioCallRunning.get() && callId.equals(audioCallId) && !socket.isClosed()) {
                        int read = activeRec.read(buf, 0, buf.length);
                        if (read > 0) {
                            if (audioCallMicMuted) {
                                rawOut.write(silence, 0, read);
                            } else {
                                rawOut.write(buf, 0, read);
                            }
                            rawOut.flush();
                        } else if (read < 0) {
                            break;
                        }
                    }
                } catch (Throwable ignored) {
                } finally {
                    closeQuietly(socket);
                }
            }, "AlexCallSend");
            sendThread.start();

            byte[] rxBuf = new byte[CALL_AUDIO_FRAME_BYTES * 2];
            byte[] rxSilence = new byte[rxBuf.length];
            while (audioCallRunning.get() && callId.equals(audioCallId) && !socket.isClosed()) {
                int n = in.read(rxBuf);
                if (n <= 0) break;
                if (audioCallSpeakerMuted) {
                    player.write(rxSilence, 0, n);
                } else {
                    player.write(rxBuf, 0, n);
                }
            }
        } catch (Throwable t) {
            if (sendAckOnReady && !ackSent) {
                sendAudioCallAck(socket, false, safeMsg(t));
            }
            if (callId.equals(audioCallId) && audioCallRunning.get()) {
                dispatchNativeCallState("error", callId, safeMsg(t));
            }
        } finally {
            if (callId.equals(audioCallId)) {
                stopNativeAudioCallInternal(true, true);
            } else {
                closeQuietly(socket);
                if (recorder != null) {
                    try { recorder.stop(); } catch (Throwable ignored) {}
                    try { recorder.release(); } catch (Throwable ignored) {}
                }
                if (player != null) {
                    try { player.stop(); } catch (Throwable ignored) {}
                    try { player.release(); } catch (Throwable ignored) {}
                }
            }
        }
    }

    private void stopNativeAudioCallInternal(boolean notifyJs, boolean restoreAudioRoute) {
        String prevCallId = audioCallId;
        boolean wasRunning = audioCallRunning.getAndSet(false);
        audioCallId = "";
        Socket sock = audioCallSocket;
        audioCallSocket = null;
        closeQuietly(sock);

        AcousticEchoCanceler aec = audioAec;
        audioAec = null;
        if (aec != null) {
            try { aec.release(); } catch (Throwable ignored) {}
        }
        NoiseSuppressor ns = audioNs;
        audioNs = null;
        if (ns != null) {
            try { ns.release(); } catch (Throwable ignored) {}
        }
        AudioRecord rec = audioCallRecord;
        audioCallRecord = null;
        if (rec != null) {
            try { rec.stop(); } catch (Throwable ignored) {}
            try { rec.release(); } catch (Throwable ignored) {}
        }
        AudioTrack trk = audioCallTrack;
        audioCallTrack = null;
        if (trk != null) {
            try { trk.stop(); } catch (Throwable ignored) {}
            try { trk.release(); } catch (Throwable ignored) {}
        }
        if (restoreAudioRoute) {
            executor.execute(() -> applyCallAudioRouteSync(false, savedSpeakerphone));
        }
        if (notifyJs && wasRunning) {
            dispatchNativeCallState("stopped", prevCallId, "");
        }
    }

    private void dispatchNativeCallState(String state, String callId, String error) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("state", state);
            obj.put("callId", callId != null ? callId : "");
            if (error != null && !error.isEmpty()) {
                obj.put("error", error);
            }
            dispatchEvent("native_call_state", obj.toString(), "");
        } catch (Throwable ignored) {
        }
    }

    // ==================== Прямой видеопоток ALEXVIDEO (JPEG поверх TCP 8089) ====================

    @JavascriptInterface
    public void setNativeVideoCallTarget(String callId) {
        activeTrustedVideoCallId = callId != null ? callId.trim() : "";
    }

    @JavascriptInterface
    public void sendNativeVideoFrame(String base64Jpeg) {
        if (!videoCallRunning.get() || base64Jpeg == null || base64Jpeg.isEmpty()) return;
        try {
            byte[] decoded = Base64.decode(base64Jpeg, Base64.DEFAULT);
            if (decoded == null || decoded.length == 0 || decoded.length > MAX_VIDEO_FRAME_BYTES) return;
            synchronized (videoFrameLock) {
                pendingVideoFrame = decoded;
                videoFrameLock.notifyAll();
            }
        } catch (Throwable ignored) {
        }
    }

    @JavascriptInterface
    public boolean startNativeVideoCall(String ip, int port, String callId, String senderId) {
        final String cleanIp = stripIpv6MappedPrefix(ip);
        final String cleanCallId = callId != null ? callId.trim() : "";
        final String cleanSenderId = senderId != null ? senderId.trim() : "";
        if (cleanIp.isEmpty() || port <= 0 || cleanCallId.isEmpty()) {
            return false;
        }
        stopNativeVideoCallInternal(false);
        activeTrustedVideoCallId = cleanCallId;
        videoCallId = cleanCallId;
        videoCallRunning.set(true);

        executor.execute(() -> {
            Socket socket = null;
            try {
                socket = openConnectedSocket(cleanIp, port, 3200);
                socket.setTcpNoDelay(true);
                socket.setSoTimeout(15000);
                JSONObject meta = new JSONObject();
                meta.put("callId", cleanCallId);
                meta.put("senderId", cleanSenderId);

                OutputStream out = socket.getOutputStream();
                out.write((CALL_VIDEO_MAGIC + "\n" + meta.toString() + "\n").getBytes(StandardCharsets.UTF_8));
                out.flush();

                InputStream rawIn = new BufferedInputStream(socket.getInputStream(), 16 * 1024);
                String ackLine = readRawLineUtf8(rawIn, 4096);
                if (ackLine == null || ackLine.trim().isEmpty()) {
                    throw new IllegalStateException("Собеседник не открыл видеоканал");
                }
                JSONObject ack = new JSONObject(ackLine.trim());
                if (!ack.optBoolean("ok", false)) {
                    throw new IllegalStateException(ack.optString("error", "Отказ видеоканала"));
                }
                if (!videoCallRunning.get() || !cleanCallId.equals(videoCallId)) {
                    closeQuietly(socket);
                    return;
                }
                runNativeVideoDuplex(socket, rawIn, cleanCallId);
            } catch (Throwable t) {
                closeQuietly(socket);
                if (cleanCallId.equals(videoCallId)) {
                    stopNativeVideoCallInternal(false);
                    dispatchNativeVideoState("error", cleanCallId, safeMsg(t));
                }
            }
        });
        return true;
    }

    @JavascriptInterface
    public void stopNativeVideoCall() {
        stopNativeVideoCallInternal(true);
    }

    private void handleIncomingVideoCall(Socket socket, InputStream rawIn, String remoteIp) {
        String callId = "";
        try {
            socket.setTcpNoDelay(true);
            socket.setSoTimeout(15000);
            String metaLine = readRawLineUtf8(rawIn, 4096);
            if (metaLine == null || metaLine.trim().isEmpty()) {
                sendAudioCallAck(socket, false, "Пустой заголовок видео");
                closeQuietly(socket);
                return;
            }
            JSONObject meta = new JSONObject(metaLine.trim());
            callId = meta.optString("callId", "").trim();
            String senderId = meta.optString("senderId", "").trim();

            if (!trustedPeerIds.isEmpty() && !isTrustedPeer(senderId, remoteIp)) {
                sendAudioCallAck(socket, false, "Устройство не подтверждено");
                closeQuietly(socket);
                return;
            }
            String expectedCall = activeTrustedVideoCallId;
            if (!expectedCall.isEmpty() && !callId.isEmpty() && !expectedCall.equals(callId)) {
                sendAudioCallAck(socket, false, "Устаревший видеовызов");
                closeQuietly(socket);
                return;
            }
            stopNativeVideoCallInternal(false);
            videoCallId = callId;
            activeTrustedVideoCallId = callId;
            videoCallRunning.set(true);
            sendAudioCallAck(socket, true, "");
            runNativeVideoDuplex(socket, rawIn, callId);
        } catch (Throwable t) {
            sendAudioCallAck(socket, false, safeMsg(t));
            closeQuietly(socket);
            if (!callId.isEmpty() && callId.equals(videoCallId)) {
                stopNativeVideoCallInternal(false);
                dispatchNativeVideoState("error", callId, safeMsg(t));
            }
        }
    }

    private void runNativeVideoDuplex(Socket socket, InputStream in, String callId) {
        videoCallSocket = socket;
        dispatchNativeVideoState("connected", callId, "");
        try {
            final OutputStream rawOut = new BufferedOutputStream(socket.getOutputStream(), 32 * 1024);
            final Thread sendThread = new Thread(() -> {
                byte[] lenBuf = new byte[4];
                try {
                    while (videoCallRunning.get() && callId.equals(videoCallId) && !socket.isClosed()) {
                        byte[] frame = null;
                        synchronized (videoFrameLock) {
                            frame = pendingVideoFrame;
                            pendingVideoFrame = null;
                            if (frame == null) {
                                videoFrameLock.wait(4000L);
                                frame = pendingVideoFrame;
                                pendingVideoFrame = null;
                            }
                        }
                        if (!videoCallRunning.get() || !callId.equals(videoCallId) || socket.isClosed()) {
                            break;
                        }
                        if (frame == null || frame.length == 0) {
                            // Keep-alive нулевой длины, чтобы soTimeout не рвал поток при выключенной камере.
                            lenBuf[0] = 0;
                            lenBuf[1] = 0;
                            lenBuf[2] = 0;
                            lenBuf[3] = 0;
                            rawOut.write(lenBuf);
                            rawOut.flush();
                            continue;
                        }
                        int len = frame.length;
                        lenBuf[0] = (byte) ((len >>> 24) & 0xFF);
                        lenBuf[1] = (byte) ((len >>> 16) & 0xFF);
                        lenBuf[2] = (byte) ((len >>> 8) & 0xFF);
                        lenBuf[3] = (byte) (len & 0xFF);
                        rawOut.write(lenBuf);
                        rawOut.write(frame);
                        rawOut.flush();
                    }
                } catch (Throwable ignored) {
                } finally {
                    closeQuietly(socket);
                }
            }, "AlexVideoSend");
            sendThread.start();

            byte[] lenBuf = new byte[4];
            while (videoCallRunning.get() && callId.equals(videoCallId) && !socket.isClosed()) {
                if (!readFully(in, lenBuf, 4)) break;
                int len = ((lenBuf[0] & 0xFF) << 24)
                        | ((lenBuf[1] & 0xFF) << 16)
                        | ((lenBuf[2] & 0xFF) << 8)
                        | (lenBuf[3] & 0xFF);
                if (len == 0) continue;
                if (len < 0 || len > MAX_VIDEO_FRAME_BYTES) break;
                byte[] frame = new byte[len];
                if (!readFully(in, frame, len)) break;
                long now = System.currentTimeMillis();
                if (now - lastVideoDispatchMs >= 90L) {
                    lastVideoDispatchMs = now;
                    String b64 = Base64.encodeToString(frame, Base64.NO_WRAP);
                    dispatchEvent("native_video_frame", b64, callId);
                }
            }
        } catch (Throwable t) {
            if (callId.equals(videoCallId) && videoCallRunning.get()) {
                dispatchNativeVideoState("error", callId, safeMsg(t));
            }
        } finally {
            if (callId.equals(videoCallId)) {
                stopNativeVideoCallInternal(true);
            } else {
                closeQuietly(socket);
            }
        }
    }

    private static boolean readFully(InputStream in, byte[] dst, int length) throws Exception {
        int offset = 0;
        while (offset < length) {
            int n = in.read(dst, offset, length - offset);
            if (n < 0) return false;
            offset += n;
        }
        return true;
    }

    private void stopNativeVideoCallInternal(boolean notifyJs) {
        String prevCallId = videoCallId;
        boolean wasRunning = videoCallRunning.getAndSet(false);
        videoCallId = "";
        synchronized (videoFrameLock) {
            pendingVideoFrame = null;
            videoFrameLock.notifyAll();
        }
        Socket sock = videoCallSocket;
        videoCallSocket = null;
        closeQuietly(sock);
        if (notifyJs && wasRunning) {
            dispatchNativeVideoState("stopped", prevCallId, "");
        }
    }

    private void dispatchNativeVideoState(String state, String callId, String error) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("state", state);
            obj.put("callId", callId != null ? callId : "");
            if (error != null && !error.isEmpty()) {
                obj.put("error", error);
            }
            dispatchEvent("native_video_state", obj.toString(), "");
        } catch (Throwable ignored) {
        }
    }

    private static String safeMsg(Throwable t) {
        String m = t != null ? t.getMessage() : null;
        if (m == null || m.trim().isEmpty()) {
            return t != null ? t.getClass().getSimpleName() : "неизвестная ошибка";
        }
        return m.trim();
    }

    private static void closeQuietly(Socket socket) {
        if (socket != null) {
            try {
                socket.close();
            } catch (Throwable ignored) {
            }
        }
    }
}
