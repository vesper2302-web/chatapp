package local.xingyu.mobile;

import java.net.URI;
import java.util.Locale;

/** A user-chosen page, independent of the chat server's API and pairing format. */
final class Endpoint {
    final String origin;
    final String home;
    final String launch;
    private Endpoint(URI uri) {
        String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        int port = uri.getPort();
        if (port == 0 || port > 65535 || uri.getRawAuthority().endsWith(":")) throw invalid();
        boolean tls = scheme.equals("https");
        if (!tls && !(scheme.equals("http") && privateIp(host))) throw invalid();
        boolean standard = port < 0 || port == (tls ? 443 : 80);
        origin = scheme + "://" + host + (standard ? "" : ":" + port);
        String path = uri.getRawPath();
        home = origin + (path.isEmpty() ? "/" : path);
        // Never store or display fragments or query parameters in native preferences.
        launch = home + (uri.getRawQuery() == null ? "" : "?" + uri.getRawQuery())
            + (uri.getRawFragment() == null ? "" : "#" + uri.getRawFragment());
    }

    static Endpoint parse(String text) {
        if (text == null || text.length() > 4096) throw invalid();
        URI u = URI.create(text.trim());
        if (u.getHost() == null || u.getRawUserInfo() != null || u.getScheme() == null) throw invalid();
        return new Endpoint(u);
    }

    boolean owns(String address) {
        try { return origin.equals(parse(address).origin); }
        catch (IllegalArgumentException ignored) { return false; }
    }

    private static boolean privateIp(String host) {
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) return false;
        for (String part : parts) {
            if (!part.matches("0|[1-9][0-9]{0,2}") || Integer.parseInt(part) > 255) return false;
        }
        int a = Integer.parseInt(parts[0]), b = Integer.parseInt(parts[1]);
        return a == 10 || a == 192 && b == 168 || a == 172 && b >= 16 && b <= 31
            || a == 100 && b >= 64 && b <= 127;
    }

    private static IllegalArgumentException invalid() {
        return new IllegalArgumentException("请输入可信的局域网、组网 IP 链接或 HTTPS 链接");
    }
}
