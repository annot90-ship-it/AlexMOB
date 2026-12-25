package com.alexmob.assistant;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ApplicationInfo;
import android.content.pm.ResolveInfo;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Нативный мост для чтения списка реально установленных программ на телефоне (для выбора VPN).
 */
public class AlexNativeAppsBridge {
    private static final String[] VPN_HINTS = {
            "vpn", "wireguard", "outline", "amnezia", "v2ray", "xray",
            "shadowsocks", "warp", "openvpn", "proton", "adguard",
            "psiphon", "nekobox", "happ", "hidemy", "tunnel", "proxy", "hitvpn"
    };

    private final Context appContext;

    public AlexNativeAppsBridge(Context context) {
        this.appContext = context.getApplicationContext();
    }

    @JavascriptInterface
    public boolean isAvailable() {
        return true;
    }

    @JavascriptInterface
    public String listInstalledApps() {
        try {
            PackageManager pm = appContext.getPackageManager();
            Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
            mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);

            List<ResolveInfo> resolved = pm.queryIntentActivities(mainIntent, 0);
            List<AppEntry> entries = new ArrayList<>();
            List<String> seen = new ArrayList<>();

            for (ResolveInfo info : resolved) {
                if (info.activityInfo == null) continue;
                String pkg = info.activityInfo.packageName;
                if (pkg == null || seen.contains(pkg)) continue;
                seen.add(pkg);

                CharSequence rawLabel = info.loadLabel(pm);
                String label = rawLabel != null ? rawLabel.toString().trim() : pkg;
                if (label.isEmpty()) label = pkg;

                boolean vpnHint = matchesVpnHint(label, pkg);
                entries.add(new AppEntry(pkg, label, vpnHint));
            }

            Collections.sort(entries, (a, b) -> {
                if (a.vpnHint != b.vpnHint) return a.vpnHint ? -1 : 1;
                return a.label.compareToIgnoreCase(b.label);
            });

            JSONArray arr = new JSONArray();
            for (AppEntry e : entries) {
                JSONObject obj = new JSONObject();
                obj.put("packageName", e.packageName);
                obj.put("label", e.label);
                obj.put("isVpnHint", e.vpnHint);
                arr.put(obj);
            }
            return arr.toString();
        } catch (Throwable t) {
            return "[]";
        }
    }

    @JavascriptInterface
    public boolean launchApp(String packageName) {
        if (packageName == null || packageName.trim().isEmpty()) return false;
        try {
            Intent launch = appContext.getPackageManager().getLaunchIntentForPackage(packageName.trim());
            if (launch == null) return false;
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            appContext.startActivity(launch);
            if (!packageName.trim().equals(appContext.getPackageName())) {
                String targetPackage = packageName.trim().toLowerCase(java.util.Locale.ROOT);
                boolean shortVideoApp = targetPackage.contains("tiktok")
                        || targetPackage.contains("musically")
                        || targetPackage.contains("trill")
                        || targetPackage.contains("youtube");
                if (isMemoryHeavyApp(targetPackage)) {
                    AlexNativeLlmBridge.unloadActiveModel();
                }
                if (shortVideoApp) {
                    AlexWakeWordService.enterAppLaunchCooldown();
                }
                android.app.ActivityManager manager =
                        (android.app.ActivityManager) appContext.getSystemService(Context.ACTIVITY_SERVICE);
                if (manager != null) {
                    for (android.app.ActivityManager.AppTask task : manager.getAppTasks()) {
                        task.finishAndRemoveTask();
                    }
                }
            }
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    private boolean isMemoryHeavyApp(String packageName) {
        String haystack = packageName == null ? "" : packageName.toLowerCase(java.util.Locale.ROOT);
        try {
            PackageManager pm = appContext.getPackageManager();
            ApplicationInfo info = pm.getApplicationInfo(packageName, 0);
            if (info.category == ApplicationInfo.CATEGORY_GAME) return true;
            CharSequence label = pm.getApplicationLabel(info);
            if (label != null) {
                haystack += " " + label.toString().toLowerCase(java.util.Locale.ROOT);
            }
        } catch (Throwable ignored) {
        }

        String[] hints = {
                "browser", "chrome", "firefox", "opera", "brave", "edge", "yandex",
                "maps", "navigation", "navigator", "waze", "2gis", "camera", "камера",
                "video", "player", "видео", "плеер", "netflix", "vlc", "mxplayer",
                "twitch", "game", "игр", "telegram", "whatsapp", "messenger", "signal",
                "viber", "discord", "skype", "teams", "wechat", "line", "imo",
                "tiktok", "musically", "trill", "youtube"
        };
        for (String hint : hints) {
            if (haystack.contains(hint)) return true;
        }
        return false;
    }

    private boolean matchesVpnHint(String label, String pkg) {
        String hay = (label + " " + pkg).toLowerCase();
        for (String hint : VPN_HINTS) {
            if (hay.contains(hint)) return true;
        }
        return false;
    }

    private static class AppEntry {
        final String packageName;
        final String label;
        final boolean vpnHint;

        AppEntry(String packageName, String label, boolean vpnHint) {
            this.packageName = packageName;
            this.label = label;
            this.vpnHint = vpnHint;
        }
    }
}
