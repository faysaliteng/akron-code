//! Linux: the clipboard through GTK, because a fresh Ubuntu has no tool for it (macOS and Windows: src-tauri/native, area
//! `clipboard`). Text, HTML and a picture (PNG as base64) in one go, as one copy holds them all.

use std::sync::mpsc::channel;
use std::time::Duration;

use gtk::gdk::{Atom, SELECTION_CLIPBOARD};
use gtk::glib;
use gtk::{Clipboard, TargetEntry, TargetFlags};
use serde_json::{json, Value};
use tauri::AppHandle;

const TEXT: [&str; 5] = ["UTF8_STRING", "text/plain;charset=utf-8", "text/plain", "STRING", "TEXT"];
const WAIT: Duration = Duration::from_secs(3); // the program that holds the clipboard may be stuck

pub fn read(app: &AppHandle) -> Result<Value, String> {
    let (tx, rx) = channel::<(&'static str, Option<String>)>();
    app.run_on_main_thread(move || {
        let board = Clipboard::get(&SELECTION_CLIPBOARD);
        let t = tx.clone();
        board.request_text(move |_, v| drop(t.send(("text", v.map(str::to_string)))));
        let t = tx.clone();
        board.request_contents(&Atom::intern("text/html"), move |_, d| {
            let _ = t.send(("html", (d.length() > 0).then(|| words(&d.data()))));
        });
        board.request_image(move |_, p| {
            let png = p.and_then(|p| p.save_to_bufferv("png", &[]).ok());
            let _ = tx.send(("png", png.map(|b| glib::base64_encode(&b).to_string())));
        });
    })
    .map_err(|e| e.to_string())?;
    let mut out = json!({});
    for _ in 0..3 {
        let (k, v) = rx.recv_timeout(WAIT).map_err(|_| "the clipboard did not answer")?;
        out[k] = json!(v);
    }
    Ok(out)
}

/// HTML on the clipboard is UTF-8 or, from older programs, UTF-16 with its mark in front.
fn words(b: &[u8]) -> String {
    match b {
        [0xff, 0xfe, rest @ ..] => String::from_utf16_lossy(&rest.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>()),
        _ => String::from_utf8_lossy(b).trim_end_matches('\0').to_string(),
    }
}

pub fn write(app: &AppHandle, a: &Value) -> Result<Value, String> {
    let get = |k: &str| a.get(k).and_then(Value::as_str).map(str::to_string);
    let (text, html) = (get("text"), get("html"));
    let png = get("png").map(|b| glib::base64_decode(&b));
    let (tx, rx) = channel();
    app.run_on_main_thread(move || {
        let entry = |name: &str, n| TargetEntry::new(name, TargetFlags::empty(), n);
        let mut targets = vec![];
        if text.is_some() {
            targets.extend(TEXT.map(|t| entry(t, 0)));
        }
        if html.is_some() {
            targets.push(entry("text/html", 1));
        }
        if png.is_some() {
            targets.push(entry("image/png", 2));
        }
        let board = Clipboard::get(&SELECTION_CLIPBOARD);
        if targets.is_empty() {
            board.clear();
            let _ = tx.send(true);
            return;
        }
        let done = board.set_with_data(&targets, move |_, to, n| match (n, &text, &html, &png) {
            (0, Some(t), _, _) => drop(to.set_text(t)),
            (1, _, Some(h), _) => to.set(&Atom::intern("text/html"), 8, h.as_bytes()),
            (2, _, _, Some(p)) => to.set(&Atom::intern("image/png"), 8, p),
            _ => {}
        });
        let _ = tx.send(done);
    })
    .map_err(|e| e.to_string())?;
    match rx.recv_timeout(WAIT) {
        Ok(true) => Ok(json!(true)),
        _ => Err("the clipboard could not be written".into()),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn html_in_both_ways_of_writing() {
        assert_eq!(super::words(b"<b>x</b>\0"), "<b>x</b>");
        assert_eq!(super::words(&[0xff, 0xfe, b'<', 0, b'b', 0]), "<b");
    }
}
