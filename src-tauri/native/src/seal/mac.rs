//! The key on the Mac: an entry of the Keychain, "<app name> Safe Storage", as Electron 43.8.11 keeps it (shell/browser/electron_browser_main_parts.cc and
//! components/os_crypt/common/keychain_password_mac.mm with patches/chromium/feat_ensure_mas_builds_of_the_same_application_can_use_safestorage.patch): the account is
//! "<app name> Key", in entries of very old versions "<app name>"; the secret is 16 random bytes written as base64.
//!
//! ## When does macOS ask the user?
//!
//! An entry lets in the program that made it. Another one is looked at twice, and has to pass both times, or macOS asks for the password of the Keychain (sources:
//! github.com/apple-oss-distributions/Security, `securityd/src/codesigdb.cpp` CodeSignatures::verify, `acls.cpp` validatePartition, `clientid.cpp` partitionIdForProcess;
//! Apple's Technical Note TN3127 "Inside Code Signing: Requirements"):
//!
//! 1. Does it fulfil the "designated requirement" of the program that made the entry? For an app signed with a Developer ID that is "this bundle id, and this team".
//!    For one with a signature of this Mac only (ad hoc, `-`) it is the hash of that one build.
//! 2. Is it of the same "partition"? For Developer ID, Mac App Store and development certificates of Apple that is `teamid:<team>`. For everything else that is signed, also
//!    with a certificate one has made oneself, it is `cdhash:<hash of this build>`.
//!
//! So: the same bundle id AND the same Developer ID team: no question, whether Electron or Rust is inside. Another bundle id of the same team: one question. Signed on this Mac
//! only, or the entry comes from a version that was (all up to 0.12.4 are ad hoc): one question for every new build. With "Always Allow" macOS writes the program that
//! asked into the entry, with its requirement and its partition; from then on every version with that Developer ID is let in.
//!
//! So that "Allow" (this once) is enough too, a program that was let in after a question puts the same password into an entry of its own, account "<app name> Key 2". It asks
//! for its own from then on. The one of Electron is never changed and never deleted: the old version still finds it.
// From SwoopDive's crate `seal` (branch sw-seal, 41edd6f), where it is tried against a real Electron on all three systems.
use super::{How, Why};
use super::format::{new_password, Key};
use core_foundation::data::CFData;
use security_framework::item::{ItemAddOptions, ItemAddValue, ItemClass};
use security_framework::os::macos::keychain::SecKeychain;
use security_framework::passwords::{generic_password, PasswordOptions};
use std::path::Path;
use zeroize::Zeroizing;

const NOT_FOUND: i32 = -25300; // errSecItemNotFound
const TWICE: i32 = -25299; // errSecDuplicateItem
/// errSecAuthFailed, errSecInteractionNotAllowed, errSecInteractionRequired, errSecUserCanceled: with the windows of the system held back "it would ask", without that "no".
const NO: [i32; 4] = [-25293, -25308, -25315, -128];

type Password = Zeroizing<Vec<u8>>;
fn find(service: &str, account: &str) -> Result<Option<Password>, i32> {
    match generic_password(PasswordOptions::new_generic_password(service, account)) { Ok(p) if p.is_empty() => Err(0), Ok(p) => Ok(Some(Zeroizing::new(p))), Err(e) if e.code() == NOT_FOUND => Ok(None), Err(e) => Err(e.code()) }
}
/// The same, and macOS shows no window: where it would ask, it says so.
fn quietly(service: &str, account: &str) -> Result<Option<Password>, i32> { let _still = SecKeychain::disable_user_interaction().map_err(|e| e.code())?; find(service, account) }
/// A new entry. One that is there already is never written over.
fn add(service: &str, account: &str, password: &[u8]) -> Result<(), i32> {
    ItemAddOptions::new(ItemAddValue::Data { class: ItemClass::generic_password(), data: CFData::from_buffer(password) }).set_service(service).set_account_name(account).add().map_err(|e| e.code())
}
fn failed(code: i32) -> Why { Why::Failed(format!("macOS says {code}")) }

pub fn store() -> &'static str { "keychain" }

pub(crate) fn key(name: &str, _dir: &Path, how: How) -> Result<Key, Why> {
    let service = format!("{name} Safe Storage"); let theirs = format!("{name} Key"); let ours = format!("{name} Key 2"); let mut closed = None;
    for account in [&theirs, &ours, name] {
        match quietly(&service, account) { Ok(Some(p)) => return Ok(Key::mac(&p)), Ok(None) => {} Err(c) if NO.contains(&c) => { closed.get_or_insert(account); } Err(c) => return Err(failed(c)) }
    }
    if let Some(account) = closed {
        if how == How::Quiet { return Err(Why::Asks); }
        return match find(&service, account) { Ok(Some(p)) => { if account != &ours { let _ = add(&service, &ours, &p); } Ok(Key::mac(&p)) } Ok(None) => Err(Why::New(false)), Err(c) if NO.contains(&c) => Err(Why::Refused), Err(c) => Err(failed(c)) };
    }
    if how != How::Make { return Err(Why::New(false)); }
    let p = new_password().map_err(|_| Why::Failed("no random numbers".into()))?;
    match add(&service, &theirs, p.as_bytes()) { Ok(()) | Err(TWICE) => {} Err(c) if NO.contains(&c) => return Err(Why::Refused), Err(c) => return Err(failed(c)) } // twice: another program of ours was quicker, then its key counts
    match find(&service, &theirs) { Ok(Some(p)) => Ok(Key::mac(&p)), Ok(None) => Err(failed(NOT_FOUND)), Err(c) if NO.contains(&c) => Err(Why::Refused), Err(c) => Err(failed(c)) } // read back: what is sealed with a key that was not kept is lost
}
