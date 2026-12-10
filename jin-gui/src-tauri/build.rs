fn main() {
    tauri_build::build();

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        cc::Build::new()
            .file("src/macos_maps_navigation_proxy.m")
            .flag("-fobjc-arc")
            .compile("jin_macos_maps_navigation_proxy");
        println!("cargo:rerun-if-changed=src/macos_maps_navigation_proxy.m");
    }
}
