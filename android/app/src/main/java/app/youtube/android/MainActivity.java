package app.youtube.android;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

/**
 * The screen: it shows the app's page (see Page) and handles the parts that need one: the system bars, full screen video,
 * picture in picture, the back button, links, and speech input.
 */
public class MainActivity extends Activity {
    static final int VOICE_REQUEST = 41;

    private Page page;
    private FrameLayout root;
    private View customView;
    private WebChromeClient.CustomViewCallback customCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED);
        root = new FrameLayout(this);
        setContentView(root);
        page = Page.get(this);
        page.attach(this, root);
        edgeToEdge();
        handleIntent(getIntent(), false);
    }

    /** Draws behind the system bars (as the official app does) and tells the page how big the bars are, in CSS pixels. */
    private void edgeToEdge() {
        if (Build.VERSION.SDK_INT < 30) return;
        getWindow().setDecorFitsSystemWindows(false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 29) { getWindow().setNavigationBarContrastEnforced(false); }
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets b = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            android.graphics.Insets ime = insets.getInsets(WindowInsets.Type.ime());
            float d = getResources().getDisplayMetrics().density;
            // with the keyboard open the page shrinks above it instead of the bottom bar's inset
            int bottom = ime.bottom > 0 ? 0 : b.bottom;
            root.setPadding(0, 0, 0, ime.bottom);
            page.setInsets(b.top / d, b.right / d, bottom / d, b.left / d);
            return WindowInsets.CONSUMED;
        });
        root.requestApplyInsets();
    }

    void bars(String bg, boolean darkIcons) {
        int c; try { c = Color.parseColor(bg); } catch (Exception e) { return; }
        if (page.web != null) page.web.setBackgroundColor(c);
        root.setBackgroundColor(c);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController ic = getWindow().getInsetsController();
            if (ic != null) {
                int m = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                ic.setSystemBarsAppearance(darkIcons ? m : 0, m);
            }
        } else {
            getWindow().setStatusBarColor(c); getWindow().setNavigationBarColor(c);
            View d = getWindow().getDecorView(); int f = d.getSystemUiVisibility();
            int m = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | (Build.VERSION.SDK_INT >= 26 ? View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR : 0);
            d.setSystemUiVisibility(darkIcons ? (f | m) : (f & ~m));
        }
    }

    void hideBars(boolean on) {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController ic = getWindow().getInsetsController();
            if (ic == null) return;
            if (on) { ic.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE); ic.hide(WindowInsets.Type.systemBars()); }
            else ic.show(WindowInsets.Type.systemBars());
        } else immersive(on);
    }

    void showCustom(View view, WebChromeClient.CustomViewCallback callback) {
        if (customView != null) { callback.onCustomViewHidden(); return; }
        customView = view; customCallback = callback;
        root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        page.web.setVisibility(View.GONE);
        immersive(true);
    }

    void hideCustom() {
        if (customView == null) return;
        root.removeView(customView); customView = null;
        if (customCallback != null) customCallback.onCustomViewHidden();
        customCallback = null;
        if (page.web != null) page.web.setVisibility(View.VISIBLE);
        immersive(false);
    }

    void keepAwake(boolean on) {
        if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    private volatile boolean pipWanted = false;

    private android.app.PictureInPictureParams pipParams(boolean auto) {
        android.app.PictureInPictureParams.Builder b = new android.app.PictureInPictureParams.Builder().setAspectRatio(new android.util.Rational(16, 9));
        if (Build.VERSION.SDK_INT >= 31) b.setAutoEnterEnabled(auto);
        return b.build();
    }

    /** The page says whether a video is playing in the full player (so leaving the app should shrink it into a floating window). */
    void setPipWanted(boolean on) {
        pipWanted = on;
        if (Build.VERSION.SDK_INT >= 31) { try { setPictureInPictureParams(pipParams(on)); } catch (Exception ignored) { } }
    }

    @Override
    public void onUserLeaveHint() {
        super.onUserLeaveHint();
        // It has to be decided right here: asking the page first is too late, the app is already on its way to the background.
        if (Build.VERSION.SDK_INT >= 26 && pipWanted) {
            try { enterPictureInPictureMode(pipParams(false)); } catch (Exception ignored) { }
        }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean inPip, android.content.res.Configuration cfg) {
        super.onPictureInPictureModeChanged(inPip, cfg);
        page.eval("window.__pip && window.__pip(" + inPip + ")");
    }

    private void immersive(boolean on) {
        View d = getWindow().getDecorView();
        d.setSystemUiVisibility(on
                ? View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                : View.SYSTEM_UI_FLAG_VISIBLE);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent, true);
    }

    /** A YouTube link (or shared text containing one) opens that video inside the app. */
    private void handleIntent(Intent intent, boolean running) {
        if (intent == null) return;
        if ("android.media.action.MEDIA_PLAY_FROM_SEARCH".equals(intent.getAction())) {
            final String query = intent.getStringExtra(android.app.SearchManager.QUERY);
            final String ask = "(function t(n){ if (window.__car) window.__car.search(" + JSONObject.quote(query == null ? "" : query) + "); else if (n < 60) setTimeout(function(){t(n+1)}, 250); })(0)";
            page.web.postDelayed(() -> page.eval(ask), running ? 0 : 400);
            return;
        }
        String text = null;
        if (Intent.ACTION_VIEW.equals(intent.getAction()) && intent.getData() != null) text = intent.getData().toString();
        else if (Intent.ACTION_SEND.equals(intent.getAction())) text = intent.getStringExtra(Intent.EXTRA_TEXT);
        if (text == null) return;
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("(?:v=|youtu\\.be/|/shorts/|/embed/)([\\w-]{11})").matcher(text);
        if (!m.find()) return;
        final String id = m.group(1);
        // The page may still be loading: try again shortly until it can take the call.
        final String js = "(function t(n){ if (window.__openVideo && window.api) window.__openVideo('" + id + "'); else if (n < 60) setTimeout(function(){t(n+1)}, 250); })(0)";
        page.web.postDelayed(() -> page.eval(js), running ? 0 : 400);
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != VOICE_REQUEST || result != RESULT_OK || data == null) return;
        java.util.ArrayList<String> heard = data.getStringArrayListExtra(android.speech.RecognizerIntent.EXTRA_RESULTS);
        if (heard != null && !heard.isEmpty()) page.eval("window.__voice && window.__voice(" + JSONObject.quote(heard.get(0)) + ")");
    }

    @Override
    public void onBackPressed() {
        if (customView != null) { hideCustom(); return; }
        // The page closes menus, leaves full screen and goes back through its own history; when it has nothing to go back to, the app closes.
        if (page.web == null) { moveTaskToBack(true); return; }
        page.web.evaluateJavascript("(window.__back ? window.__back() : false)", value -> {
            if (!"true".equals(value)) { moveTaskToBack(true); }
        });
    }

    @Override
    protected void onDestroy() {
        hideCustom();
        page.detach(this, root);
        super.onDestroy();
    }
}
