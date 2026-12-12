package app.youtube.android;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/** Cover pictures for Android Auto, which takes them from the phone rather than from the web. Only YouTube's picture servers. */
public final class ArtProvider extends ContentProvider {
    private static final String AUTHORITY = "app.youtube.android.art";

    static Uri address(String web) {
        return new Uri.Builder().scheme("content").authority(AUTHORITY).appendQueryParameter("u", web).build();
    }

    private static boolean pictureServer(String web) {
        if (web == null) return false;
        Uri u = Uri.parse(web);
        String h = u.getHost();
        return "https".equals(u.getScheme()) && h != null && (h.endsWith(".ytimg.com") || h.endsWith(".ggpht.com") || h.endsWith(".googleusercontent.com"));
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        String web = uri.getQueryParameter("u");
        if (!"r".equals(mode) || !pictureServer(web) || getContext() == null) throw new FileNotFoundException();
        try {
            File dir = new File(getContext().getCacheDir(), "carart");
            dir.mkdirs();
            StringBuilder name = new StringBuilder();
            for (byte b : MessageDigest.getInstance("SHA-1").digest(web.getBytes("UTF-8"))) name.append(String.format("%02x", b & 0xff));
            File f = new File(dir, name.toString());
            if (!f.isFile()) fetch(web, f, dir);
            return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY);
        } catch (Exception e) {
            throw new FileNotFoundException(e.getMessage());
        }
    }

    private static void fetch(String web, File to, File dir) throws Exception {
        File[] old = dir.listFiles();
        if (old != null && old.length > 300) for (File f : old) f.delete();
        File part = File.createTempFile("art", ".part", dir);
        HttpURLConnection c = (HttpURLConnection) new URL(web).openConnection();
        c.setConnectTimeout(8000);
        c.setReadTimeout(8000);
        c.setInstanceFollowRedirects(false);
        try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(part)) {
            byte[] buf = new byte[16384];
            int n, total = 0;
            while ((n = in.read(buf)) > 0) {
                total += n;
                if (total > 4 * 1024 * 1024) throw new Exception("too large");
                out.write(buf, 0, n);
            }
            if (c.getResponseCode() != 200 || total == 0) throw new Exception("no picture");
        } catch (Exception e) {
            part.delete();
            throw e;
        } finally {
            c.disconnect();
        }
        if (!part.renameTo(to)) part.delete();
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return "image/jpeg"; }
    @Override public Cursor query(Uri u, String[] p, String s, String[] a, String o) { return null; }
    @Override public Uri insert(Uri u, ContentValues v) { return null; }
    @Override public int delete(Uri u, String s, String[] a) { return 0; }
    @Override public int update(Uri u, ContentValues v, String s, String[] a) { return 0; }
}
