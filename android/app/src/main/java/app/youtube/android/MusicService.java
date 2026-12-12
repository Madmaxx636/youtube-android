package app.youtube.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.media.AudioManager;
import android.content.IntentFilter;
import android.content.Context;
import android.content.BroadcastReceiver;
import android.content.pm.ServiceInfo;
import android.media.session.MediaSession;
import android.os.Build;
import android.os.IBinder;

/** Keeps music playing with the screen off and shows the lock screen / notification controls. The page does the actual playing. */
public class MusicService extends Service {
    static final String CHANNEL = "music";
    static final int ID = 7;
    static MusicService instance;

    private MediaSession session;

    @Override public IBinder onBind(Intent i) { return null; }

    static void ensure(Context c) {
        if (instance != null) return;
        try { c.startForegroundService(new Intent(c, MusicService.class)); }
        catch (Throwable t) { AppLog.write("WARN", "music", "could not start the playback service: " + t); }
    }

    // headphones pulled out or the car gone: pause, so the music does not carry on out loud
    private final BroadcastReceiver noisy = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) { cmd("pause"); }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        NotificationManager nm = getSystemService(NotificationManager.class);
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Music playback", NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
        session = Playback.session(this);   // shared with Android Auto, so it outlives this service
        Playback.onCover = this::show;
        Playback.use(this, false, true);
        IntentFilter unplugged = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(noisy, unplugged, RECEIVER_NOT_EXPORTED);
        else registerReceiver(noisy, unplugged);
        show();
    }

    @Override
    public int onStartCommand(Intent i, int flags, int startId) {
        String a = i == null ? null : i.getAction();
        if (a != null && a.startsWith("cmd.")) cmd(a.substring(4));
        return START_NOT_STICKY;
    }

    private void cmd(String c) { Page.command(this, c); }

    private PendingIntent act(String name, int code) {
        Intent i = new Intent(this, MusicService.class).setAction("cmd." + name);
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    void show() {
        Notification.Builder b = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle(Playback.title.isEmpty() ? "Music" : Playback.title).setContentText(Playback.artist)
                .setLargeIcon(Playback.cover).setOngoing(true).setShowWhen(false)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setContentIntent(PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE))
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_previous, "Previous", act("prev", 1)).build())
                .addAction(new Notification.Action.Builder(Playback.playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play, Playback.playing ? "Pause" : "Play", act(Playback.playing ? "pause" : "play", 2)).build())
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_next, "Next", act("next", 3)).build())
                .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0, 1, 2));
        Notification n = b.build();
        // The service stays in the foreground for as long as music mode is on. (Leaving the foreground when paused made the next update, at the end of
        // a song with the screen off, count as a start from the background, which Android refuses with an exception that closed the app.)
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            else startForeground(ID, n);
        } catch (Throwable t) {
            try { getSystemService(NotificationManager.class).notify(ID, n); } catch (Throwable ignored) { }   // never let a notification take the app down
        }
    }

    @Override
    public void onDestroy() {
        instance = null;
        Playback.onCover = null;
        try { unregisterReceiver(noisy); } catch (Exception ignored) { }
        Playback.use(this, false, false);
        super.onDestroy();
    }
}
