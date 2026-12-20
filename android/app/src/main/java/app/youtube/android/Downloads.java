package app.youtube.android;

import android.content.Context;
import android.net.Uri;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Songs saved on the phone for listening offline. The page finds the sound's address (the same lookup that plays it) and passes it here with the
 * song's details; the file is fetched in bounded pieces (YouTube's servers refuse open-ended requests and slow down long ones), saved with its cover
 * and details next to it, and then served back to the player from the app's own address so it plays, and seeks, without a connection.
 */
final class Downloads {
    interface Report { void state(JSONObject s); }

    private static final long PIECE = 1024 * 1024;
    private static final String TV_UA = "Mozilla/5.0 (DirectFB; Linux x86_64) Cobalt/4.13031-qa (unlike Gecko) Starboard/1";
    private final File dir;
    private final Report report;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Map<String, Integer> active = new ConcurrentHashMap<>();   // id -> percent
    private final Map<String, Boolean> cancelled = new ConcurrentHashMap<>();

    Downloads(Context c, Report r) { dir = new File(c.getFilesDir(), "music"); dir.mkdirs(); report = r; }

    static boolean okId(String id) { return id != null && id.matches("[\\w-]{11}"); }

    private void say(String id, String state, int pct, String detail) {
        try { JSONObject o = new JSONObject(); o.put("id", id); o.put("state", state); if (pct >= 0) o.put("pct", pct); if (detail != null) o.put("detail", detail); report.state(o); } catch (Exception ignored) { }
    }

    /** The saved sound file for a song, or null. */
    File file(String id) {
        if (!okId(id)) return null;
        for (String ext : new String[] { "m4a", "webm" }) { File f = new File(dir, id + "." + ext); if (f.isFile()) return f; }
        return null;
    }

    void start(final String id, final String url, final String metaJson) {
        if (!okId(id) || url == null) { say(id, "error", -1, "Bad song."); return; }
        Uri u = Uri.parse(url);
        if (!Hosts.https(url, ".googlevideo.com")) { say(id, "error", -1, "Not a YouTube address."); return; }
        if (file(id) != null) { say(id, "done", 100, null); return; }
        if (active.containsKey(id)) return;
        active.put(id, 0); cancelled.remove(id);
        say(id, "queued", 0, null);
        worker.execute(() -> run(id, u, metaJson));
    }

    void cancel(String id) { if (active.containsKey(id)) cancelled.put(id, true); }

    private void run(String id, Uri u, String metaJson) {
        File part = new File(dir, id + ".part");
        try {
            boolean tv = "tv".equals(u.getQueryParameter("yt_ua"));
            Uri.Builder nb = u.buildUpon().clearQuery();
            for (String name : u.getQueryParameterNames()) { if (!name.equals("yt_ua")) for (String val : u.getQueryParameters(name)) nb.appendQueryParameter(name, val); }
            String target = nb.build().toString(), ua = tv ? TV_UA : "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
            String mime = u.getQueryParameter("mime"); String ext = mime != null && mime.contains("webm") ? "webm" : "m4a";
            long total = -1; try { total = Long.parseLong(u.getQueryParameter("clen")); } catch (Exception ignored) { }
            long got = 0; int last = -1;
            try (OutputStream out = new FileOutputStream(part)) {
                while (total < 0 || got < total) {
                    if (cancelled.containsKey(id)) throw new InterruptedException("cancelled");
                    long b = total > 0 ? Math.min(got + PIECE - 1, total - 1) : got + PIECE - 1;
                    long[] info = { total };
                    byte[] piece = null;
                    for (int t = 0; t < 4 && piece == null; t++) { piece = fetch(target, ua, got, b, info); if (piece == null) Thread.sleep(800L * (t + 1)); }
                    if (piece == null) throw new Exception("The download stopped (the server refused a piece). Try again.");
                    if (total < 0) total = info[0];
                    out.write(piece); got += piece.length;
                    if (total > 0) { int pct = (int) (got * 100 / total); active.put(id, pct); if (pct != last && pct % 5 == 0) { last = pct; say(id, "downloading", pct, null); } }
                    if (total < 0 && piece.length < PIECE) break;
                }
            }
            File done = new File(dir, id + "." + ext);
            if (!part.renameTo(done)) throw new Exception("Could not save the file.");
            JSONObject meta = metaJson != null && !metaJson.isEmpty() ? new JSONObject(metaJson) : new JSONObject();
            meta.put("id", id); meta.put("file", done.getName()); meta.put("size", done.length()); meta.put("at", System.currentTimeMillis()); meta.put("mime", mime == null ? "audio/mp4" : mime);
            String thumb = meta.optString("thumb", "");
            if (Hosts.https(thumb, ".ytimg.com", ".ggpht.com", ".googleusercontent.com")) { try { byte[] img = fetch(thumb, ua, -1, -1, new long[] { -1 }); if (img != null) { try (OutputStream o = new FileOutputStream(new File(dir, id + ".jpg"))) { o.write(img); } meta.put("cover", "/offline/" + id + ".jpg"); } } catch (Exception ignored) { } }
            try (OutputStream o = new FileOutputStream(new File(dir, id + ".json"))) { o.write(meta.toString().getBytes(StandardCharsets.UTF_8)); }
            active.remove(id);
            say(id, "done", 100, null);
        } catch (Throwable t) {
            part.delete(); active.remove(id);
            boolean c = cancelled.remove(id) != null;
            say(id, c ? "cancelled" : "error", -1, c ? null : String.valueOf(t.getMessage()));
        }
    }

    /** A bounded piece of a file (a = -1 means the whole thing, for small files such as covers). */
    static byte[] fetch(String url, String ua, long a, long b, long[] info) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(20000); c.setReadTimeout(40000);
            if (a >= 0) c.setRequestProperty("Range", "bytes=" + a + "-" + b);
            c.setRequestProperty("User-Agent", ua);
            int code = c.getResponseCode();
            if (code != 206 && code != 200) return null;
            String cr = c.getHeaderField("Content-Range");
            if (cr != null && cr.contains("/")) { try { info[0] = Long.parseLong(cr.substring(cr.indexOf('/') + 1).trim()); } catch (NumberFormatException ignored) { } }
            java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream(64 * 1024);
            try (InputStream in = c.getInputStream()) { byte[] buf = new byte[32768]; int n; while ((n = in.read(buf)) > 0) bo.write(buf, 0, n); }
            byte[] out = bo.toByteArray(); return out.length == 0 ? null : out;
        } catch (Throwable t) { return null; } finally { if (c != null) c.disconnect(); }
    }

    /** Everything saved, newest first, plus what is downloading right now. */
    String list() {
        JSONArray arr = new JSONArray();
        File[] l = dir.listFiles((d, n) -> n.endsWith(".json"));
        if (l != null) {
            java.util.Arrays.sort(l, (x, y) -> Long.compare(y.lastModified(), x.lastModified()));
            for (File f : l) {
                try {
                    String id = f.getName().replace(".json", "");
                    if (file(id) == null) continue;
                    byte[] b = java.nio.file.Files.readAllBytes(f.toPath());
                    arr.put(new JSONObject(new String(b, StandardCharsets.UTF_8)));
                } catch (Exception ignored) { }
            }
        }
        JSONObject o = new JSONObject();
        try { o.put("items", arr); JSONObject a = new JSONObject(); for (Map.Entry<String, Integer> e : active.entrySet()) a.put(e.getKey(), e.getValue()); o.put("active", a); o.put("bytes", used()); } catch (Exception ignored) { }
        return o.toString();
    }

    long used() { long n = 0; File[] l = dir.listFiles(); if (l != null) for (File f : l) n += f.length(); return n; }

    boolean remove(String id) {
        if (!okId(id)) return false;
        cancel(id);
        boolean any = false;
        for (String ext : new String[] { "m4a", "webm", "json", "jpg", "part" }) { File f = new File(dir, id + "." + ext); if (f.exists()) any |= f.delete(); }
        return any;
    }

    /** A saved file asked for by the player (/offline/<id>.m4a or the cover /offline/<id>.jpg). */
    File served(String name) {
        if (name == null || !name.matches("[\\w-]{11}\\.(m4a|webm|jpg)")) return null;
        File f = new File(dir, name); return f.isFile() ? f : null;
    }
}
