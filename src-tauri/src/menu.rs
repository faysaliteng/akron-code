//! Electron menu templates (`Menu.buildFromTemplate`) as Tauri menus. The back end sends the template as
//! JSON with an `id` on every clickable item; a click comes back to it as `menu {id}` and runs the item's
//! `click` there. Electron roles become the matching predefined items (Edit menu, Quit, and so on).

use serde_json::{json, Value};
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Wry};

use crate::bridge;

type Item = Box<dyn IsMenuItem<Wry>>;

fn s<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(|x| x.as_str())
}

/// The name that the back end gives an entry. It sends an empty one for an entry that only has a role: that entry
/// gets its role's own name ("Copy", "Quit Akron Code") and not an empty row.
fn name(v: &Value) -> Option<&str> {
    s(v, "label").filter(|l| !l.trim().is_empty())
}

fn accel(v: &Value) -> Option<String> {
    s(v, "accelerator").map(|a| a.replace("CmdOrCtrl", "CmdOrCtrl"))
}

fn role_item(app: &AppHandle, role: &str, label: Option<&str>) -> tauri::Result<Option<Item>> {
    let r = role.to_ascii_lowercase();
    let it: Item = match r.as_str() {
        "undo" => Box::new(PredefinedMenuItem::undo(app, label)?),
        "redo" => Box::new(PredefinedMenuItem::redo(app, label)?),
        "cut" => Box::new(PredefinedMenuItem::cut(app, label)?),
        "copy" => Box::new(PredefinedMenuItem::copy(app, label)?),
        "paste" => Box::new(PredefinedMenuItem::paste(app, label)?),
        "pasteandmatchstyle" => Box::new(PredefinedMenuItem::paste(app, label.or(Some("Paste and Match Style")))?),
        "selectall" => Box::new(PredefinedMenuItem::select_all(app, label)?),
        "minimize" => Box::new(PredefinedMenuItem::minimize(app, label)?),
        "zoom" => Box::new(PredefinedMenuItem::maximize(app, label)?),
        "close" => Box::new(PredefinedMenuItem::close_window(app, label)?),
        "quit" => Box::new(MenuItem::with_id(app, "__quit", label.unwrap_or("Quit Akron Code"), true, Some("CmdOrCtrl+Q"))?),
        "hide" => Box::new(PredefinedMenuItem::hide(app, label)?),
        "hideothers" => Box::new(PredefinedMenuItem::hide_others(app, label)?),
        "unhide" => Box::new(PredefinedMenuItem::show_all(app, label)?),
        "services" => Box::new(PredefinedMenuItem::services(app, label)?),
        "togglefullscreen" => Box::new(PredefinedMenuItem::fullscreen(app, label)?),
        "about" => Box::new(PredefinedMenuItem::about(app, label, None)?),
        "front" | "window" => return Ok(None),
        "reload" | "forcereload" => Box::new(MenuItem::with_id(app, "__reload", label.unwrap_or("Reload"), true, Some("CmdOrCtrl+R"))?),
        "toggledevtools" => Box::new(MenuItem::with_id(app, "__devtools", label.unwrap_or("Toggle Developer Tools"), true, Some("Alt+CmdOrCtrl+I"))?),
        "editmenu" => Box::new(edit_menu(app)?),
        "windowmenu" => Box::new(Submenu::with_items(
            app,
            "Window",
            true,
            &[&PredefinedMenuItem::minimize(app, None)?, &PredefinedMenuItem::maximize(app, None)?, &PredefinedMenuItem::close_window(app, None)?],
        )?),
        "appmenu" => Box::new(app_submenu(app)?),
        _ => return Ok(None),
    };
    Ok(Some(it))
}

fn edit_menu(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )
}

fn app_submenu(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    Submenu::with_items(
        app,
        "Akron Code",
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "__quit", "Quit Akron Code", true, Some("CmdOrCtrl+Q"))?,
        ],
    )
}

fn build_items(app: &AppHandle, template: &Value) -> tauri::Result<Vec<Item>> {
    let mut out: Vec<Item> = Vec::new();
    for v in template.as_array().cloned().unwrap_or_default() {
        if v.get("visible").and_then(|x| x.as_bool()) == Some(false) {
            continue;
        }
        let label = name(&v);
        let enabled = v.get("enabled").and_then(|x| x.as_bool()).unwrap_or(true);
        let typ = s(&v, "type").unwrap_or("normal");
        if typ == "separator" {
            out.push(Box::new(PredefinedMenuItem::separator(app)?));
            continue;
        }
        if let Some(sub) = v.get("submenu").filter(|x| x.is_array()) {
            let items = build_items(app, sub)?;
            let refs: Vec<&dyn IsMenuItem<Wry>> = items.iter().map(|b| b.as_ref()).collect();
            out.push(Box::new(Submenu::with_items(app, label.unwrap_or(""), enabled, &refs)?));
            continue;
        }
        if let Some(role) = s(&v, "role") {
            if let Some(it) = role_item(app, role, label)? {
                out.push(it);
            }
            continue;
        }
        let id = s(&v, "id").unwrap_or("").to_string();
        let text = label.unwrap_or("");
        let acc = accel(&v);
        if typ == "checkbox" || typ == "radio" {
            let checked = v.get("checked").and_then(|x| x.as_bool()).unwrap_or(false);
            let it = CheckMenuItem::with_id(app, &id, text, enabled, checked, acc.as_deref())
                .or_else(|_| CheckMenuItem::with_id(app, &id, text, enabled, checked, None::<&str>))?;
            out.push(Box::new(it));
        } else {
            let it = MenuItem::with_id(app, &id, text, enabled, acc.as_deref())
                .or_else(|_| MenuItem::with_id(app, &id, text, enabled, None::<&str>))?;
            out.push(Box::new(it));
        }
    }
    Ok(out)
}

pub fn build_menu(app: &AppHandle, template: &Value) -> Result<Menu<Wry>, String> {
    let items = build_items(app, template).map_err(|e| e.to_string())?;
    let refs: Vec<&dyn IsMenuItem<Wry>> = items.iter().map(|b| b.as_ref()).collect();
    Menu::with_items(app, &refs).map_err(|e| e.to_string())
}

/// The application menu. Without one, macOS's WebView gets no Cmd+C / Cmd+V / Cmd+Z at all, so a missing
/// template gets the standard app + Edit + Window menus.
pub fn build_app_menu(app: &AppHandle, template: Option<&Value>) -> Result<Menu<Wry>, String> {
    match template.filter(|t| t.as_array().map(|a| !a.is_empty()).unwrap_or(false)) {
        Some(t) => build_menu(app, t),
        None => {
            let wm = role_item(app, "windowMenu", None).map_err(|e| e.to_string())?.unwrap();
            let am = app_submenu(app).map_err(|e| e.to_string())?;
            let em = edit_menu(app).map_err(|e| e.to_string())?;
            Menu::with_items(app, &[&am, &em, wm.as_ref()]).map_err(|e| e.to_string())
        }
    }
}

pub fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    let id = event.id().0.as_str();
    match id {
        "__quit" => bridge::notify(app, json!({ "t": "app", "e": "quit-requested" })),
        "__reload" => {
            for (_, w) in tauri::Manager::webview_windows(app) {
                if w.is_focused().unwrap_or(false) {
                    let _ = w.reload();
                }
            }
        }
        "__devtools" => {
            #[cfg(any(debug_assertions, feature = "devtools"))]
            for (_, w) in tauri::Manager::webview_windows(app) {
                if w.is_focused().unwrap_or(false) {
                    if w.is_devtools_open() { w.close_devtools() } else { w.open_devtools() }
                }
            }
        }
        _ => bridge::notify(app, json!({ "t": "menu", "id": id })),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_entry_without_a_name_gets_the_name_of_its_role() {
        // As the back end sends them: { role: 'quit' } arrives with an empty label.
        assert_eq!(name(&json!({ "role": "quit", "label": "" })), None);
        assert_eq!(name(&json!({ "role": "copy" })), None);
        assert_eq!(name(&json!({ "role": "copy", "label": "Copy link" })), Some("Copy link"));
    }
}
