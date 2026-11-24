package app.youtube.android;

import android.content.Context;

import java.io.File;
import java.io.FileOutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/**
 * The app's log file: warnings and errors from the page and from the shell, and crashes. It is kept across restarts (about 1 MB
 * at most) so a problem that closed the app can still be reported. The bug report is built from its end.
 */
final class AppLog {
    private static final long MAX = 1024 * 1024;
    private static File file;
    private static final SimpleDateFormat FMT = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US);
    static { FMT.setTimeZone(TimeZone.getTimeZone("UTC")); }

    static synchronized void init(Context c) {
        File dir = new File(c.getFilesDir(), "logs");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        file = new File(dir, "app.log");
        write("INFO", "shell", "---- started ----");
    }

    /** Hides what should not be shared: addresses of computers. */
    static String scrub(String t) {
        if (t == null) return "";
        t = t.replaceAll("\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b", "[ip]").replaceAll("([?&](?:ip|key|sig|signature|token|access_token|authorization)=)[^&\\s\"]+", "$1…");
        return t.length() > 1500 ? t.substring(0, 1500) + " …" : t;
    }

    static synchronized void write(String level, String src, String msg) {
        if (file == null) return;
        try {
            if (file.length() > MAX) {
                File old = new File(file.getPath() + ".1");
                //noinspection ResultOfMethodCallIgnored
                old.delete();
                //noinspection ResultOfMethodCallIgnored
                file.renameTo(old);
            }
            String line = FMT.format(new Date()) + " " + level + " " + src + " " + scrub(msg).replace('\n', ' ') + "\n";
            try (FileOutputStream o = new FileOutputStream(file, true)) { o.write(line.getBytes(StandardCharsets.UTF_8)); }
        } catch (Throwable ignored) { }
    }

    static synchronized void crash(String what, Throwable t) {
        java.io.StringWriter sw = new java.io.StringWriter();
        t.printStackTrace(new java.io.PrintWriter(sw));
        // a crash keeps its line breaks (a stack is unreadable on one line)
        if (file == null) return;
        try (FileOutputStream o = new FileOutputStream(file, true)) {
            o.write((FMT.format(new Date()) + " ERROR shell " + what + "\n" + scrub(sw.toString()) + "\n").getBytes(StandardCharsets.UTF_8));
        } catch (Throwable ignored) { }
    }

    /** The last part of the log, as text. */
    static synchronized String tail(int maxChars) {
        if (file == null || !file.exists()) return "(no log yet)";
        try (RandomAccessFile f = new RandomAccessFile(file, "r")) {
            long len = f.length(), from = Math.max(0, len - maxChars);
            f.seek(from);
            byte[] b = new byte[(int) (len - from)];
            f.readFully(b);
            String s = new String(b, StandardCharsets.UTF_8);
            return from > 0 ? s.substring(Math.max(0, s.indexOf('\n') + 1)) : s;
        } catch (Throwable t) { return "(could not read the log)"; }
    }
}
