// Akron Code, Tauri shell. Keeps a console window off Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    akron_code_lib::run()
}
