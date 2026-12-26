fn main() {
    // The WebView bundle (electron/preload.js + the bridge) is made by `node scripts/tauri/prep.js`, which
    // `tauri dev` / `tauri build` run first. A bare `cargo check` on a fresh checkout gets a placeholder.
    let gen = std::path::Path::new("gen/preload.js");
    if !gen.exists() {
        std::fs::create_dir_all("gen").ok();
        std::fs::write(gen, "/* placeholder: run `node scripts/tauri/prep.js` */\n").ok();
        println!("cargo:warning=src-tauri/gen/preload.js was missing; run `npm run tauri:prep`");
    }
    println!("cargo:rerun-if-changed=gen/preload.js");
    // The digest of the app part's file list (scripts/tauri/seal.js). Empty in a checkout that was never staged; such a
    // shell starts only as a development build (src/seal.rs).
    println!("cargo:rerun-if-changed=gen/seal.txt");
    println!("cargo:rustc-env=AKRON_APP_SEAL={}", std::fs::read_to_string("gen/seal.txt").unwrap_or_default().trim());
    // The tests of the shell are a program too, and Windows does not start one that asks for the newer window controls
    // without a manifest. tauri-build gives a manifest only to the app; here the linker puts the same one into both.
    let mut attributes = tauri_build::Attributes::new();
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        let manifest = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("windows-app.manifest");
        println!("cargo:rerun-if-changed=windows-app.manifest");
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
        attributes = attributes.windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
    }
    tauri_build::try_build(attributes).expect("tauri-build failed")
}
