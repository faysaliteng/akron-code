//! The key on Windows: 32 random bytes, sealed by Windows for this user (DPAPI) and kept in the data folder, in the file `Local State` under `os_crypt.encrypted_key`:
//! base64 of "DPAPI" and the sealed key (components/os_crypt/sync/os_crypt_win.cc of Electron 43.8.11). The rest of that file belongs to Chromium and stays as it is.
//! Nobody is ever asked. What cannot be opened any more (another user, a password that an administrator has reset) is put aside as `Local State.unread`, not
//! written over as Chromium does it: a key that is only lost for today can be put back.
// From SwoopDive's crate `seal` (branch sw-seal, 41edd6f), where it is tried against a real Electron on all three systems.
use super::{How, Why};
use super::format::Key;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::path::Path;
use windows_sys::Win32::Foundation::{GetLastError, LocalFree};
use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_AUDIT, CRYPT_INTEGER_BLOB};
use zeroize::{Zeroize, Zeroizing};

pub const FILE: &str = "Local State";
const MARK: &[u8] = b"DPAPI";

fn blob(b: &[u8]) -> CRYPT_INTEGER_BLOB { CRYPT_INTEGER_BLOB { cbData: b.len() as u32, pbData: b.as_ptr() as *mut u8 } }
/// Takes what Windows has given out, and gives its memory back, emptied.
unsafe fn taken(out: CRYPT_INTEGER_BLOB) -> Zeroizing<Vec<u8>> { let s = std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize); let v = Zeroizing::new(s.to_vec()); s.zeroize(); LocalFree(out.pbData as _); v }
fn protect(b: &[u8]) -> Result<Zeroizing<Vec<u8>>, u32> {
    let title: Vec<u16> = "Akron Code\0".encode_utf16().collect(); let mut out = blob(&[]);
    // SAFETY: both blobs live through the call, and `out` is ours to free when it says yes.
    unsafe { if CryptProtectData(&blob(b), title.as_ptr(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_AUDIT, &mut out) == 0 { Err(GetLastError()) } else { Ok(taken(out)) } }
}
fn unprotect(b: &[u8]) -> Result<Zeroizing<Vec<u8>>, u32> {
    let mut out = blob(&[]);
    // SAFETY: as above.
    unsafe { if CryptUnprotectData(&blob(b), std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), 0, &mut out) == 0 { Err(GetLastError()) } else { Ok(taken(out)) } }
}

pub fn store() -> &'static str { "dpapi" }

pub(crate) fn key(_name: &str, dir: &Path, how: How) -> Result<Key, Why> {
    let file = dir.join(FILE); let text = match std::fs::read(&file) { Ok(t) => t, Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![], Err(e) => return Err(Why::Failed(format!("{FILE}: {:?}", e.kind()))) };
    let mut state: Value = serde_json::from_slice(&text).ok().filter(Value::is_object).unwrap_or(Value::Null); let sealed = state["os_crypt"]["encrypted_key"].as_str().map(str::to_owned);
    let spoilt = !text.is_empty() && (state.is_null() || sealed.is_some()); // only true below, where no key came out of it
    if let Some(k) = sealed.and_then(|s| STANDARD.decode(s).ok()).and_then(|b| unprotect(b.strip_prefix(MARK)?).ok()).and_then(|k| Key::windows(&k)) { return Ok(k); }
    if how != How::Make { return Err(Why::New(false)); }
    let mut raw = Zeroizing::new([0u8; 32]); getrandom::fill(raw.as_mut()).map_err(|_| Why::Failed("no random numbers".into()))?;
    let mut b = MARK.to_vec(); b.extend_from_slice(&protect(raw.as_ref()).map_err(|c| Why::Failed(format!("Windows says {c}")))?);
    if spoilt { super::aside(&file).map_err(|e| Why::Failed(format!("{FILE}: {:?}", e.kind())))?; }
    if state.is_null() { state = json!({}); } if !state["os_crypt"].is_object() { state["os_crypt"] = json!({}); }
    state["os_crypt"]["encrypted_key"] = json!(STANDARD.encode(b)); state["os_crypt"]["audit_enabled"] = json!(true);
    std::fs::create_dir_all(dir).and_then(|()| super::write(&file, state.to_string().as_bytes())).map_err(|e| Why::Failed(format!("{FILE}: {:?}", e.kind())))?;
    Key::windows(raw.as_ref()).ok_or_else(|| Why::Failed("no key".into()))
}
