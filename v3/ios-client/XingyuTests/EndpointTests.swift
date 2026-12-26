import XCTest
#if canImport(XingyuCore)
@testable import XingyuCore
#endif

final class EndpointTests: XCTestCase {
    func testValidLanTailscaleAndHttpsEndpoints() throws {
        let lan = try Endpoint.parse("http://192.168.1.8:19310/#token=fixture")
        XCTAssertEqual(lan.home, "http://192.168.1.8:19310/")
        XCTAssertTrue(lan.launch.hasSuffix("#token=fixture"))
        XCTAssertTrue(lan.owns("http://192.168.1.8:19310/a"))
        XCTAssertFalse(lan.owns("http://192.168.1.8:19311/"))
        XCTAssertFalse(lan.owns("https://192.168.1.8:19310/"))

        let lanDefaultPort = try Endpoint.parse("HTTP://192.168.1.8:80/")
        XCTAssertEqual(lanDefaultPort.origin, "http://192.168.1.8")
        XCTAssertEqual(lanDefaultPort.home, "http://192.168.1.8/")

        let ts = try Endpoint.parse("http://100.64.2.1:6088/app?key=x")
        XCTAssertEqual(ts.home, "http://100.64.2.1:6088/app")

        let tls = try Endpoint.parse("https://CHAT.EXAMPLE:443/group/")
        XCTAssertEqual(tls.origin, "https://chat.example")
        XCTAssertTrue(tls.owns("https://chat.example/x"))
    }

    func testRejectsUntrustedOrMalformedEndpoints() {
        let invalid = [
            "",
            "http://192.168.1.1:/",
            "http://192.168.01.1:19310/",
            "http://192.168.1.1.example",
            "http://10.0.0.1@evil.example",
            "http://100.128.0.1",
            "file:///data/test",
            "javascript:void(0)",
            "http://8.8.8.8",
            "http://192.168.0.1:0",
            "http://172.32.0.1",
            "http://10.0.0.999",
            "https://x:99000",
        ]
        for candidate in invalid {
            XCTAssertThrowsError(try Endpoint.parse(candidate), "Should reject \(candidate)")
        }
    }
}
