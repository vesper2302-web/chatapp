import Foundation

/// A validated Xingyu gateway endpoint, mirroring Android's `Endpoint.java`.
/// Only accepts HTTPS URLs or plain HTTP URLs on private LAN / Tailscale IPv4 ranges.
/// Strips query strings and fragments from `home` so tokens are never persisted in UserDefaults.
public struct Endpoint: Equatable, Sendable {
    public enum ValidationError: Error, LocalizedError, Equatable {
        case invalidEndpoint

        public var errorDescription: String? {
            "请输入可信的局域网、组网 IP 链接或 HTTPS 链接"
        }
    }

    public let origin: String
    public let home: String
    public let launch: String

    public static func parse(_ text: String) throws -> Endpoint {
        guard text.count <= 4096 else { throw ValidationError.invalidEndpoint }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let components = URLComponents(string: trimmed),
              let rawScheme = components.scheme,
              let rawHost = components.host,
              !rawHost.isEmpty,
              components.user == nil,
              components.password == nil
        else {
            throw ValidationError.invalidEndpoint
        }

        // Reject empty trailing colon in authority like "http://192.168.1.1:/"
        if let schemeRange = trimmed.range(of: "://") {
            let afterScheme = trimmed[schemeRange.upperBound...]
            let authority = afterScheme.split(maxSplits: 1, omittingEmptySubsequences: false) {
                $0 == "/" || $0 == "?" || $0 == "#"
            }.first ?? ""
            if authority.hasSuffix(":") || authority.contains("@") {
                throw ValidationError.invalidEndpoint
            }
        }

        let scheme = rawScheme.lowercased()
        let host = rawHost.lowercased()

        if let port = components.port, port <= 0 || port > 65535 {
            throw ValidationError.invalidEndpoint
        }

        let isTLS = scheme == "https"
        if !isTLS && !(scheme == "http" && isPrivateIPv4(host)) {
            throw ValidationError.invalidEndpoint
        }

        let defaultPort = isTLS ? 443 : 80
        let standardPort = components.port == nil || components.port == defaultPort
        let origin = "\(scheme)://\(host)\(standardPort ? "" : ":\(components.port!)")"
        let rawPath = components.percentEncodedPath
        let normalizedPath = rawPath.isEmpty ? "/" : rawPath
        let home = origin + normalizedPath

        var launch = home
        if let query = components.percentEncodedQuery {
            launch += "?\(query)"
        }
        if let fragment = components.percentEncodedFragment {
            launch += "#\(fragment)"
        }

        return Endpoint(origin: origin, home: home, launch: launch)
    }

    public func owns(_ address: String) -> Bool {
        guard let other = try? Endpoint.parse(address) else { return false }
        return other.origin == origin
    }

    public static func isPrivateIPv4(_ host: String) -> Bool {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return false }
        var octets: [Int] = []
        octets.reserveCapacity(4)
        for part in parts {
            let s = String(part)
            guard !s.isEmpty, s.count <= 3, s.allSatisfy({ $0.isASCII && $0.isNumber }) else {
                return false
            }
            if s.count > 1 && s.hasPrefix("0") { return false }
            guard let val = Int(s), val >= 0 && val <= 255 else { return false }
            octets.append(val)
        }
        let a = octets[0]
        let b = octets[1]
        return a == 10
            || (a == 192 && b == 168)
            || (a == 172 && b >= 16 && b <= 31)
            || (a == 100 && b >= 64 && b <= 127)
    }
}
