package com.alexmob.assistant;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.StatFs;
import android.webkit.JavascriptInterface;

import androidx.core.content.FileProvider;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Нативный Android-мост для безопасной передачи обезличенной общей библиотеки знаний
 * через системное меню «Поделиться» (Telegram, Google Диск, Сохранить в файлы и т.д.).
 * Личная память владельца сюда никогда не передаётся.
 */
public class AlexNativeLibraryBridge {
    private final Activity activity;

    public AlexNativeLibraryBridge(Activity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
    public boolean isAvailable() {
        return true;
    }

    @JavascriptInterface
    public boolean shareLibraryJson(String rawFileName, String jsonContent) {
        if (jsonContent == null || jsonContent.isEmpty()) return false;
        try {
            String safeName = sanitizeFileName(rawFileName);
            File shareDir = new File(activity.getCacheDir(), "shared-libraries");
            if (!shareDir.exists() && !shareDir.mkdirs()) {
                return false;
            }
            File outFile = new File(shareDir, safeName);
            try (FileOutputStream fos = new FileOutputStream(outFile)) {
                fos.write(jsonContent.getBytes(StandardCharsets.UTF_8));
                fos.flush();
            }

            String authority = activity.getPackageName() + ".fileprovider";
            Uri uri = FileProvider.getUriForFile(activity, authority, outFile);

            Intent shareIntent = new Intent(Intent.ACTION_SEND);
            shareIntent.setType("application/json");
            shareIntent.putExtra(Intent.EXTRA_STREAM, uri);
            shareIntent.putExtra(Intent.EXTRA_SUBJECT, "Общая библиотека знаний «Алекс»");
            shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

            Intent chooser = Intent.createChooser(shareIntent, "Передать общую библиотеку");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.runOnUiThread(() -> {
                try {
                    activity.startActivity(chooser);
                } catch (Throwable ignored) {
                }
            });
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    @JavascriptInterface
    public String getStorageStats() {
        try {
            File filesDir = activity.getFilesDir();
            StatFs stat = new StatFs(filesDir.getAbsolutePath());
            long availableBytes = stat.getAvailableBytes();
            long totalBytes = stat.getTotalBytes();

            JSONObject obj = new JSONObject();
            obj.put("availableBytes", availableBytes);
            obj.put("totalBytes", totalBytes);
            return obj.toString();
        } catch (Throwable t) {
            return "{}";
        }
    }

    private String sanitizeFileName(String raw) {
        String base = (raw == null || raw.trim().isEmpty())
                ? "alex-public-library.alexlib.json"
                : raw.trim();
        String cleaned = base.replaceAll("[^a-zA-Z0-9._-]", "_");
        if (!cleaned.endsWith(".json")) {
            cleaned = cleaned + ".json";
        }
        return cleaned;
    }
}
