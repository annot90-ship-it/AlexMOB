package com.alexmob.assistant;

import android.content.Context;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** Temporary on-device diagnostic event log. It stores technical metadata only. */
public final class AlexDiagnosticsLog {
    private static final String FILE_NAME = "alex-diagnostics.log";
    private static final long MAX_BYTES = 2L * 1024L * 1024L;
    private static boolean crashHandlerInstalled = false;

    private AlexDiagnosticsLog() {}

    public static synchronized void record(Context context, String event, String details) {
        if (context == null || event == null) return;
        try {
            String safeEvent = event.replaceAll("[^A-Za-z0-9_.-]", "_");
            String safeDetails = details == null ? "" : details.replaceAll("[^A-Za-z0-9_.,:=/ -]", "?");
            File file = new File(context.getApplicationContext().getFilesDir(), FILE_NAME);
            if (file.length() > MAX_BYTES) {
                File old = new File(file.getParentFile(), FILE_NAME + ".old");
                if (old.exists()) old.delete();
                if (!file.renameTo(old)) file.delete();
            }
            String line = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US)
                    .format(new Date()) + " event=" + safeEvent
                    + (safeDetails.isEmpty() ? "" : " " + safeDetails) + "\n";
            try (FileOutputStream output = new FileOutputStream(file, true)) {
                output.write(line.getBytes(StandardCharsets.UTF_8));
                output.flush();
            }
        } catch (Throwable ignored) {
        }
    }

    public static synchronized String read(Context context) {
        if (context == null) return "";
        File file = new File(context.getApplicationContext().getFilesDir(), FILE_NAME);
        if (!file.isFile()) return "Локальный журнал событий пока пуст.\n";
        StringBuilder result = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                new FileInputStream(file), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) result.append(line).append('\n');
        } catch (Throwable error) {
            return "Не удалось прочитать локальный журнал: " + error.getClass().getSimpleName() + "\n";
        }
        File old = new File(file.getParentFile(), FILE_NAME + ".old");
        if (old.isFile()) {
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                    new FileInputStream(old), StandardCharsets.UTF_8))) {
                String line;
                StringBuilder previous = new StringBuilder();
                while ((line = reader.readLine()) != null) previous.append(line).append('\n');
                return previous.append(result).toString();
            } catch (Throwable ignored) {
            }
        }
        return result.toString();
    }

    public static synchronized void installCrashHandler(Context context) {
        if (crashHandlerInstalled) return;
        crashHandlerInstalled = true;
        final Context app = context.getApplicationContext();
        final Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, error) -> {
            record(app, "app.uncaught_exception",
                    "thread=" + thread.getName() + " type=" + error.getClass().getSimpleName());
            if (previous != null) previous.uncaughtException(thread, error);
        });
    }
}
