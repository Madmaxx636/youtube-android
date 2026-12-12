package app.youtube.android;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaDescription;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;

/**
 * The app's one media session: what is playing, as the notification, the lock screen and Android Auto see it.
 * The page does the actual playing, so commands from outside are handed to it.
 */
final class Playback {
    private static final long ACTIONS = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SEEK_TO
            | PlaybackState.ACTION_SKIP_TO_QUEUE_ITEM | PlaybackState.ACTION_PLAY_FROM_MEDIA_ID | PlaybackState.ACTION_PLAY_FROM_SEARCH;

    private static final Handler main = new Handler(Looper.getMainLooper());
    private static MediaSession session;
    static String title = "", artist = "", art = "";
    static boolean playing;
    static Bitmap cover;
    private static long position, duration, activeItem = -1;
    private static volatile int artSeq;
    /** Called when the cover arrives, so the notification can be drawn again. */
    static Runnable onCover;

    static synchronized MediaSession session(Context c) {
        if (session != null) return session;
        Context app = c.getApplicationContext();
        session = new MediaSession(app, "music");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { begin(app); Page.command(app, "play"); }
            @Override public void onPause() { Page.command(app, "pause"); }
            @Override public void onSkipToNext() { Page.command(app, "next"); }
            @Override public void onSkipToPrevious() { Page.command(app, "prev"); }
            @Override public void onSeekTo(long pos) { Page.command(app, "seek:" + (pos / 1000.0)); }
            @Override public void onPlayFromMediaId(String id, Bundle extras) { if (!"signin".equals(id) && !"open".equals(id)) car(app, "play(" + JSONObject.quote(id) + ")"); }   // those two are notes, not songs
            @Override public void onPlayFromSearch(String query, Bundle extras) { car(app, "search(" + JSONObject.quote(query == null ? "" : query) + ")"); }
            @Override public void onSkipToQueueItem(long id) { car(app, "jump(" + id + ")"); }
        }, main);
        session.setSessionActivity(PendingIntent.getActivity(app, 0, new Intent(app, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE));
        publish();
        return session;
    }

    private static boolean forNotification, forCar;
    /** Headset and lock-screen buttons come here only while music mode is on or a car is connected. */
    static synchronized void use(Context c, boolean car, boolean on) {
        if (car) forCar = on; else forNotification = on;
        session(c).setActive(forCar || forNotification);
    }

    /** Hands a request from the car to the page, starting the app first if it is not running. */
    private static void car(Context app, String call) {
        try {
            begin(app);
            Page.get(app).forCar("window.__car." + call);
        } catch (Throwable t) {
            AppLog.write("ERROR", "car", "could not start: " + t);
            fail("Could not start. Open YouTube on your phone");
        }
    }

    /**
     * What has to happen the moment play is pressed. Android lets a background app start its playing service only for a
     * few seconds after that, and a page that is still starting takes longer than that to make a sound.
     */
    private static void begin(Context app) {
        MusicService.ensure(app);
        starting(app);
    }

    /** A spinner in the car while the first song is on its way. */
    private static synchronized void starting(Context app) {
        if (session == null || !title.isEmpty()) return;
        session.setPlaybackState(new PlaybackState.Builder().setActions(ACTIONS).setState(PlaybackState.STATE_BUFFERING, 0, 0f).build());
        main.postDelayed(() -> {
            PlaybackState now = session.getController().getPlaybackState();
            if (now == null || now.getState() != PlaybackState.STATE_BUFFERING) return;
            fail("Could not start. Open YouTube on your phone");
            app.stopService(new Intent(app, MusicService.class));
        }, 45000);
    }

    static synchronized void update(String t, String a, String artUrl, boolean isPlaying, long posMs, long durMs) {
        boolean newArt = artUrl != null && !artUrl.equals(art);
        title = t; artist = a; playing = isPlaying; position = posMs; duration = durMs;
        if (newArt) { art = artUrl; cover = null; fetchCover(artUrl); }
        publish();
    }

    /** The songs around the one playing, for the car's "up next" list: [{n, title, sub}]. */
    static synchronized void queue(String json, long current) {
        if (session == null) return;
        try {
            JSONArray a = new JSONArray(json);
            List<MediaSession.QueueItem> list = new ArrayList<>();
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.getJSONObject(i);
                MediaDescription d = new MediaDescription.Builder().setMediaId("q:" + o.getLong("n")).setTitle(o.optString("title")).setSubtitle(o.optString("sub")).build();
                list.add(new MediaSession.QueueItem(d, o.getLong("n")));
            }
            activeItem = list.isEmpty() ? -1 : current;
            session.setQueueTitle("Up next");
            session.setQueue(list);
            publish();
        } catch (Exception ignored) { }
    }

    /** Music was switched off. */
    static synchronized void off() {
        title = ""; artist = ""; art = ""; cover = null; playing = false; position = 0; duration = 0; activeItem = -1; artSeq++;
        if (session == null) return;
        session.setQueue(new ArrayList<>());
        publish();
    }

    static synchronized void fail(String message) {
        if (session == null) return;
        session.setPlaybackState(new PlaybackState.Builder().setActions(ACTIONS).setState(PlaybackState.STATE_ERROR, 0, 0f).setErrorMessage(message).build());
    }

    private static void publish() {
        if (session == null) return;
        session.setMetadata(new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title).putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, duration).putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, cover).build());
        PlaybackState.Builder b = new PlaybackState.Builder().setActions(ACTIONS)
                .setState(title.isEmpty() ? PlaybackState.STATE_NONE : playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, position, playing ? 1f : 0f);
        if (activeItem >= 0) b.setActiveQueueItemId(activeItem);
        session.setPlaybackState(b.build());
    }

    private static void fetchCover(final String url) {
        final int my = ++artSeq;
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(8000); c.setReadTimeout(8000);
                try (InputStream in = c.getInputStream()) {
                    Bitmap b = BitmapFactory.decodeStream(in);
                    if (b == null) return;
                    main.post(() -> {
                        synchronized (Playback.class) { if (my != artSeq) return; cover = b; publish(); }
                        if (onCover != null) onCover.run();
                    });
                }
            } catch (Throwable ignored) { }
        }).start();
    }
}
