package app.youtube.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Keeps music playing with the screen off and shows the lock screen / notification controls. The page does the actual playing. */
public class MusicService extends Service {
    static final String CHANNEL = "music";
    static final int ID = 7;
    static MusicService instance;

    private MediaSession session;
    private String title = "", artist = "", art = "";
    private boolean playing;
    private Bitmap cover;
    private volatile int artSeq;

    @Override public IBinder onBind(Intent i) { return null; }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        NotificationManager nm = getSystemService(NotificationManager.class);
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Music playback", NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
        session = new MediaSession(this, "music");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { cmd("play"); }
            @Override public void onPause() { cmd("pause"); }
            @Override public void onSkipToNext() { cmd("next"); }
            @Override public void onSkipToPrevious() { cmd("prev"); }
            @Override public void onSeekTo(long pos) { cmd("seek:" + (pos / 1000.0)); }
        });
        session.setActive(true);
        show();
    }

    @Override
    public int onStartCommand(Intent i, int flags, int startId) {
        String a = i == null ? null : i.getAction();
        if (a != null && a.startsWith("cmd.")) cmd(a.substring(4));
        return START_NOT_STICKY;
    }

    private void cmd(String c) { MainActivity.musicCommand(c); }

    private PendingIntent act(String name, int code) {
        Intent i = new Intent(this, MusicService.class).setAction("cmd." + name);
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    void update(String t, String a, String artUrl, boolean isPlaying, long posMs, long durMs) {
        boolean newArt = artUrl != null && !artUrl.equals(art);
        title = t; artist = a; playing = isPlaying;
        if (newArt) { art = artUrl; cover = null; fetchArt(artUrl); }
        session.setMetadata(new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, t).putString(MediaMetadata.METADATA_KEY_ARTIST, a)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, durMs).putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, cover).build());
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SEEK_TO)
                .setState(isPlaying ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, posMs, isPlaying ? 1f : 0f).build());
        show();
    }

    private void fetchArt(final String url) {
        final int my = ++artSeq;
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(8000); c.setReadTimeout(8000);
                try (InputStream in = c.getInputStream()) {
                    Bitmap b = BitmapFactory.decodeStream(in);
                    if (b != null && my == artSeq) { cover = b; new android.os.Handler(getMainLooper()).post(() -> { if (instance == this_()) { session.setMetadata(new MediaMetadata.Builder()
                            .putString(MediaMetadata.METADATA_KEY_TITLE, title).putString(MediaMetadata.METADATA_KEY_ARTIST, artist).putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, b).build()); show(); } }); }
                }
            } catch (Throwable ignored) { }
        }).start();
    }

    private MusicService this_() { return this; }

    private void show() {
        Notification.Builder b = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle(title.isEmpty() ? "Music" : title).setContentText(artist)
                .setLargeIcon(cover).setOngoing(true).setShowWhen(false)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setContentIntent(PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE))
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_previous, "Previous", act("prev", 1)).build())
                .addAction(new Notification.Action.Builder(playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play, playing ? "Pause" : "Play", act(playing ? "pause" : "play", 2)).build())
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
        try { session.setActive(false); session.release(); } catch (Throwable ignored) { }
        super.onDestroy();
    }
}
