package app.youtube.android;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/**
 * The app's own updater: downloads a new APK from this app's GitHub releases, checks it against the SHA-256 the release publishes,
 * and hands it to Android's installer (which always asks the user before installing). Only addresses of this app's releases are accepted.
 */
final class Updater {
    interface Report { void state(JSONObject s); }

    static final String PREFIX = "https://github.com/Madmaxx636/youtube-android/releases/download/";
    private static final String ACTION = "app.youtube.android.UPDATE_RESULT";
    private final Context act;
    private final Report report;
    private volatile boolean busy;

    Updater(Context a, Report r) { act = a; report = r; }

    private void say(String state, String detail, int pct) {
        try { JSONObject o = new JSONObject(); o.put("state", state); if (detail != null) o.put("detail", detail); if (pct >= 0) o.put("pct", pct); report.state(o); } catch (Exception ignored) { }
    }

    boolean canInstall() { return Build.VERSION.SDK_INT < 26 || act.getPackageManager().canRequestPackageInstalls(); }

    /** Opens the system page where the user allows this app to install updates. */
    void askPermission() {
        try { act.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + act.getPackageName())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Exception ignored) { }
    }

    void start(final String url, final String sha256) {
        if (busy) return;
        if (url == null || !url.startsWith(PREFIX) || !url.endsWith(".apk") || sha256 == null || !sha256.matches("[0-9a-f]{64}")) { say("error", "That is not one of this app's releases.", -1); return; }
        if (!canInstall()) { say("permission", null, -1); askPermission(); return; }
        busy = true;
        new Thread(() -> {
            File dir = new File(act.getCacheDir(), "update"), apk = new File(dir, "update.apk");
            try {
                dir.mkdirs(); MediaCache.clearFolder(dir);
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setInstanceFollowRedirects(true); c.setConnectTimeout(15000); c.setReadTimeout(30000);
                c.setRequestProperty("User-Agent", "youtube-android-updater");
                int code = c.getResponseCode(); if (code != 200) throw new Exception("The download answered " + code + ".");
                long total = c.getContentLengthLong(), got = 0; int lastPct = -1;
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(apk)) {
                    byte[] buf = new byte[64 * 1024]; int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n); md.update(buf, 0, n); got += n;
                        int pct = total > 0 ? (int) (got * 100 / total) : -1;
                        if (pct != lastPct && pct % 5 == 0) { lastPct = pct; say("downloading", null, pct); }
                    }
                }
                StringBuilder hex = new StringBuilder(); for (byte b : md.digest()) hex.append(String.format("%02x", b));
                if (!hex.toString().equals(sha256)) { apk.delete(); throw new Exception("The download did not match the checksum the release publishes, so it was not installed."); }
                say("installing", null, -1);
                install(apk);
            } catch (Exception e) {
                say("error", String.valueOf(e.getMessage()), -1);
            } finally { apk.delete(); busy = false; }   // Android keeps its own copy of what it installs
        }, "updater").start();
    }

    @android.annotation.SuppressLint("UnspecifiedRegisterReceiverFlag")   // the flag exists only from Android 13; the receiver checks a secret instead (see install)
    private static void registerOpen(Context app, BroadcastReceiver r) { app.registerReceiver(r, new IntentFilter(ACTION)); }

    private void install(File apk) throws Exception {
        PackageInstaller pi = act.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        p.setAppPackageName(act.getPackageName());
        if (Build.VERSION.SDK_INT >= 31) p.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED);
        int id = pi.createSession(p);
        try (PackageInstaller.Session s = pi.openSession(id)) {
            try (InputStream in = new FileInputStream(apk); OutputStream out = s.openWrite("app.apk", 0, apk.length())) {
                byte[] buf = new byte[64 * 1024]; int n; while ((n = in.read(buf)) > 0) out.write(buf, 0, n); s.fsync(out);
            }
            final Context app = act.getApplicationContext();
            // Before Android 13 a receiver registered like this can also hear other apps. Only the answer to this update carries this secret, so
            // a forged one (say, with an intent to launch inside it) is ignored.
            final String secret = java.util.UUID.randomUUID().toString();
            BroadcastReceiver r = new BroadcastReceiver() {
                @Override public void onReceive(Context ctx, Intent i) {
                    if (!secret.equals(i.getStringExtra("secret"))) return;
                    int st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
                    if (st == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                        Intent confirm = i.getParcelableExtra(Intent.EXTRA_INTENT);
                        if (confirm != null) { confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); try { act.startActivity(confirm); } catch (Exception e) { say("error", "Android's installer did not open.", -1); } }
                        say("confirm", null, -1);
                        return;
                    }
                    try { app.unregisterReceiver(this); } catch (Exception ignored) { }
                    if (st == PackageInstaller.STATUS_SUCCESS) say("done", null, -1);
                    else if (st == PackageInstaller.STATUS_FAILURE_ABORTED) say("cancelled", null, -1);
                    else say("error", String.valueOf(i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)), -1);
                }
            };
            if (Build.VERSION.SDK_INT >= 33) app.registerReceiver(r, new IntentFilter(ACTION), Context.RECEIVER_NOT_EXPORTED);
            else registerOpen(app, r);
            Intent back = new Intent(ACTION).setPackage(act.getPackageName()).putExtra("secret", secret);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            s.commit(PendingIntent.getBroadcast(act, id, back, flags).getIntentSender());
        }
    }
}
