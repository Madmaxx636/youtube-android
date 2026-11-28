package app.youtube.android;

import android.content.Context;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;

/**
 * Lets yt-dlp use the WebView's JavaScript engine for its "challenge solver" step. On the phone yt-dlp's own engine (QuickJS, an
 * interpreter) needs about 25 seconds for it; the WebView's (V8, compiled) needs a few. A small yt-dlp plugin posts the solver script
 * here, the page runs it, and what it prints comes back. If anything fails, yt-dlp falls back to its own engine.
 */
final class JscServer {
    interface Runner { String run(String script) throws Exception; }

    private static final String PLUGIN = String.join("\n",
        "import os, urllib.request",
        "from yt_dlp.extractor.youtube.jsc._builtin.ejs import EJSBaseJCP",
        "from yt_dlp.extractor.youtube.jsc.provider import JsChallengeProviderError, register_preference, register_provider",
        "",
        "_HERE = os.path.dirname(os.path.abspath(__file__))",
        "_INFO = os.path.join(os.path.dirname(os.path.dirname(_HERE)), 'server')",
        "",
        "",
        "@register_provider",
        "class WebViewJCP(EJSBaseJCP):",
        "    PROVIDER_NAME = 'webview'",
        "    JS_RUNTIME_NAME = 'quickjs'",
        "    BUG_REPORT_LOCATION = 'the app that embeds yt-dlp'",
        "",
        "    def _run_js_runtime(self, stdin, /):",
        "        try:",
        "            port, token = open(_INFO).read().split()",
        "            req = urllib.request.Request(f'http://127.0.0.1:{port}/solve', data=stdin.encode('utf-8'), method='POST', headers={'X-Token': token})",
        "            with urllib.request.urlopen(req, timeout=150) as r:",
        "                return r.read().decode('utf-8')",
        "        except Exception as e:",
        "            raise JsChallengeProviderError(f'The WebView solver failed: {e}')",
        "",
        "",
        "@register_preference(WebViewJCP)",
        "def preference(provider, requests):",
        "    return 900",
        "");

    private final File dir;
    private final String token;
    private final Runner runner;
    private ServerSocket server;

    JscServer(Context app, Runner runner) {
        this.dir = new File(app.getFilesDir(), "ytplugins/webview");
        this.runner = runner;
        byte[] b = new byte[12]; new SecureRandom().nextBytes(b);
        StringBuilder sb = new StringBuilder(); for (byte x : b) sb.append(String.format("%02x", x));
        this.token = sb.toString();
    }

    /** The folder to hand to yt-dlp with --plugin-dirs. */
    File pluginsRoot() { return dir.getParentFile(); }

    void start() {
        try {
            File ext = new File(dir, "yt_dlp_plugins/extractor"); ext.mkdirs();
            write(new File(ext, "webview_jsc.py"), PLUGIN);
            server = new ServerSocket(0, 4, InetAddress.getByAddress(new byte[] { 127, 0, 0, 1 }));
            write(new File(dir, "server"), server.getLocalPort() + " " + token);
        } catch (Throwable t) {
            AppLog.write("WARN", "jsc", "could not start: " + t); return;
        }
        Thread t = new Thread(() -> {
            while (!server.isClosed()) {
                try { final Socket s = server.accept(); new Thread(() -> handle(s), "jsc-conn").start(); }
                catch (Throwable e) { if (server.isClosed()) return; }
            }
        }, "jsc-server");
        t.setDaemon(true); t.start();
    }

    private static void write(File f, String text) throws Exception {
        try (FileOutputStream o = new FileOutputStream(f)) { o.write(text.getBytes(StandardCharsets.UTF_8)); }
    }

    private void handle(Socket s) {
        try (Socket sock = s) {
            sock.setSoTimeout(30000);
            InputStream in = sock.getInputStream();
            ByteArrayOutputStream head = new ByteArrayOutputStream();
            int b, state = 0;
            while ((b = in.read()) >= 0) {   // headers end at a blank line
                head.write(b);
                state = (b == '\r' && (state == 0 || state == 2)) ? state + 1 : (b == '\n' && (state == 1 || state == 3)) ? state + 1 : 0;
                if (state == 4) break;
                if (head.size() > 16384) return;
            }
            String h = head.toString("UTF-8");
            int len = 0; boolean ok = false;
            for (String line : h.split("\r\n")) {
                String l = line.toLowerCase(java.util.Locale.ROOT);
                if (l.startsWith("content-length:")) len = Integer.parseInt(line.substring(15).trim());
                if (l.startsWith("x-token:") && line.substring(8).trim().equals(token)) ok = true;
            }
            OutputStream out = sock.getOutputStream();
            if (!ok || len <= 0 || len > 64 * 1024 * 1024) { out.write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n".getBytes()); return; }
            byte[] body = new byte[len]; int got = 0;
            while (got < len) { int n = in.read(body, got, len - got); if (n < 0) return; got += n; }
            sock.setSoTimeout(0);
            try {
                long t0 = System.currentTimeMillis();
                byte[] res = runner.run(new String(body, StandardCharsets.UTF_8)).getBytes(StandardCharsets.UTF_8);
                android.util.Log.d("YTdlp", "WebView solved the challenges in " + (System.currentTimeMillis() - t0) + " ms");
                out.write(("HTTP/1.1 200 OK\r\nContent-Length: " + res.length + "\r\n\r\n").getBytes()); out.write(res);
            } catch (Throwable e) {
                byte[] msg = String.valueOf(e).getBytes(StandardCharsets.UTF_8);
                out.write(("HTTP/1.1 500 Error\r\nContent-Length: " + msg.length + "\r\n\r\n").getBytes()); out.write(msg);
            }
            out.flush();
        } catch (Throwable ignored) { }
    }
}
