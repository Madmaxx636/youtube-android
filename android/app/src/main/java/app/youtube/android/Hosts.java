package app.youtube.android;

import java.net.URI;
import java.net.URL;
import java.util.Locale;

/**
 * Whether an address really belongs to one of a few servers. Android's own address parser (android.net.Uri) and the one that makes the
 * connection (java.net.URL) have disagreed about odd addresses (a backslash or an "@" before the host), so a check made with one could
 * pass an address the other connects somewhere else. Here the connecting parser decides, and a second, stricter one must agree.
 */
final class Hosts {
    private Hosts() { }

    /** True for an https address whose host ends with one of the suffixes (each starting with a dot, such as ".googlevideo.com"). */
    static boolean https(String address, String... suffixes) {
        if (address == null) return false;
        try {
            URL u = new URL(address);
            if (!"https".equals(u.getProtocol()) || u.getUserInfo() != null || (u.getPort() != -1 && u.getPort() != 443)) return false;
            String host = u.getHost().toLowerCase(Locale.ROOT);
            // the strict parser reads only the part before the path, where the host is, so unusual characters further on do not matter
            String second = new URI("https://" + u.getAuthority()).getHost();
            if (second == null || !host.equals(second.toLowerCase(Locale.ROOT))) return false;
            for (String s : suffixes) if (host.endsWith(s)) return true;
            return false;
        } catch (Exception e) {
            return false;
        }
    }
}
