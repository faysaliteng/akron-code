//! The bouncing Dock icon (macOS). The number that ends it again is the caller's, so that he need not wait for ours.

use serde_json::Value;
use tauri::AppHandle;

#[cfg(target_os = "macos")]
pub fn bounce(app: &AppHandle, a: &Value) -> Result<Value, String> {
    use std::collections::HashMap;
    use std::sync::Mutex;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::msg_send;

    static ASKED: Mutex<Option<HashMap<u64, isize>>> = Mutex::new(None);
    const CRITICAL: usize = 0; // NSCriticalRequest: until the person comes
    const INFORMATIONAL: usize = 10; // NSInformationalRequest: once

    let id = a.get("id").and_then(Value::as_u64).ok_or("a number is needed")?;
    let stop = a.get("stop").and_then(Value::as_bool).unwrap_or(false);
    let kind = if a.get("critical").and_then(Value::as_bool).unwrap_or(false) { CRITICAL } else { INFORMATIONAL };
    app.run_on_main_thread(move || {
        let Some(class) = AnyClass::get(c"NSApplication") else { return };
        let mut asked = ASKED.lock().unwrap();
        let asked = asked.get_or_insert_with(HashMap::new);
        // SAFETY: on the main thread; both messages with the types their header gives.
        let _ = crate::ops::held(|| unsafe {
            let ns: Retained<AnyObject> = msg_send![class, sharedApplication];
            if !stop {
                let n: isize = msg_send![&*ns, requestUserAttention: kind]; // 0 while the app is in front: nothing bounces then
                asked.insert(id, n);
            } else if let Some(n) = asked.remove(&id) {
                let _: () = msg_send![&*ns, cancelUserAttentionRequest: n];
            }
        });
    })
    .map_err(|e| e.to_string())?;
    Ok(Value::Null)
}

#[cfg(not(target_os = "macos"))]
pub fn bounce(_: &AppHandle, _: &Value) -> Result<Value, String> {
    Ok(Value::Null)
}
