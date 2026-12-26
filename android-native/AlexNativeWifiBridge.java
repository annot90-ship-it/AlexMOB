package com.alexmob.assistant;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.StatFs;
import android.provider.OpenableColumns;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.core.content.FileProvider;

import org.json.JSONObject;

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
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Enumeration;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Локальный Wi-Fi мост для Алекса:
 * - поиск устройств рядом через NsdManager (_alexmob._tcp.);
 * - локальный TCP-сервер (порт 47381 с автоподбором свободного);
 * - прямое подключение по IP:порт (обход ограничений mDNS на точках доступа MIUI);
 * - обмен JSON-пакетами (сообщения, голосовые, обмен библиотекой, сигналинг звонков);
 * - потоковая бинарная передача файлов БЕЗ ограничения размера (фото 10+ МБ, видео, архивы 20+ ГБ)
 *   через фиксированный буфер 64 КБ напрямую между диском и TCP-сокетом, без base64 и без нагрузки на ОЗУ.
 */
public final class AlexNativeWifiBridge {
    private static final String TAG = "AlexNativeWifi";
    private static final String SERVICE_TYPE = "_alexmob._tcp.";
    private static final String SERVICE_PREFIX = "AlexMOB-";
    private static final String FILE_STREAM_MAGIC = "ALEXFILE";
    private static final int DEFAULT_PORT = 47381;
    private static final int CONNECT_TIMEOUT_MS = 5000;
    private static final int READ_TIMEOUT_MS = 18000;
    private static final int STREAM_IO_TIMEOUT_MS = 60000;
    private static final int STREAM_BUFFER_BYTES = 64 * 1024;
    private static final int MAX_LINE_BYTES = 10 * 1024 * 1024;
    private static final int MAX_META_LINE_BYTES = 256 * 1024;
    private static final long PROGRESS_THROTTLE_MS = 350L;
    private static final int REQ_PICK_WIFI_FILE = 47381;

    private final WeakReference<Activity> activityRef;
    private final WeakReference<WebView> webViewRef;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final AtomicBoolean serverRunning = new AtomicBoolean(false);
    private final AtomicBoolean discoveryRunning = new AtomicBoolean(false);
    private final Set<String> resolvingServices = ConcurrentHashMap.newKeySet();

    private NsdManager nsdManager;
    private NsdManager.RegistrationListener registrationListener;
    private NsdManager.DiscoveryListener discoveryListener;
    private WifiManager.MulticastLock multicastLock;
    private ServerSocket serverSocket;
    private volatile int serverPort = 0;
    private volatile String ownDeviceJson = "{}";
    private volatile String registeredServiceName = "";

    private volatile PendingFileSend pendingFileSend;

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
        this.activityRef = new WeakReference<>(activity);
        this.webViewRef = new WeakReference<>(webView);
        try {
            this.nsdManager = (NsdManager) activity.getApplicationContext()
                    .getSystemService(Context.NSD_SERVICE);
        } catch (Throwable t) {
            Log.w(TAG, "NsdManager недоступен", t);
            this.nsdManager = null;
        }
    }

    @JavascriptInterface
    public boolean isAvailable() {
        return true;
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

    @JavascriptInterface
    public boolean startServerAndAdvertise(String deviceJson) {
        if (deviceJson != null && !deviceJson.trim().isEmpty()) {
            ownDeviceJson = deviceJson.trim();
        }
        if (serverRunning.get() && serverSocket != null && !serverSocket.isClosed()) {
            registerNsdService();
            return true;
        }
        executor.execute(() -> {
            try {
                stopServerSocketOnly();
                ServerSocket ss;
                try {
                    ss = new ServerSocket();
                    ss.setReuseAddress(true);
                    ss.bind(new InetSocketAddress(DEFAULT_PORT));
                } catch (Throwable busy) {
                    ss = new ServerSocket();
                    ss.setReuseAddress(true);
                    ss.bind(new InetSocketAddress(0));
                }
                serverSocket = ss;
                serverPort = ss.getLocalPort();
                serverRunning.set(true);

                updateOwnDeviceJsonWithPort();
                String ip = getLocalIp();
                dispatchEvent("status", "Локальный Wi-Fi сервер запущен: " + (ip.isEmpty() ? "ожидание сети" : ip) + ":" + serverPort, "");
                registerNsdService();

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
                dispatchEvent("error", "Не удалось запустить Wi-Fi сервер: " + safeMsg(t), "");
            }
        });
        return true;
    }

    @JavascriptInterface
    public boolean discoverPeers() {
        if (nsdManager == null) {
            dispatchEvent("error", "Служба поиска NSD недоступна на устройстве", "");
            return false;
        }
        executor.execute(() -> {
            try {
                acquireMulticastLock();
                stopDiscoveryOnly();
                discoveryListener = new NsdManager.DiscoveryListener() {
                    @Override
                    public void onDiscoveryStarted(String regType) {
                        discoveryRunning.set(true);
                        dispatchEvent("status", "Поиск устройств в Wi-Fi сети…", "");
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
                        // Не удаляем пару из сохранённого списка: соединение может кратковременно мигать.
                    }

                    @Override
                    public void onDiscoveryStopped(String serviceType) {
                        discoveryRunning.set(false);
                    }

                    @Override
                    public void onStartDiscoveryFailed(String serviceType, int errorCode) {
                        discoveryRunning.set(false);
                        dispatchEvent("error", "Не удалось запустить поиск Wi-Fi (код " + errorCode + ")", "");
                    }

                    @Override
                    public void onStopDiscoveryFailed(String serviceType, int errorCode) {
                        discoveryRunning.set(false);
                    }
                };
                nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, discoveryListener);
            } catch (Throwable t) {
                discoveryRunning.set(false);
                dispatchEvent("error", "Ошибка поиска Wi-Fi: " + safeMsg(t), "");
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
            try {
                JSONObject hello = new JSONObject(ownDeviceJson);
                hello.put("type", "hello");
                String localIp = getLocalIp();
                if (!localIp.isEmpty()) hello.put("ip", localIp);
                if (serverPort > 0) hello.put("port", serverPort);

                socket = new Socket();
                socket.connect(new InetSocketAddress(cleanIp, targetPort), CONNECT_TIMEOUT_MS);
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
                        if (peer.has("deviceId") || peer.has("assistantName")) {
                            dispatchEvent("peer_found", peer.toString(), cleanIp);
                            dispatchEvent("status", "Подключено к " + cleanIp + ":" + targetPort, cleanIp);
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
                dispatchEvent("peer_found", fallback.toString(), cleanIp);
            } catch (Throwable t) {
                dispatchEvent("error", "Не удалось подключиться к " + cleanIp + ":" + targetPort + " — " + safeMsg(t), cleanIp);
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
        executor.execute(() -> {
            Socket socket = null;
            try {
                socket = new Socket();
                socket.connect(new InetSocketAddress(cleanIp, port), CONNECT_TIMEOUT_MS);
                socket.setSoTimeout(READ_TIMEOUT_MS);
                BufferedWriter writer = new BufferedWriter(new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8));
                writer.write(line);
                writer.write('\n');
                writer.flush();

                BufferedReader reader = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
                reader.readLine();
            } catch (Throwable t) {
                dispatchEvent("error", "Ошибка отправки по Wi-Fi (" + cleanIp + "): " + safeMsg(t), cleanIp);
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
            dispatchEvent("file_send_start", meta.toString(), target.ip);

            socket = new Socket();
            socket.connect(new InetSocketAddress(target.ip, target.port), CONNECT_TIMEOUT_MS);
            socket.setSoTimeout(STREAM_IO_TIMEOUT_MS);

            OutputStream rawOut = socket.getOutputStream();
            BufferedOutputStream out = new BufferedOutputStream(rawOut, STREAM_BUFFER_BYTES);
            String header = FILE_STREAM_MAGIC + "\n" + meta.toString() + "\n";
            out.write(header.getBytes(StandardCharsets.UTF_8));
            out.flush();

            try (InputStream in = resolver.openInputStream(uri)) {
                if (in == null) {
                    throw new IllegalStateException("Не удалось открыть выбранный файл");
                }
                byte[] buffer = new byte[STREAM_BUFFER_BYTES];
                long lastEmit = 0L;
                int read;
                while ((read = in.read(buffer)) != -1) {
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

            try {
                socket.shutdownOutput();
            } catch (Throwable ignored) {
            }

            // Ждём короткое подтверждение от получателя.
            try {
                String ack = readRawLineUtf8(socket.getInputStream(), 4096);
                if (ack != null && ack.contains("\"error\"")) {
                    throw new IllegalStateException("Получатель отклонил файл");
                }
            } catch (Throwable ignored) {
            }

            emitFileProgress(transferId, "send", transferred, totalSize >= 0 ? totalSize : transferred, "done", null, target.ip);
            meta.put("size", totalSize >= 0 ? totalSize : transferred);
            dispatchEvent("file_sent", meta.toString(), target.ip);
        } catch (Throwable t) {
            String err = "Ошибка отправки файла: " + safeMsg(t);
            emitFileProgress(transferId, "send", transferred, totalSize, "error", err, target.ip);
            dispatchEvent("error", err, target.ip);
        } finally {
            closeQuietly(socket);
        }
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
        Activity activity = activityRef.get();
        if (activity == null) return null;
        try {
            File extDir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (extDir != null) {
                File out = new File(extDir, "AlexMOB");
                if (out.exists() || out.mkdirs()) {
                    return out;
                }
            }
        } catch (Throwable ignored) {
        }
        try {
            File internal = new File(activity.getFilesDir(), "received-files");
            if (internal.exists() || internal.mkdirs()) {
                return internal;
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    @JavascriptInterface
    public void stop() {
        serverRunning.set(false);
        stopDiscoveryOnly();
        unregisterNsdService();
        stopServerSocketOnly();
        releaseMulticastLock();
    }

    public void release() {
        stop();
        try {
            executor.shutdownNow();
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
            }
            // Важно: читаем первую строку напрямую из сырого InputStream без BufferedReader,
            // чтобы не "съесть" первые бинарные байты файла при потоковой передаче ALEXFILE.
            InputStream rawIn = socket.getInputStream();
            String firstLine = readRawLineUtf8(rawIn, MAX_LINE_BYTES);
            if (firstLine == null || firstLine.trim().isEmpty()) {
                return;
            }
            String trimmed = firstLine.trim();

            if (FILE_STREAM_MAGIC.equals(trimmed)) {
                socket.setSoTimeout(STREAM_IO_TIMEOUT_MS);
                handleIncomingFileStream(socket, rawIn, remoteIp);
                return;
            }

            String response = "{\"ok\":true}\n";
            try {
                JSONObject obj = new JSONObject(trimmed);
                String type = obj.optString("type", "");
                if ("hello".equals(type)) {
                    if (!obj.has("ip") || obj.optString("ip", "").isEmpty()) {
                        obj.put("ip", remoteIp);
                    }
                    dispatchEvent("peer_found", obj.toString(), remoteIp);
                    JSONObject reply = new JSONObject(ownDeviceJson);
                    String myIp = getLocalIp();
                    if (!myIp.isEmpty()) reply.put("ip", myIp);
                    if (serverPort > 0) reply.put("port", serverPort);
                    reply.put("ok", true);
                    response = reply.toString() + "\n";
                } else {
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

            File finalFile = allocateUniqueFile(dir, safeName);
            partFile = new File(finalFile.getParentFile(), finalFile.getName() + ".part");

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

            byte[] buffer = new byte[STREAM_BUFFER_BYTES];
            long lastEmit = 0L;
            try (FileOutputStream fos = new FileOutputStream(partFile)) {
                while (expectedSize < 0 || received < expectedSize) {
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
