package app.youtube.android;

import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.media.MediaDescription;
import android.media.browse.MediaBrowser;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.service.media.MediaBrowserService;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Music in Android Auto. The car asks here for the lists to show; they are fetched by the music mode in the app's page, which is also
 * what plays. So the app has to have been opened on the phone since it was last closed.
 */
public class CarService extends MediaBrowserService {
    private static final String ROOT = "root";
    /** Only these may look through the library and start songs (and only when they are the phone's own or came from the Play Store). */
    private static final List<String> CLIENTS = Arrays.asList(
            "com.google.android.projection.gearhead",   // Android Auto
            "com.google.android.googlequicksearchbox",  // Google Assistant
            "com.google.android.carassistant",
            "com.android.car.media",
            "com.android.systemui");

    private static final Handler main = new Handler(Looper.getMainLooper());
    private static CarService instance;
    private final Map<String, Result<List<MediaBrowser.MediaItem>>> waiting = new HashMap<>();

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        setSessionToken(Playback.session(this).getSessionToken());
    }

    @Override
    public void onDestroy() {
        instance = null;
        Playback.use(this, true, false);
        Page.carGone();
        super.onDestroy();
    }

    @Override
    public BrowserRoot onGetRoot(String clientPackage, int clientUid, Bundle hints) {
        if (!allowed(clientPackage, clientUid)) return null;
        if (hints != null && hints.getBoolean(BrowserRoot.EXTRA_RECENT)) return null;   // no "resume after restart" card: the page is not up then
        if (clientUid != android.os.Process.myUid() && !"com.android.systemui".equals(clientPackage)) {
            Page.carHere();
            Playback.use(this, true, true);
        }
        return new BrowserRoot(ROOT, null);
    }

    private boolean allowed(String name, int uid) {
        if (uid == android.os.Process.myUid()) return true;
        if (!CLIENTS.contains(name)) return false;
        PackageManager pm = getPackageManager();
        String[] ofUid = pm.getPackagesForUid(uid);
        if (ofUid == null || !Arrays.asList(ofUid).contains(name)) return false;
        try {
            ApplicationInfo a = pm.getApplicationInfo(name, 0);
            if ((a.flags & (ApplicationInfo.FLAG_SYSTEM | ApplicationInfo.FLAG_UPDATED_SYSTEM_APP)) != 0) return true;
            String from = Build.VERSION.SDK_INT >= 30 ? pm.getInstallSourceInfo(name).getInstallingPackageName() : pm.getInstallerPackageName(name);
            return "com.android.vending".equals(from);
        } catch (PackageManager.NameNotFoundException e) { return false; }
    }

    @Override
    public void onLoadChildren(String parent, Result<List<MediaBrowser.MediaItem>> result) {
        result.detach();
        final String request = UUID.randomUUID().toString();
        waiting.put(request, result);
        try {
            // with the app not running this starts it, without a screen
            Page.get(getApplicationContext()).forCar("window.__car.browse(" + JSONObject.quote(request) + "," + JSONObject.quote(parent) + ")");
            main.postDelayed(() -> answer(request, null), 25000);
        } catch (Throwable t) {
            AppLog.write("ERROR", "car", "could not start: " + t);
            answer(request, null);
        }
    }

    /** The page's list for a request, as [{id, title, sub, art, folder}]; empty text when it could not say. */
    static void deliver(final String request, final String json) {
        main.post(() -> { if (instance != null) instance.answer(request, json); });
    }

    /** The page has started: the car's lists are worth asking for again. */
    static void refresh() {
        main.post(() -> { if (instance != null) instance.notifyChildrenChanged(ROOT); });
    }

    private void answer(String request, String json) {
        Result<List<MediaBrowser.MediaItem>> result = waiting.remove(request);
        if (result == null) return;
        List<MediaBrowser.MediaItem> items = new ArrayList<>();
        try {
            JSONArray a = new JSONArray(json);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.getJSONObject(i);
                MediaDescription.Builder d = new MediaDescription.Builder().setMediaId(o.getString("id")).setTitle(o.optString("title")).setSubtitle(o.optString("sub"));
                if (!o.optString("art").isEmpty()) d.setIconUri(ArtProvider.address(o.optString("art")));
                items.add(new MediaBrowser.MediaItem(d.build(), o.optBoolean("folder") ? MediaBrowser.MediaItem.FLAG_BROWSABLE : MediaBrowser.MediaItem.FLAG_PLAYABLE));
            }
        } catch (Exception e) {
            items.clear();
            items.add(new MediaBrowser.MediaItem(new MediaDescription.Builder().setMediaId("open").setTitle("Could not load this")
                    .setSubtitle("Open YouTube on your phone and try again").build(), MediaBrowser.MediaItem.FLAG_PLAYABLE));
        }
        result.sendResult(items);
    }
}
