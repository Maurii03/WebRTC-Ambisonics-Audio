// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "swift-bridge",
    platforms: [.macOS(.v11)],
    dependencies: [
        .package(
            url: "https://github.com/mbientlab/MetaWear-Swift-Combine-SDK",
            branch: "main"
        )
    ],
    targets: [
        .executableTarget(
            name: "swift-bridge",
            dependencies: [
                .product(name: "MetaWear", package: "MetaWear-Swift-Combine-SDK"),
                .product(name: "MetaWearCpp", package: "MetaWear-Swift-Combine-SDK"),
            ],
            path: "Sources/swift-bridge"
        ),

    ]
)
