package app.youtube.android;

import android.annotation.SuppressLint;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.ContextWrapper;
import android.content.Intent;
import android.content.MutableContextWrapper;
import android.content.pm.ActivityInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.webkit.WebViewAssetLoader;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import org.json.JSONObject;

/**
 * The app's one page (the whole interface and both players, in a WebView) and everything it can call. It belongs to the
 * process, not to the screen: MainActivity shows it, and when Android Auto asks for music before the app has been opened,
 * it runs with no screen at all. The page does its own YouTube work in JavaScript; this class serves the pages and makes
 * network requests for it (so the browser's cross-origin rules do not apply).
 */
@SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
final class Page extends ContextWrapper {
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String HOME = ORIGIN + "/assets/index.html";
    private static final Handler main = new Handler(Looper.getMainLooper());

    private static volatile Page instance;
    private static boolean started;          // the once-per-process setup has run
    private static boolean carConnected;
    private static JscServer jsc;
    private static VideoEngine engine;

    WebView web;
    private final MutableContextWrapper host;   // what the WebView sees: the screen when there is one, otherwise the application
    private MainActivity screen;
    private boolean ready;                      // the page can take requests from the car
    private final List<Object[]> waiting = new ArrayList<>();
    private final ExecutorService net = Executors.newFixedThreadPool(6);
    private String lastInsets = null;
    private String insetValues = "0,0,0,0";
    private String barsColor;                   // what the page last asked of the screen, for the next one
    private boolean barsDark, keepOn, pipOn;

    /** The running page, started if need be. Main thread only. */
    static Page get(Context c) {
        if (instance == null) instance = new Page(c);
        return instance;
    }

    private Page(Context from) {
        super(from.getApplicationContext());
        if (!started) {
            started = true;
            AppLog.init(this);
            final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
            Thread.setDefaultUncaughtExceptionHandler((th, e) -> {
                AppLog.crash("crash in thread " + th.getName(), e);
                if (prev != null) prev.uncaughtException(th, e);
            });
            MediaCache.clearFolder(new java.io.File(getCacheDir(), "ytmedia"));   // pieces left over from an earlier run
            jsc = new JscServer(getApplicationContext(), Page::solve);
            jsc.start();
            engine = new VideoEngine(getApplicationContext(), jsc.pluginsRoot());
        }

        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .setDomain("appassets.androidplatform.net")
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(getApplicationContext()))
                .build();
        host = new MutableContextWrapper(from instanceof MainActivity ? from : getApplicationContext());
        web = new WebView(host);
        web.setBackgroundColor(0xFF0F0F0F);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportMultipleWindows(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setUserAgentString(s.getUserAgentString().replace("; wv", ""));
        web.addJavascriptInterface(new Bridge(), "AndroidBridge");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                String host = u.getHost();
                if (host != null && host.endsWith(".googlevideo.com") && "/videoplayback".equals(u.getPath()) && "GET".equals(request.getMethod())) {
                    WebResourceResponse m = media(request);
                    if (m != null) return m;
                }
                if (host != null && host.equals("appassets.androidplatform.net") && u.getPath() != null && u.getPath().startsWith("/offline/")) {
                    WebResourceResponse f = offline(request);
                    if (f != null) return f;
                }
                return loader.shouldInterceptRequest(u);
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) { ready = false; }

            @Override
            public void onPageFinished(WebView view, String url) { if (lastInsets != null) view.evaluateJavascript(lastInsets, null); }

            @Override
            public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                AppLog.write("ERROR", "shell", "the page's process stopped (" + (detail.didCrash() ? "crashed" : "killed, probably for memory") + "); reloading");
                main.post(() -> { MainActivity a = screen; close(); if (a != null) a.recreate(); });
                return true;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (ORIGIN.equals(u.getScheme() + "://" + u.getHost())) return false;
                openExternal(u.toString());
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (screen == null) callback.onCustomViewHidden();
                else screen.showCustom(view, callback);
            }

            @Override
            public void onHideCustomView() { if (screen != null) screen.hideCustom(); }

            @Override
            public android.graphics.Bitmap getDefaultVideoPoster() {   // not the grey oval with a play button the WebView paints while a video loads
                return android.graphics.Bitmap.createBitmap(1, 1, android.graphics.Bitmap.Config.ARGB_8888);
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                android.util.Log.d("YT", m.message() + " (" + m.sourceId() + ":" + m.lineNumber() + ")");
                return true;
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) { request.deny(); }
        });
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        if (!(from instanceof MainActivity)) {   // with no screen the page still needs a size to lay itself out in
            DisplayMetrics m = getResources().getDisplayMetrics();
            web.measure(View.MeasureSpec.makeMeasureSpec(m.widthPixels, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(m.heightPixels, View.MeasureSpec.EXACTLY));
            web.layout(0, 0, m.widthPixels, m.heightPixels);
        }
        web.loadUrl(HOME);
    }

    // ---- the screen ----

    void attach(MainActivity a, ViewGroup into) {
        screen = a;
        host.setBaseContext(a);
        ViewGroup old = (ViewGroup) web.getParent();
        if (old != null) old.removeView(web);
        web.setVisibility(View.VISIBLE);
        into.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        if (barsColor != null) a.bars(barsColor, barsDark);
        a.keepAwake(keepOn);
        a.setPipWanted(pipOn);
    }

    /** The screen is going away. The page stays only while a car is using it. */
    void detach(MainActivity a, ViewGroup from) {
        if (web == null) return;
        from.removeView(web);
        if (screen != a) return;
        screen = null;
        host.setBaseContext(getApplicationContext());
        if (!carConnected) close();
        else eval("if (!document.body.classList.contains('music-on')) document.querySelectorAll('video,audio').forEach(function(m){m.pause()})");   // a video has no one watching it now
    }

    private void close() {
        if (instance != this) return;
        instance = null;
        screen = null;
        net.shutdownNow();
        MediaCache.closeAll();
        ViewGroup parent = (ViewGroup) web.getParent();
        if (parent != null) parent.removeView(web);
        web.destroy();
        web = null;
        Playback.off();
        stopService(new Intent(this, MusicService.class));
    }

    void setInsets(float top, float right, float bottom, float left) {
        insetValues = top + "," + right + "," + bottom + "," + left;
        lastInsets = "window.__setInsets&&window.__setInsets(" + insetValues + ")";
        if (web != null) { final String js = lastInsets; web.post(() -> eval(js)); }
    }

    // ---- the car, and the play buttons ----

    static void carHere() { carConnected = true; }

    static void carGone() {
        carConnected = false;
        Page p = instance;
        if (p != null && p.screen == null && !Playback.playing) p.close();   // still playing: the notification controls it
    }

    /** Runs a line once the page can take it; a page that was just started needs a few seconds. */
    void forCar(String js) {
        if (ready) eval(js);
        else waiting.add(new Object[] { SystemClock.elapsedRealtime(), js });
    }

    private void pageReady() {
        ready = true;
        long now = SystemClock.elapsedRealtime();
        for (Object[] w : waiting) if (now - (Long) w[0] < 30000) eval((String) w[1]);
        waiting.clear();
        CarService.refresh();
    }

    /** A button on the notification, lock screen, headset or car. "Play" starts the app if it is not running. */
    static void command(Context c, String cmd) {
        final Context app = c.getApplicationContext();
        main.post(() -> {
            Page p = instance;
            if (p != null && (p.ready || !"play".equals(cmd))) p.eval("window.__mediaCmd && window.__mediaCmd(" + JSONObject.quote(cmd) + ")");
            else if ("play".equals(cmd)) get(app).forCar("window.__car.resume()");
        });
    }

    void eval(String js) { runOnUiThread(() -> { if (web != null) web.evaluateJavascript(js, null); }); }

    private void runOnUiThread(Runnable r) {
        if (Looper.myLooper() == Looper.getMainLooper()) r.run(); else main.post(r);
    }

    private void openExternal(String url) {
        try {
            if (!url.startsWith("https://") && !url.startsWith("http://")) return;
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        } catch (Exception ignored) { }
    }

    // The downloaders and the updater belong to the process, as their work does: a page that was closed and opened again (the app swiped
    // away while a video was saving) finds the same ones, instead of starting a second copy that would write into the same file.
    private static Updater updaterInst;
    private static VideoDownloads videosInst;
    private static Downloads downloadsInst;

    /** News of a download or an update goes to whichever page is running now. */
    private static void tell(String hook, JSONObject o) {
        Page p = instance;
        if (p != null) p.eval(hook + " && " + hook + "(" + o.toString() + ")");
    }

    private Updater updater() {
        synchronized (Page.class) {
            if (updaterInst == null) updaterInst = new Updater(getApplicationContext(), (o) -> tell("window.__updState", o));
            return updaterInst;
        }
    }

    // ---- the script solver ----

    private final java.util.concurrent.ConcurrentHashMap<String, String> jscScripts = new java.util.concurrent.ConcurrentHashMap<>();
    private final java.util.concurrent.ConcurrentHashMap<String, java.util.concurrent.BlockingQueue<String[]>> jscWaits = new java.util.concurrent.ConcurrentHashMap<>();

    private static String solve(String script) throws Exception {
        Page p = instance;
        if (p == null) throw new Exception("the app is not open");
        return p.solveInPage(script);
    }

    /** Runs a script in the page (a worker in the sandboxed solver frame) and returns what it printed. */
    private String solveInPage(String script) throws Exception {
        final String id = Long.toString(System.nanoTime(), 36);
        java.util.concurrent.BlockingQueue<String[]> q = new java.util.concurrent.ArrayBlockingQueue<>(1);
        jscScripts.put(id, script); jscWaits.put(id, q);
        try {
            runOnUiThread(() -> { if (web != null) web.evaluateJavascript("window.__jscSolve && window.__jscSolve(" + JSONObject.quote(id) + ")", null); });
            String[] r = q.poll(140, java.util.concurrent.TimeUnit.SECONDS);
            if (r == null) throw new Exception("the page did not answer");
            if (r[1] != null && !r[1].isEmpty()) throw new Exception(r[1]);
            return r[0];
        } finally { jscScripts.remove(id); jscWaits.remove(id); }
    }

    private class Bridge {
        /** How many seconds ahead of the player the proxy reads (180 normally; less when saving data or power). */
        @JavascriptInterface
        public void setReadAhead(int seconds) { MediaCache.aheadSecondsSetting = Math.max(10, Math.min(300, seconds)); }

        /** Seconds of the video at this address already on disk ahead of the player (the page draws it on the seek bar). */
        @JavascriptInterface
        public double mediaAhead(String src) {
            try {
                return MediaCache.aheadSeconds(cacheKey(Uri.parse(src)));
            } catch (Throwable t) { return 0; }
        }

        /** What is playing now (the page calls this on every change); the first call starts the background service. */
        @JavascriptInterface
        public void musicNotif(final String title, final String artist, final String art, final boolean playing, final double pos, final double dur) {
            runOnUiThread(() -> {
                try {
                    MainActivity a = screen;
                    if (a != null && Build.VERSION.SDK_INT >= 33 && a.checkSelfPermission("android.permission.POST_NOTIFICATIONS") != android.content.pm.PackageManager.PERMISSION_GRANTED) a.requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 7);
                    final long p = (long) (pos * 1000), d = (long) (dur * 1000);
                    Playback.session(Page.this);
                    Playback.update(title, artist, art, playing, p, d);   // the car and the lock screen follow this even without the notification
                    if (MusicService.instance == null) {
                        if (!playing) return;
                        startForegroundService(new Intent(Page.this, MusicService.class));
                    }
                    // the service finishes starting a moment later; draw its notification as soon as it exists
                    new android.os.Handler(getMainLooper()).postDelayed(() -> { MusicService s = MusicService.instance; if (s != null) s.show(); }, MusicService.instance == null ? 300 : 0);
                } catch (Throwable ignored) { }
            });
        }

        @JavascriptInterface
        public void musicNotifOff() { runOnUiThread(() -> { Playback.off(); try { stopService(new Intent(Page.this, MusicService.class)); } catch (Throwable ignored) { } }); }

        @JavascriptInterface
        public void setPip(final boolean on) { runOnUiThread(() -> { pipOn = on; if (screen != null) screen.setPipWanted(on); }); }

        @JavascriptInterface
        public String jscCode(String id) { String c = jscScripts.get(id); return c == null ? "" : c; }

        @JavascriptInterface
        public void jscDone(String id, String out, String err) {
            java.util.concurrent.BlockingQueue<String[]> q = jscWaits.get(id);
            if (q != null) q.offer(new String[] { out == null ? "" : out, err == null ? "" : err });
        }

        /** Downloads: save a song for offline listening, list the saved ones, delete one. */
        @JavascriptInterface
        public void dlStart(String id, String url, String meta) { downloads().start(id, url, meta); }
        @JavascriptInterface
        public String dlList() { return downloads().list(); }
        @JavascriptInterface
        public boolean dlRemove(String id) { return downloads().remove(id); }

        /** The app's own updater: download this release's APK, check its SHA-256, and hand it to Android's installer. */
        @JavascriptInterface
        public void updateStart(final String url, final String sha256) { updater().start(url, sha256); }
        @JavascriptInterface
        public boolean updateCanInstall() { return updater().canInstall(); }
        @JavascriptInterface
        public void updateAllow() { runOnUiThread(() -> updater().askPermission()); }

        /** Check and repair: empty the video read-ahead cache and the web cache. */
        @JavascriptInterface
        public void clearCaches() {
            runOnUiThread(() -> { try { if (web != null) web.clearCache(true); } catch (Throwable ignored) { } });
            MediaCache.closeAll();
            try { MediaCache.clearFolder(new java.io.File(getCacheDir(), "ytmedia")); } catch (Throwable ignored) { }
        }

        @JavascriptInterface
        public String version() {
            try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { return "0.1.0"; }
        }

        @JavascriptInterface
        public void copy(final String text) {
            runOnUiThread(() -> {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("text", text));
            });
        }

        @JavascriptInterface
        public void openExternal(final String url) { runOnUiThread(() -> Page.this.openExternal(url)); }

        /** Android Auto: the page's answer to a list the car asked for, the up-next list, and "ready". */
        @JavascriptInterface
        public void carResult(String request, String json) { CarService.deliver(request, json); }

        @JavascriptInterface
        public void carQueue(String json, double current) { runOnUiThread(() -> { Playback.session(Page.this); Playback.queue(json, (long) current); }); }

        @JavascriptInterface
        public void carReady() { runOnUiThread(() -> pageReady()); }

        /** Videos saved for watching without a connection (see VideoDownloads). */
        @JavascriptInterface
        public void vdlStart(String id, String video, String audio, String meta) { videos().start(id, video, audio, meta); }

        @JavascriptInterface
        public void vdlCancel(String id) { videos().cancel(id); }

        @JavascriptInterface
        public String vdlList() { return videos().list(); }

        @JavascriptInterface
        public boolean vdlRemove(String id) { return videos().remove(id); }

        /** Speech to text with the phone's own recogniser; the words come back as window.__voice("..."). */
        @JavascriptInterface
        public void voiceSearch() {
            runOnUiThread(() -> {
                Intent i = new Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                i.putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL, android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                i.putExtra(android.speech.RecognizerIntent.EXTRA_PROMPT, "Search YouTube");
                try { if (screen == null) throw new android.content.ActivityNotFoundException(); screen.startActivityForResult(i, MainActivity.VOICE_REQUEST); }
                catch (android.content.ActivityNotFoundException e) { web.evaluateJavascript("window.__voice && window.__voice(null)", null); }
            });
        }

        /** Runs yt-dlp (arguments as a JSON array, the address last); the answer comes back through window.__ytdlpDone. */
        @JavascriptInterface
        public void ytdlp(final String id, final String argsJson) {
            engine.run(argsJson, (out, err) -> callback("__ytdlpDone", id, out, err));
        }

        @JavascriptInterface
        public void ytdlpUpdate(final String id) {
            engine.update((out, err) -> callback("__ytdlpDone", id, out, err));
        }

        /** The page's warnings and errors go into the log file. */
        @JavascriptInterface
        public void log(String level, String msg) { AppLog.write("error".equals(level) ? "ERROR" : "WARN", "page", msg); }

        /** Device and app details, and the end of the log, for a bug report. */
        @JavascriptInterface
        public String report() {
            StringBuilder b = new StringBuilder();
            b.append("App: ").append(version()).append("\n");
            b.append("Android ").append(Build.VERSION.RELEASE).append(" (API ").append(Build.VERSION.SDK_INT).append("), ")
                    .append(Build.MANUFACTURER).append(' ').append(Build.MODEL).append(", ").append(Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "?").append("\n");
            try {
                android.content.pm.PackageInfo wv = WebView.getCurrentWebViewPackage();
                b.append("WebView: ").append(wv != null ? wv.packageName + " " + wv.versionName : "unknown").append("\n");
            } catch (Throwable ignored) { }
            android.app.ActivityManager am = (android.app.ActivityManager) getSystemService(Context.ACTIVITY_SERVICE);
            if (am != null) { android.app.ActivityManager.MemoryInfo mi = new android.app.ActivityManager.MemoryInfo(); am.getMemoryInfo(mi); b.append("Memory: ").append(mi.totalMem / 1048576).append(" MB total, ").append(mi.availMem / 1048576).append(" MB free").append(mi.lowMemory ? " (low)" : "").append("\n"); }
            b.append("Video engine: ").append(engine != null ? engine.status() : "none").append("\n");
            b.append("\n--- shell and page log (warnings, errors, crashes; newest last) ---\n").append(AppLog.tail(60000));
            return b.toString();
        }

        /** Opens the share sheet with some text (the bug report). */
        @JavascriptInterface
        public void share(final String text) {
            runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Intent.ACTION_SEND);
                    i.setType("text/plain");
                    i.putExtra(Intent.EXTRA_SUBJECT, "YouTube for Android bug report");
                    i.putExtra(Intent.EXTRA_TEXT, text);
                    startActivity(Intent.createChooser(i, "Share the bug report").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } catch (Exception ignored) { }
            });
        }

        /** The page's colours for the status and navigation bars (dark icons on a light bar). */
        /** The system bar sizes in CSS pixels (top,right,bottom,left), for a page that starts after they were measured. */
        @JavascriptInterface
        public String insets() { return insetValues; }

        @JavascriptInterface
        public void setBars(final String bg, final boolean darkIcons) { runOnUiThread(() -> { barsColor = bg; barsDark = darkIcons; if (screen != null) screen.bars(bg, darkIcons); }); }

        /** Hides the system bars while a video is full screen. */
        @JavascriptInterface
        public void setImmersive(final boolean on) { runOnUiThread(() -> { if (screen != null) screen.hideBars(on); }); }

        /** "landscape" or "portrait" for a full screen video, "auto" to follow the phone's rotation setting again. */
        @JavascriptInterface
        public void setOrientation(final String o) {
            runOnUiThread(() -> { if (screen != null) screen.setRequestedOrientation("landscape".equals(o) ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    : "portrait".equals(o) ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED); });
        }

        @JavascriptInterface
        public void keepAwake(final boolean on) {
            runOnUiThread(() -> { keepOn = on; if (screen != null) screen.keepAwake(on); });
        }

        @JavascriptInterface
        public String ytdlpStatus() { return engine.status(); }

        @JavascriptInterface
        public void fetch(final String requestJson) {
            net.execute(() -> doFetch(requestJson));
        }
    }

    /** The same text for the same video address, whether or not it carries the page's own marks. */
    private static String cacheKey(Uri u) {
        Uri.Builder nb = u.buildUpon().clearQuery();
        for (String name : u.getQueryParameterNames()) { if (!name.equals("yt_ua")) for (String val : u.getQueryParameters(name)) nb.appendQueryParameter(name, val); }
        return nb.build().toString();
    }

    private static final int MEDIA_CHUNK = 2 * 1024 * 1024, MEDIA_FIRST = 512 * 1024;
    private static final java.util.regex.Pattern RANGE = java.util.regex.Pattern.compile("bytes=(\\d*)-(\\d*)");

    /**
     * YouTube's video servers refuse a request that does not name the end of the range it wants ("bytes=0-" gets a 403), which
     * is exactly what a video element asks for. So each media request is answered here with a bounded piece of the file (2 MB);
     * the player then asks for the next piece as it plays, and for any place you seek to.
     */
    private WebResourceResponse media(WebResourceRequest request) {
        try {
            Uri u = request.getUrl();
            String range = request.getRequestHeaders().get("Range");
            long start = 0, end = -1;
            if (range != null) {
                java.util.regex.Matcher m = RANGE.matcher(range);
                if (m.find()) {
                    if (!m.group(1).isEmpty()) start = Long.parseLong(m.group(1));
                    if (!m.group(2).isEmpty()) end = Long.parseLong(m.group(2));
                }
            }
            long total = -1;
            try { String clen = u.getQueryParameter("clen"); if (clen != null) total = Long.parseLong(clen); } catch (NumberFormatException ignored) { }
            // Addresses from the signed-in TV lookup are marked yt_ua=tv: they are fetched with the TV app's user agent, and the mark is not sent on.
            final boolean tv = "tv".equals(u.getQueryParameter("yt_ua"));
            String target = u.toString();
            if (tv) {
                Uri.Builder nb = u.buildUpon().clearQuery();
                for (String name : u.getQueryParameterNames()) { if (!name.equals("yt_ua")) for (String val : u.getQueryParameters(name)) nb.appendQueryParameter(name, val); }
                target = nb.build().toString();
            }
            final String ua = tv ? "Mozilla/5.0 (DirectFB; Linux x86_64) Cobalt/4.13031-qa (unlike Gecko) Starboard/1" : (request.getRequestHeaders().containsKey("User-Agent") ? request.getRequestHeaders().get("User-Agent") : "Mozilla/5.0");
            final String url = target;
            long last0 = start + MEDIA_FIRST - 1;   // a small first piece, so playback starts (and resumes after a jump) sooner
            if (end >= 0) last0 = Math.min(last0, end);
            if (total > 0) last0 = Math.min(last0, total - 1);
            if (total > 0) {   // the usual case: answer from the read-ahead cache (it fetches about three minutes ahead, which WebView does not)
                try {
                    double dur = 0; try { String ds = u.getQueryParameter("dur"); if (ds != null) dur = Double.parseDouble(ds); } catch (NumberFormatException ignored) { }
                    long stopC = end >= 0 ? Math.min(end, total - 1) : total - 1;
                    if (start > stopC) return null;
                    MediaCache mc = MediaCache.get(new java.io.File(getCacheDir(), "ytmedia"), cacheKey(u), url, ua, total, dur);
                    java.util.HashMap<String, String> hc = new java.util.HashMap<>();
                    hc.put("Accept-Ranges", "bytes");
                    hc.put("Content-Length", String.valueOf(stopC - start + 1));
                    hc.put("Content-Range", "bytes " + start + "-" + stopC + "/" + total);
                    hc.put("Access-Control-Allow-Origin", "*");
                    String mt = u.getQueryParameter("mime"); if (mt == null || mt.isEmpty()) mt = "video/mp4";
                    return new WebResourceResponse(mt, null, 206, "Partial Content", hc, mc.stream(0, stopC));   // (WebView applies the range itself: it skips `start` bytes of this stream, so the stream stands for the whole file)
                } catch (Throwable t) { android.util.Log.d("YTmedia", "cache path failed: " + t); }
            }
            long[] info = { total };
            byte[] first = fetchRange(url, ua, start, last0, info);   // also learns the full size from the server
            if (first == null) return null;                          // let the page see the real failure
            total = info[0];
            final long stop = end >= 0 ? (total > 0 ? Math.min(end, total - 1) : end) : (total > 0 ? total - 1 : start + first.length - 1);
            android.util.Log.d("YTmedia", "req " + range + " -> " + start + "-" + stop + " total " + total + " mime " + u.getQueryParameter("mime"));
            final long len = stop - start + 1;
            final long s0 = start;
            // WebView applies the Range header to this stream itself (it skips `start` bytes before reading), so the stream stands for the whole file:
            // skipping only moves the position, and pieces are fetched where the position is, the first one being the piece fetched above.
            final long stopF = stop;
            java.io.InputStream body = new java.io.InputStream() {
                long p = 0, curAt = s0; byte[] cur = first;
                @Override public long skip(long n) { if (n <= 0) return 0; long k = Math.min(n, stopF + 1 - p); if (k < 0) k = 0; p += k; return k; }
                @Override public int available() { return 0; }
                @Override public int read() throws java.io.IOException { byte[] one = new byte[1]; int n = read(one, 0, 1); return n < 0 ? -1 : one[0] & 0xff; }
                @Override public int read(byte[] b, int o, int l) throws java.io.IOException {
                    if (p > stopF) return -1;
                    if (cur == null || p < curAt || p >= curAt + cur.length) {
                        byte[] nx = null;
                        for (int tries = 0; tries < 3 && nx == null; tries++) nx = fetchRange(url, ua, p, Math.min(p + MEDIA_CHUNK - 1, stopF), new long[] { -1 });
                        if (nx == null) throw new java.io.IOException("media piece at " + p + " failed");
                        cur = nx; curAt = p;
                    }
                    int off = (int) (p - curAt), n = Math.min(l, cur.length - off);
                    System.arraycopy(cur, off, b, o, n); p += n; return n;
                }
            };
            java.util.HashMap<String, String> h = new java.util.HashMap<>();
            h.put("Accept-Ranges", "bytes");
            h.put("Content-Length", String.valueOf(len));
            h.put("Content-Range", "bytes " + start + "-" + stop + "/" + (total > 0 ? String.valueOf(total) : "*"));
            h.put("Access-Control-Allow-Origin", "*");
            String mime = u.getQueryParameter("mime"); if (mime == null || mime.isEmpty()) mime = "video/mp4";
            return new WebResourceResponse(mime, null, 206, "Partial Content", h, body);
        } catch (Throwable t) {
            android.util.Log.d("YTmedia", "failed " + t);
            return null;
        }
    }

    /** A song saved on the phone, answered with the part the player asks for (so seeking works offline too). */
    private WebResourceResponse offline(WebResourceRequest request) {
        try {
            boolean video = request.getUrl().getPath().startsWith("/offline/video/");
            java.io.File f = video ? videos().served(request.getUrl().getLastPathSegment()) : downloads().served(request.getUrl().getLastPathSegment());
            if (f == null) return null;
            long total = f.length(), start = 0, end = total - 1;
            String range = request.getRequestHeaders().get("Range");
            if (range != null) { java.util.regex.Matcher m = RANGE.matcher(range); if (m.find()) { if (!m.group(1).isEmpty()) start = Long.parseLong(m.group(1)); if (!m.group(2).isEmpty()) end = Math.min(total - 1, Long.parseLong(m.group(2))); } }
            String name = f.getName(), kind = name.contains(".v.") ? "video/" : "audio/", mime = name.endsWith(".jpg") ? "image/jpeg" : kind + (name.endsWith(".webm") ? "webm" : "mp4");
            java.util.HashMap<String, String> h = new java.util.HashMap<>();
            h.put("Accept-Ranges", "bytes"); h.put("Access-Control-Allow-Origin", "*");
            if (name.endsWith(".jpg")) { h.put("Content-Length", String.valueOf(total)); return new WebResourceResponse(mime, null, 200, "OK", h, new java.io.FileInputStream(f)); }
            h.put("Content-Length", String.valueOf(end - start + 1));
            h.put("Content-Range", "bytes " + start + "-" + end + "/" + total);
            return new WebResourceResponse(mime, null, 206, "Partial Content", h, new java.io.FileInputStream(f));   // (WebView skips `start` bytes of the stream itself, as with the media proxy)
        } catch (Throwable t) { return null; }
    }

    VideoDownloads videos() {
        synchronized (Page.class) {
            if (videosInst == null) videosInst = new VideoDownloads(getApplicationContext(), (o) -> tell("window.__vdlState", o));
            return videosInst;
        }
    }

    Downloads downloads() {
        synchronized (Page.class) {
            if (downloadsInst == null) downloadsInst = new Downloads(getApplicationContext(), (o) -> tell("window.__dlState", o));
            return downloadsInst;
        }
    }

    /** One bounded piece of a media file. Returns null when the server refuses; info[0] gets the full size when the server says it. */
    private byte[] fetchRange(String url, String ua, long a, long b, long[] info) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(20000);
            c.setReadTimeout(40000);
            c.setRequestProperty("Range", "bytes=" + a + "-" + b);
            c.setRequestProperty("User-Agent", ua);
            int code = c.getResponseCode();
            if (code == 429 || code == 503) {   // the server asks to be left alone for a moment: wait as long as it says (at most 8 s) and ask once more
                long wait = 2; try { wait = Math.max(1, Math.min(8, Long.parseLong(c.getHeaderField("Retry-After")))); } catch (Exception ignored) { }
                c.disconnect(); Thread.sleep(wait * 1000);
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(20000); c.setReadTimeout(40000); c.setRequestProperty("Range", "bytes=" + a + "-" + b); c.setRequestProperty("User-Agent", ua);
                code = c.getResponseCode();
            }
            if (code != 206 && code != 200) { String eb = ""; try { java.io.InputStream es = c.getErrorStream(); if (es != null) { byte[] x = new byte[200]; int n = es.read(x); if (n > 0) eb = new String(x, 0, n); } } catch (Exception ignored) { } android.util.Log.d("YTmedia", "upstream " + code + " for " + a + "-" + b + " itag " + Uri.parse(url).getQueryParameter("itag") + " c " + Uri.parse(url).getQueryParameter("c") + " mime " + Uri.parse(url).getQueryParameter("mime") + " ua " + ua + " body " + eb.replace("\n", " ")); return null; }
            String cr = c.getHeaderField("Content-Range");
            if (cr != null && cr.contains("/")) { try { info[0] = Long.parseLong(cr.substring(cr.indexOf('/') + 1).trim()); } catch (NumberFormatException ignored) { } }
            java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream((int) Math.min(MEDIA_CHUNK, Math.max(1024, b - a + 1)));
            try (java.io.InputStream in = c.getInputStream()) {
                byte[] buf = new byte[32768]; int n;
                while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            }
            byte[] out = bo.toByteArray();
            return out.length == 0 ? null : out;
        } catch (Throwable t) {
            android.util.Log.d("YTmedia", "piece " + a + "-" + b + " failed " + t);
            return null;
        } finally { if (c != null) c.disconnect(); }
    }

    private void callback(String fn, String id, String out, String err) {
        final String js = "window." + fn + "(" + JSONObject.quote(id) + "," + JSONObject.quote(out == null ? "" : out) + "," + JSONObject.quote(err == null ? "" : err) + ")";
        runOnUiThread(() -> { if (web != null) web.evaluateJavascript(js, null); });
    }

    private void done(String id, int status, String headers, String b64, String error) {
        final String js = "window.__nfDone(" + JSONObject.quote(id) + "," + status + "," + JSONObject.quote(headers) + "," + JSONObject.quote(b64) + "," + JSONObject.quote(error) + ")";
        runOnUiThread(() -> { if (web != null) web.evaluateJavascript(js, null); });
    }

    /** One network request for the page: method, headers and body come in as JSON; status, headers and body (base64) go back. */
    private void doFetch(String requestJson) {
        String id = "";
        HttpURLConnection c = null;
        try {
            JSONObject r = new JSONObject(requestJson);
            id = r.getString("id");
            URL url = new URL(r.getString("url"));
            if (!"https".equals(url.getProtocol())) throw new IllegalArgumentException("Only https addresses are allowed.");
            c = (HttpURLConnection) url.openConnection();
            c.setInstanceFollowRedirects(true);
            c.setConnectTimeout(20000);
            c.setReadTimeout(40000);
            String method = r.optString("method", "GET");
            c.setRequestMethod(method);
            JSONObject h = r.optJSONObject("headers");
            boolean hasUa = false;
            if (h != null) {
                for (Iterator<String> it = h.keys(); it.hasNext(); ) {
                    String k = it.next();
                    if (k.equalsIgnoreCase("accept-encoding") || k.equalsIgnoreCase("host") || k.equalsIgnoreCase("content-length")) continue;
                    if (k.equalsIgnoreCase("user-agent")) hasUa = true;
                    c.setRequestProperty(k, h.getString(k));
                }
            }
            // Asking for gzip ourselves turns off the connection's own decoding, so the body is decoded here, the same way every time.
            c.setRequestProperty("Accept-Encoding", "gzip");
            if (!hasUa) c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36");
            String body = r.optString("body", "");
            if (!body.isEmpty() && !method.equals("GET") && !method.equals("HEAD")) {
                byte[] data = android.util.Base64.decode(body, android.util.Base64.DEFAULT);
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(data.length);
                try (OutputStream os = c.getOutputStream()) { os.write(data); }
            }
            int status = c.getResponseCode();
            InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
            String enc = c.getContentEncoding();
            if (in != null && enc != null && enc.equalsIgnoreCase("gzip")) in = new java.util.zip.GZIPInputStream(in);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (in != null) {
                byte[] buf = new byte[16384]; int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                in.close();
            }
            JSONObject rh = new JSONObject();
            for (Map.Entry<String, List<String>> e : c.getHeaderFields().entrySet()) {
                if (e.getKey() == null || e.getValue() == null || e.getValue().isEmpty()) continue;
                String key = e.getKey().toLowerCase(java.util.Locale.ROOT);
                if (key.equals("content-encoding") || key.equals("content-length") || key.equals("transfer-encoding")) continue; // the body is already decoded
                rh.put(key, e.getValue().get(e.getValue().size() - 1));
            }
            done(id, status, rh.toString(), android.util.Base64.encodeToString(out.toByteArray(), android.util.Base64.NO_WRAP), "");
        } catch (Throwable t) {
            done(id, 0, "{}", "", String.valueOf(t.getMessage() != null ? t.getMessage() : t.toString()));
        } finally {
            if (c != null) c.disconnect();
        }
    }
}
