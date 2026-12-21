package app.youtube.android;

import android.content.Context;
import android.content.SharedPreferences;

import com.yausername.youtubedl_android.YoutubeDL;
import com.yausername.youtubedl_android.YoutubeDLRequest;
import com.yausername.youtubedl_android.YoutubeDLResponse;

import org.json.JSONArray;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * yt-dlp running on the phone. It finds the video and sound addresses for a video (the page gives it the same options the desktop
 * app uses) and keeps itself up to date, because YouTube changes often and a stale copy stops finding streams.
 */
final class VideoEngine {
    interface Done { void result(String out, String error); }

    private static final long UPDATE_EVERY_MS = 24L * 3600 * 1000;
    // The only options the page sends (see ytdlpStreams in backend.js and plainStream in streamcheck.js), and the one kind of address it asks about.
    private static final java.util.Set<String> PLAIN = new java.util.HashSet<>(java.util.Arrays.asList("-g", "--no-playlist"));
    private static final java.util.Set<String> WITH_VALUE = new java.util.HashSet<>(java.util.Arrays.asList("-f", "-S", "--extractor-args"));
    private static final java.util.regex.Pattern WATCH = java.util.regex.Pattern.compile("https://www\\.youtube\\.com/watch\\?v=[A-Za-z0-9_-]{11}");
    private final Context app;
    private final ExecutorService worker = Executors.newFixedThreadPool(2);
    private final ExecutorService starter = Executors.newSingleThreadExecutor();
    private volatile boolean ready = false;
    private volatile String initError = null;
    private volatile String version = "";

    private final java.io.File plugins;

    VideoEngine(Context context, java.io.File pluginsRoot) {
        app = context.getApplicationContext();
        plugins = pluginsRoot;
        // Unpacking Python takes a few seconds the first time, so it happens in the background right away.
        starter.execute(() -> {
            try {
                YoutubeDL.getInstance().init(app);
                ready = true;
                try { version = String.valueOf(YoutubeDL.getInstance().version(app)); } catch (Throwable ignored) { }
                maybeUpdate(false);
            } catch (Throwable t) {
                initError = String.valueOf(t.getMessage() != null ? t.getMessage() : t);
                AppLog.write("ERROR", "engine", "could not start: " + initError);
            }
        });
    }

    String status() {
        return ready ? "ready " + version : initError != null ? "error " + initError : "starting";
    }

    /** Runs yt-dlp with the given arguments (a JSON array of strings, the last one the address) and returns what it printed. */
    void run(String argsJson, Done done) {
        worker.execute(() -> {
            try {
                waitUntilReady();
                JSONArray a = new JSONArray(argsJson);
                if (a.length() < 1) throw new IllegalArgumentException("No address.");
                String address = a.getString(a.length() - 1);
                if (!WATCH.matcher(address).matches()) throw new IllegalArgumentException("That is not a YouTube video address.");
                YoutubeDLRequest req = new YoutubeDLRequest(address);
                // The page only ever asks for stream addresses: only the options it uses are accepted (anything else could run programs,
                // read or write files, or load other settings), and what follows an option that takes a value is that value.
                for (int i = 0; i < a.length() - 1; i++) {
                    String o = a.getString(i);
                    if (PLAIN.contains(o)) continue;
                    if (WITH_VALUE.contains(o) && i + 1 < a.length() - 1) { i++; continue; }
                    throw new IllegalArgumentException("That yt-dlp option is not allowed: " + o);
                }
                for (int i = 0; i < a.length() - 1; i++) {
                    String o = a.getString(i);
                    if (WITH_VALUE.contains(o)) { req.addOption(o, a.getString(++i)); } else req.addOption(o);
                }
                req.addOption("--no-warnings");
                // yt-dlp keeps what it worked out about a player script (the slow part) in a cache folder; without a writable one it starts over every time.
                java.io.File cache = new java.io.File(app.getNoBackupFilesDir(), "ytdlp-cache"); cache.mkdirs();
                req.addOption("--cache-dir", cache.getAbsolutePath());
                if (plugins != null) req.addOption("--plugin-dirs", plugins.getAbsolutePath());   // the plugin that lets the WebView solve the challenges
                long t0 = System.currentTimeMillis();
                YoutubeDLResponse r = YoutubeDL.getInstance().execute(req);
                android.util.Log.d("YTdlp", "run took " + (System.currentTimeMillis() - t0) + " ms, cache entries " + countFiles(cache));
                done.result(r.getOut(), null);
            } catch (Throwable t) {
                AppLog.write("WARN", "engine", "yt-dlp failed: " + t.getMessage());
                done.result(null, String.valueOf(t.getMessage() != null ? t.getMessage() : t));
            }
        });
    }

    private static int countFiles(java.io.File d) { int n = 0; java.io.File[] l = d.listFiles(); if (l != null) for (java.io.File f : l) n += f.isDirectory() ? countFiles(f) : 1; return n; }

    void update(Done done) {
        worker.execute(() -> {
            try {
                waitUntilReady();
                String r = String.valueOf(maybeUpdate(true));
                done.result(r, null);
            } catch (Throwable t) {
                done.result(null, String.valueOf(t.getMessage() != null ? t.getMessage() : t));
            }
        });
    }

    private void waitUntilReady() throws Exception {
        for (int i = 0; i < 240 && !ready; i++) {
            if (initError != null) throw new IllegalStateException("The video engine could not start: " + initError);
            Thread.sleep(250);
        }
        if (!ready) throw new IllegalStateException("The video engine is still starting. Try again in a moment.");
    }

    /** Fetches a newer yt-dlp when the last check is more than a day old (or when forced). */
    private Object maybeUpdate(boolean force) {
        SharedPreferences p = app.getSharedPreferences("engine", Context.MODE_PRIVATE);
        long last = p.getLong("lastUpdate", 0);
        if (!force && System.currentTimeMillis() - last < UPDATE_EVERY_MS) return "recent";
        try {
            YoutubeDL.UpdateStatus s = YoutubeDL.getInstance().updateYoutubeDL(app, YoutubeDL.UpdateChannel._STABLE);
            p.edit().putLong("lastUpdate", System.currentTimeMillis()).apply();
            try { version = String.valueOf(YoutubeDL.getInstance().version(app)); } catch (Throwable ignored) { }
            return s == null ? "unknown" : s.toString().toLowerCase(java.util.Locale.ROOT) + " " + version;
        } catch (Throwable t) {
            AppLog.write("WARN", "engine", "update failed: " + t.getMessage());
            return "failed: " + t.getMessage();
        }
    }
}
