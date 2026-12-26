package app.youtube.android;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.BitSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Keeps the part of a video file that has been fetched on disk, and keeps fetching ahead of where the player is reading (up to about three minutes),
 * so a slow moment on the network never reaches the player. WebView itself only buffers about forty seconds. Pieces already on disk answer a
 * jump back at once. The files live in the cache folder and are removed when the app starts and when newer videos push them out.
 */
final class MediaCache {
    static final int BLOCK = 256 * 1024;
    /** How far to read ahead, in seconds of video (the page lowers it in data-saver and power-saver modes). */
    static volatile int aheadSecondsSetting = 180;
    private static final long AHEAD_MAX = 160L * 1024 * 1024, FILE_MAX = 300L * 1024 * 1024;
    private static final Map<String, MediaCache> all = new LinkedHashMap<>(8, 0.75f, true);

    final String key, url, ua;
    final long total;
    final double bps;                       // bytes per second of video, to turn bytes into seconds
    private final File file;
    private final RandomAccessFile raf;
    private final BitSet have = new BitSet();
    private final Object lock = new Object();
    private volatile long readPos = 0;
    private volatile boolean dead = false;
    private volatile long lastRead = System.currentTimeMillis();
    private long stored = 0;
    private int prefetchFails = 0;
    private Thread worker;

    static synchronized MediaCache get(File dir, String key, String url, String ua, long total, double durationSec) throws IOException {
        MediaCache c = all.get(key);
        if (c != null && !c.dead) return c;
        dir.mkdirs();
        c = new MediaCache(dir, key, url, ua, total, durationSec);
        all.put(key, c);
        Iterator<Map.Entry<String, MediaCache>> it = all.entrySet().iterator();
        List<MediaCache> old = new ArrayList<>();
        while (all.size() > 4 && it.hasNext()) { Map.Entry<String, MediaCache> e = it.next(); if (e.getValue() != c) { old.add(e.getValue()); it.remove(); } }
        retire(old);
        return c;
    }

    /** Closes every cache and deletes its file, which gives back the space (up to a few hundred MB). */
    static synchronized void closeAll() {
        retire(new ArrayList<>(all.values()));
        all.clear();
    }

    /** Closing waits for a piece that is on its way from the network, so it is not done on the caller's thread. */
    private static void retire(final List<MediaCache> caches) {
        if (caches.isEmpty()) return;
        for (MediaCache c : caches) c.dead = true;
        new Thread(() -> { for (MediaCache c : caches) c.close(); }, "media-close").start();
    }

    static void clearFolder(File dir) { File[] l = dir.listFiles(); if (l != null) for (File f : l) f.delete(); }

    /** Seconds of video on disk, in one piece, from where the player is reading (0 when this address is not cached). */
    static synchronized double aheadSeconds(String key) {
        MediaCache c = all.get(key);
        return c == null || c.dead ? 0 : c.ahead();
    }

    private MediaCache(File dir, String key, String url, String ua, long total, double durationSec) throws IOException {
        this.key = key; this.url = url; this.ua = ua; this.total = total;
        this.bps = durationSec > 1 ? Math.max(32768, total / durationSec) : 1024 * 1024;
        this.file = new File(dir, Integer.toHexString(key.hashCode()) + "-" + System.nanoTime() + ".bin");
        this.raf = new RandomAccessFile(file, "rw");
    }

    void close() {
        dead = true;
        synchronized (lock) { try { raf.close(); } catch (IOException ignored) { } file.delete(); lock.notifyAll(); }
    }

    private int blockCount() { return (int) ((total + BLOCK - 1) / BLOCK); }

    double ahead() {
        long pos = readPos;
        int b = (int) (pos / BLOCK), n = blockCount(), e;
        synchronized (have) { e = have.nextClearBit(b); }
        long endByte = Math.min(total, (long) e * BLOCK);
        return Math.max(0, (endByte - pos) / bps);
    }

    /** One piece of the file from the network. */
    private static byte[] fetch(String url, String ua, long a, long b) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(15000); c.setReadTimeout(30000);
            c.setRequestProperty("Range", "bytes=" + a + "-" + b);
            c.setRequestProperty("User-Agent", ua);
            int code = c.getResponseCode();
            if (code != 206 && code != 200) { android.util.Log.d("YTmedia", "upstream " + code + " for " + a + "-" + b); return null; }
            java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream((int) Math.min(4L * BLOCK, b - a + 1));
            try (InputStream in = c.getInputStream()) { byte[] buf = new byte[32768]; int n; while ((n = in.read(buf)) > 0) bo.write(buf, 0, n); }
            byte[] out = bo.toByteArray();
            return out.length == 0 ? null : out;
        } catch (Throwable t) { return null; }
        finally { if (c != null) c.disconnect(); }
    }

    /** Fetches blocks [first, first+count) that are missing (the caller holds the lock). */
    private boolean fill(int first, int count) throws IOException {
        long a = (long) first * BLOCK, b = Math.min(total, a + (long) count * BLOCK) - 1;
        return store(first, count, fetch(url, ua, a, b));
    }

    /** Writes what arrived for blocks [first, first+count) and marks the whole ones (the caller holds the lock). */
    private boolean store(int first, int count, byte[] d) throws IOException {
        if (d == null) return false;
        long a = (long) first * BLOCK;
        raf.seek(a); raf.write(d);
        long end = a + d.length;
        for (int i = first; i < first + count && i < blockCount(); i++) { long be = Math.min(total, (long) (i + 1) * BLOCK); if (be <= end && !have.get(i)) { synchronized (have) { have.set(i); } stored += be - (long) i * BLOCK; } }
        return have.get(first);   // a refusal, or an answer too short to fill even the first block, is a failure
    }

    private boolean firstFetch = true;
    private int comingFrom = 0, comingTo = 0;   // the blocks the read-ahead is fetching right now (guarded by lock)

    /** Reads up to len bytes at pos (at most to the end of the block); fetches what is missing. */
    int read(long pos, byte[] out, int off, int len) throws IOException {
        if (pos >= total) return -1;
        readPos = pos; lastRead = System.currentTimeMillis();
        int blk = (int) (pos / BLOCK);
        synchronized (lock) {
            // the read-ahead is already bringing this block: wait for it rather than asking the server twice
            for (int waited = 0; !dead && !have.get(blk) && blk >= comingFrom && blk < comingTo && waited < 60; waited++) {
                try { lock.wait(500); } catch (InterruptedException e) { throw new java.io.InterruptedIOException(); }
            }
            if (dead) throw new IOException("closed");
            for (int tries = 0; !have.get(blk); tries++) {
                int run = 1; if (!firstFetch) { while (run < 4 && !have.get(blk + run) && blk + run < blockCount()) run++; } else run = 2;
                firstFetch = false;
                if (!fill(blk, run) && !fill(blk, 1)) { if (tries >= 2) throw new IOException("media piece at " + pos + " failed"); }
            }
            long blockEnd = Math.min(total, (long) (blk + 1) * BLOCK);
            int n = (int) Math.min(len, blockEnd - pos);
            raf.seek(pos);
            int got = raf.read(out, off, n);
            startWorker();
            return got;
        }
    }

    private void startWorker() {
        if (worker != null) return;
        worker = new Thread(() -> {
            while (!dead) {
                try {
                    long aheadBytes = Math.max(1024L * 1024, Math.min(AHEAD_MAX, (long) (aheadSecondsSetting * bps)));
                    if (System.currentTimeMillis() - lastRead > 120000) { synchronized (lock) { worker = null; } return; }   // nobody is reading (paused or closed): stop, the next read starts it again
                    long pos = readPos, limit = Math.min(total, pos + aheadBytes);
                    int b = (int) (pos / BLOCK), lastB = (int) ((limit + BLOCK - 1) / BLOCK);
                    boolean did = false;
                    int m, run = 1;
                    synchronized (lock) {
                        if (dead) return;
                        m = have.nextClearBit(b);
                        if (m >= lastB || m >= blockCount() || stored >= FILE_MAX) m = -1;
                        else {
                            while (run < 4 && m + run < blockCount() && !have.get(m + run)) run++;
                            comingFrom = m; comingTo = m + run;
                        }
                    }
                    if (m >= 0) {   // fetched without the lock: what is already on disk can be read meanwhile
                        long a = (long) m * BLOCK, z = Math.min(total, a + (long) run * BLOCK) - 1;
                        byte[] d = fetch(url, ua, a, z);
                        synchronized (lock) {
                            comingFrom = comingTo = 0;
                            lock.notifyAll();
                            if (dead) return;
                            if (store(m, run, d)) { did = true; prefetchFails = 0; } else prefetchFails++;
                        }
                    }
                    if (prefetchFails >= 4) { Thread.sleep(20000); prefetchFails = 2; }   // refused too often (YouTube may not like being read this far ahead): back off
                    else Thread.sleep(did ? 15 : 400);
                } catch (InterruptedException e) { return; } catch (Throwable t) { try { Thread.sleep(2000); } catch (InterruptedException e) { return; } }
            }
        }, "media-ahead");
        worker.setDaemon(true);
        worker.start();
    }

    /** The bytes [start, stop] of the file as a stream, read through the cache. */
    InputStream stream(final long start, final long stop) {
        return new InputStream() {
            long p = start;
            @Override public int read() throws IOException { byte[] one = new byte[1]; int n = read(one, 0, 1); return n < 0 ? -1 : one[0] & 0xff; }
            @Override public int read(byte[] b, int o, int l) throws IOException {
                if (p > stop) return -1;
                int n;
                try { n = MediaCache.this.read(p, b, o, (int) Math.min(l, stop - p + 1)); } catch (IOException e) { android.util.Log.d("YTmedia", "read failed at " + p + ": " + e); throw e; }
                if (n > 0) p += n;
                return n;
            }
            @Override public long skip(long n) { if (n <= 0) return 0; long k = Math.min(n, stop + 1 - p); p += k; return k; }
            @Override public int available() { return 0; }
        };
    }
}
