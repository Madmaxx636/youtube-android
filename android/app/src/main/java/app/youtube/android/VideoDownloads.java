package app.youtube.android;

import android.content.Context;
import android.net.Uri;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Videos saved on the phone, to watch without a connection. Picture and sound are kept as the two files YouTube sends them as
 * (&lt;id&gt;.v.* and &lt;id&gt;.a.*), and the player plays them together, as it does online. Songs are saved by {@link Downloads}.
 */
final class VideoDownloads {
    private static final long PIECE = 1024 * 1024;
    private static final String TV_UA = "Mozilla/5.0 (DirectFB; Linux x86_64) Cobalt/4.13031-qa (unlike Gecko) Starboard/1";
    private static final String UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
    private final File dir;
    private final Downloads.Report report;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Map<String, Integer> active = new ConcurrentHashMap<>();   // id -> percent
    private final Map<String, Boolean> cancelled = new ConcurrentHashMap<>();

    VideoDownloads(Context c, Downloads.Report r) { dir = new File(c.getFilesDir(), "videos"); dir.mkdirs(); report = r; }

    private void say(String id, String state, int pct, String detail) {
        try {
            JSONObject o = new JSONObject();
            o.put("id", id); o.put("state", state);
            if (pct >= 0) o.put("pct", pct);
            if (detail != null) o.put("detail", detail);
            report.state(o);
        } catch (Exception ignored) { }
    }

    /** Only YouTube's own media files can be saved (not live streams, which have no end). */
    private static boolean media(String url) {
        if (url == null || url.isEmpty()) return false;
        Uri u = Uri.parse(url);
        return Hosts.https(url, ".googlevideo.com") && "/videoplayback".equals(u.getPath());
    }

    /** The details of a finished video, or null. */
    private JSONObject saved(String id) {
        try {
            JSONObject m = new JSONObject(new String(java.nio.file.Files.readAllBytes(new File(dir, id + ".json").toPath()), StandardCharsets.UTF_8));
            return new File(dir, m.getString("video")).isFile() ? m : null;
        } catch (Exception e) { return null; }
    }

    void start(final String id, final String video, final String audio, final String metaJson) {
        if (!Downloads.okId(id) || !media(video) || (audio != null && !audio.isEmpty() && !media(audio))) { say(id, "error", -1, "This video cannot be saved."); return; }
        if (saved(id) != null) { say(id, "done", 100, null); return; }
        if (active.containsKey(id)) return;
        active.put(id, 0); cancelled.remove(id);
        say(id, "queued", 0, null);
        worker.execute(() -> run(id, video, audio, metaJson));
    }

    void cancel(String id) { if (active.containsKey(id)) cancelled.put(id, true); }

    private static long length(String url) {
        try { return Long.parseLong(Uri.parse(url).getQueryParameter("clen")); } catch (Exception e) { return -1; }
    }

    private void run(String id, String video, String audio, String metaJson) {
        try {
            if (cancelled.containsKey(id)) throw new InterruptedException("cancelled");
            boolean both = audio != null && !audio.isEmpty();
            long vLen = length(video), aLen = both ? length(audio) : 0;
            // progress is by size when both sizes are known, otherwise the picture counts for most of it
            int share = vLen > 0 && aLen >= 0 ? (int) (vLen * 100 / Math.max(1, vLen + aLen)) : both ? 85 : 100;
            String vName = id + ".v." + ext(video, "mp4"), aName = both ? id + ".a." + ext(audio, "m4a") : "";
            fetchFile(id, video, new File(dir, vName), 0, share);
            if (both) fetchFile(id, audio, new File(dir, aName), share, 100);
            JSONObject meta = metaJson != null && !metaJson.isEmpty() ? new JSONObject(metaJson) : new JSONObject();
            meta.put("id", id); meta.put("video", vName); meta.put("audio", aName);
            meta.put("size", new File(dir, vName).length() + (both ? new File(dir, aName).length() : 0));
            meta.put("at", System.currentTimeMillis());
            String thumb = meta.optString("thumb", "");
            if (Hosts.https(thumb, ".ytimg.com", ".ggpht.com", ".googleusercontent.com")) {
                try {
                    byte[] img = Downloads.fetch(thumb, UA, -1, -1, new long[] { -1 });
                    if (img != null) try (OutputStream o = new FileOutputStream(new File(dir, id + ".jpg"))) { o.write(img); }
                } catch (Exception ignored) { }
            }
            try (OutputStream o = new FileOutputStream(new File(dir, id + ".json"))) { o.write(meta.toString().getBytes(StandardCharsets.UTF_8)); }
            active.remove(id);
            say(id, "done", 100, null);
        } catch (Throwable t) {
            active.remove(id);
            delete(id);
            boolean c = cancelled.remove(id) != null;
            say(id, c ? "cancelled" : "error", -1, c ? null : String.valueOf(t.getMessage()));
        }
    }

    private static String ext(String url, String normal) {
        String mime = Uri.parse(url).getQueryParameter("mime");
        return mime != null && mime.contains("webm") ? "webm" : normal;
    }

    /** One file, fetched in bounded pieces (YouTube refuses open-ended requests); progress runs from {@code from} to {@code to} percent. */
    private void fetchFile(String id, String url, File out, int from, int to) throws Exception {
        Uri u = Uri.parse(url);
        boolean tv = "tv".equals(u.getQueryParameter("yt_ua"));
        Uri.Builder nb = u.buildUpon().clearQuery();
        for (String name : u.getQueryParameterNames()) {
            if (!name.equals("yt_ua")) for (String val : u.getQueryParameters(name)) nb.appendQueryParameter(name, val);
        }
        String target = nb.build().toString(), ua = tv ? TV_UA : UA;
        long total = length(url), got = 0;
        int last = -1;
        try (OutputStream o = new FileOutputStream(out)) {
            while (total < 0 || got < total) {
                if (cancelled.containsKey(id)) throw new InterruptedException("cancelled");
                long end = total > 0 ? Math.min(got + PIECE - 1, total - 1) : got + PIECE - 1;
                long[] info = { total };
                byte[] piece = null;
                for (int t = 0; t < 4 && piece == null; t++) {
                    piece = Downloads.fetch(target, ua, got, end, info);
                    if (piece == null) Thread.sleep(800L * (t + 1));
                }
                if (piece == null) throw new Exception("The download stopped (the server refused a piece). Try again.");
                if (total < 0) total = info[0];
                o.write(piece);
                got += piece.length;
                if (total > 0) {
                    int pct = from + (int) (got * (to - from) / total);
                    active.put(id, pct);
                    if (pct >= last + 3) { last = pct; say(id, "downloading", pct, null); }
                }
                if (total < 0 && piece.length < PIECE) break;
            }
        }
    }

    /** Everything saved, newest first, plus what is downloading right now. */
    String list() {
        JSONObject o = new JSONObject();
        try {
            JSONArray arr = new JSONArray();
            File[] l = dir.listFiles((d, n) -> n.endsWith(".json"));
            if (l != null) {
                java.util.Arrays.sort(l, (x, y) -> Long.compare(y.lastModified(), x.lastModified()));
                for (File f : l) { JSONObject m = saved(f.getName().replace(".json", "")); if (m != null) arr.put(m); }
            }
            JSONObject a = new JSONObject();
            for (Map.Entry<String, Integer> e : active.entrySet()) a.put(e.getKey(), e.getValue());
            o.put("items", arr); o.put("active", a);
        } catch (Exception ignored) { }
        return o.toString();
    }

    private boolean delete(String id) {
        File[] l = dir.listFiles((d, n) -> n.startsWith(id + "."));
        boolean any = false;
        if (l != null) for (File f : l) any |= f.delete();
        return any;
    }

    boolean remove(String id) {
        if (!Downloads.okId(id)) return false;
        cancel(id);
        return delete(id);
    }

    /** A saved file asked for by the player (/offline/video/&lt;id&gt;.v.mp4 and so on). */
    File served(String name) {
        if (name == null || !name.matches("[\\w-]{11}\\.(v\\.(mp4|webm)|a\\.(m4a|webm)|jpg)")) return null;
        File f = new File(dir, name);
        return f.isFile() ? f : null;
    }
}
