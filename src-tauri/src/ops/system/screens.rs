//! Windows and Linux: a picture of every screen, for Electron's desktopCapturer. computer.js asks for it when its own way
//! (PowerShell, or a tool that this desktop does not have) gave none. macOS: the system's own tool (electron-shim/misc.js).
//! Each picture goes into a file of the folder that the back end names; it reads and removes them. A screen without a
//! picture is in the list too, as in Electron.

use std::path::Path;

use serde_json::{json, Value};
use tauri::AppHandle;

pub fn shoot(app: &AppHandle, a: &Value) -> Result<Value, String> {
    let dir = a.get("dir").and_then(Value::as_str).filter(|d| Path::new(d).is_dir()).ok_or("no folder for the pictures")?;
    let mut out = Vec::new();
    for (i, m) in app.available_monitors().map_err(|e| e.to_string())?.iter().enumerate() {
        let (at, size) = (m.position(), m.size());
        let file = Path::new(dir).join(format!("screen-{}", i + 1));
        out.push(match one(app, [at.x, at.y, size.width as i32, size.height as i32], m.scale_factor(), &file) {
            Ok(()) => json!({ "id": i + 1, "file": file, "width": size.width, "height": size.height }),
            Err(e) => json!({ "id": i + 1, "error": e }),
        });
    }
    Ok(json!(out))
}

/// Blue, green, red and a full fourth byte for each dot, from the top.
#[cfg(windows)]
fn one(_: &AppHandle, [x, y, w, h]: [i32; 4], _: f64, file: &Path) -> Result<(), String> {
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, SRCCOPY,
    };
    if w <= 0 || h <= 0 {
        return Err("a screen without a size".into());
    }
    let mut dots = vec![0u8; w as usize * h as usize * 4];
    let done = unsafe {
        let screen = GetDC(None);
        let mem = CreateCompatibleDC(Some(screen));
        let map = CreateCompatibleBitmap(screen, w, h);
        let was = SelectObject(mem, map.into());
        let copied = BitBlt(mem, 0, 0, w, h, Some(screen), x, y, SRCCOPY | CAPTUREBLT);
        SelectObject(mem, was);
        let head = BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() };
        let mut info = BITMAPINFO { bmiHeader: head, ..Default::default() };
        let rows = if copied.is_ok() { GetDIBits(mem, map, 0, h as u32, Some(dots.as_mut_ptr().cast()), &mut info, DIB_RGB_COLORS) } else { 0 };
        let _ = DeleteObject(map.into());
        let _ = DeleteDC(mem);
        ReleaseDC(None, screen);
        copied.map(|()| rows).map_err(|e| e.to_string())?
    };
    if done != h {
        return Err("Windows gave no picture of the screen".into());
    }
    dots.chunks_exact_mut(4).for_each(|d| d[3] = 255);
    std::fs::write(file, dots).map_err(|e| e.to_string())
}

/// A PNG. X11 shows everything to every program; on Wayland the desktop keeps it, and there is no picture.
#[cfg(target_os = "linux")]
fn one(app: &AppHandle, [x, y, w, h]: [i32; 4], scale: f64, file: &Path) -> Result<(), String> {
    use gtk::gdk::{self, prelude::*};
    let (tx, rx) = std::sync::mpsc::channel();
    let by = |v: i32| (f64::from(v) / scale.max(1.0)).round() as i32;
    let at = [by(x), by(y), by(w), by(h)];
    app.run_on_main_thread(move || {
        let took = || {
            let x11 = gdk::Display::default().is_some_and(|d| d.type_().name() == "GdkX11Display");
            let root = gdk::Screen::default().filter(|_| x11).and_then(|s| s.root_window()).ok_or("this desktop shows its screen to no program")?;
            let p = root.pixbuf(at[0], at[1], at[2], at[3]).ok_or("the desktop gave no picture")?;
            p.save_to_bufferv("png", &[]).map_err(|e| e.message().to_string())
        };
        let _ = tx.send(took());
    })
    .map_err(|e| e.to_string())?;
    let png = rx.recv_timeout(std::time::Duration::from_secs(10)).map_err(|_| "the picture took too long".to_string())??;
    std::fs::write(file, png).map_err(|e| e.to_string())
}
