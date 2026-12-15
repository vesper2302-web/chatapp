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
            sources: ["Endpoint.swift"]
        ),
        .testTarget(
            name: "XingyuTests",
            dependencies: ["XingyuCore"],
            path: "XingyuTests"
        ),
    ]
)
