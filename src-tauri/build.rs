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
    tauri_build::build()
}
