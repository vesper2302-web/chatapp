package local.xingyu.mobile;
public class EndpointTest {
    static void check(boolean pass) { if (!pass) throw new AssertionError(); }
    public static void main(String[] args) {
        Endpoint e = Endpoint.parse("http://192.168.1.8:19310/#token=fixture");
        check(e.home.equals("http://192.168.1.8:19310/"));
        check(e.launch.endsWith("#token=fixture"));
        check(e.owns("http://192.168.1.8:19310/a"));
        check(!e.owns("http://192.168.1.8:19311/"));
        check(!e.owns("https://192.168.1.8:19310/"));
        check(Endpoint.parse("http://100.64.2.1:6088/app?key=x").home.equals("http://100.64.2.1:6088/app"));
        check(Endpoint.parse("https://chat.example:443/group/").owns("https://chat.example/x"));
        for (String s : new String[]{"http://192.168.1.1.example","http://10.0.0.1@evil.example",
            "http://100.128.0.1","file:///data/test","javascript:void(0)","http://8.8.8.8",
            "http://192.168.0.1:0","http://172.32.0.1","http://10.0.0.999","https://x:99000"}) {
            try { Endpoint.parse(s); throw new AssertionError(); } catch (IllegalArgumentException expected) {}
        }
        System.out.println("Endpoint checks passed");
    }
}
