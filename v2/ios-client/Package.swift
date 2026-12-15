// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "XingyuCore",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [
        .library(name: "XingyuCore", targets: ["XingyuCore"]),
    ],
    targets: [
        .target(
            name: "XingyuCore",
            path: "Xingyu",
            exclude: [
                "Assets.xcassets",
                "ConnectView.swift",
                "ContentView.swift",
                "Info.plist",
                "QRScannerView.swift",
                "XingyuApp.swift",
                "XingyuWebView.swift",
                "ios-shell.js",
            ],
            sources: ["Endpoint.swift"]
        ),
        .testTarget(
            name: "XingyuTests",
            dependencies: ["XingyuCore"],
            path: "XingyuTests"
        ),
    ]
)
