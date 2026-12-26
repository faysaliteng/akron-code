//! The sealed text as Electron's `safeStorage` writes it, without the question where the key comes from. Checked in the sources of the version the app ships
//! (Electron 43.8.11, Chromium 150.0.7871.250): shell/browser/api/electron_api_safe_storage.cc, and components/os_crypt/sync/os_crypt_{mac.mm,win.cc,linux.cc},
//! which Electron puts back into Chromium with patches/chromium/revert_oscrypt_remove_sync_backend.patch.
//!
//! | system  | text                            | key                                                                        |
//! |---------|---------------------------------|----------------------------------------------------------------------------|
//! | macOS   | `v10` + AES-128-CBC             | PBKDF2-HMAC-SHA1(password, "saltysalt", 1003 rounds), 16 bytes             |
//! | Linux   | `v11` + AES-128-CBC             | the same with 1 round                                                      |
//! | Linux   | `v10` + AES-128-CBC             | the same with the password "peanuts", which everybody knows: only opened   |
//! | Windows | `v10` + nonce(12) + AES-256-GCM | 32 random bytes; they lie in `Local State`, sealed by DPAPI                |
//!
//! With CBC the first block is mixed with 16 blanks and the end is filled up as in PKCS#7. The password is text (16 random bytes as base64) and goes into
//! PBKDF2 as that text. Nothing sealed is nothing, but on Windows, where even an empty text has its nonce and its tag.
// From SwoopDive's crate `seal` (branch sw-seal, 41edd6f), where it is tried against a real Electron on all three systems.
use aes::Aes128;
use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit};
use cbc::cipher::{block_padding::Pkcs7, BlockModeDecrypt, BlockModeEncrypt, KeyIvInit};
use zeroize::Zeroizing;

pub type Secret = Zeroizing<Vec<u8>>;
const SALT: &[u8] = b"saltysalt";
const BLANKS: [u8; 16] = [b' '; 16];
const NONCE: usize = 12;

/// What seals and opens, once the system has given it out.
#[derive(Clone)]
pub enum Key {
    Mac(Zeroizing<[u8; 16]>),
    /// `None`: there is no keyring. Then only what is not really sealed (`v10`) can be opened, and nothing is sealed.
    Linux(Option<Zeroizing<[u8; 16]>>),
    Windows(Zeroizing<[u8; 32]>),
}

/// Why a sealed text cannot be opened: it is not one, or it is damaged, or it was sealed with another key. These cannot be told apart in every case.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Broken { NotSealed, Damaged, NoKey }

fn derive(password: &[u8], rounds: u32) -> Zeroizing<[u8; 16]> { let mut k = Zeroizing::new([0; 16]); pbkdf2::pbkdf2_hmac::<sha1::Sha1>(password, SALT, rounds, k.as_mut()); k }
fn cbc_seal(mark: &[u8; 3], k: &[u8; 16], plain: &[u8]) -> Vec<u8> { let mut out = mark.to_vec(); out.extend(cbc::Encryptor::<Aes128>::new(k.into(), &BLANKS.into()).encrypt_padded_vec::<Pkcs7>(plain)); out }
fn cbc_open(k: &[u8; 16], b: &[u8]) -> Result<Secret, Broken> { cbc::Decryptor::<Aes128>::new(k.into(), &BLANKS.into()).decrypt_padded_vec::<Pkcs7>(b).map(Zeroizing::new).map_err(|_| Broken::Damaged) }

impl Key {
    pub fn mac(password: &[u8]) -> Key { Key::Mac(derive(password, 1003)) }
    pub fn linux(password: Option<&[u8]>) -> Key { Key::Linux(password.map(|p| derive(p, 1))) }
    pub fn windows(raw: &[u8]) -> Option<Key> { Some(Key::Windows(Zeroizing::new(raw.try_into().ok()?))) }

    pub fn seal(&self, plain: &[u8]) -> Result<Vec<u8>, Broken> {
        match self {
            Key::Mac(_) | Key::Linux(Some(_)) if plain.is_empty() => Ok(vec![]),
            Key::Mac(k) => Ok(cbc_seal(b"v10", k, plain)),
            Key::Linux(Some(k)) => Ok(cbc_seal(b"v11", k, plain)),
            Key::Linux(None) => Err(Broken::NoKey),
            Key::Windows(k) => {
                let mut nonce = [0; NONCE]; getrandom::fill(&mut nonce).map_err(|_| Broken::NoKey)?;
                let mut out = b"v10".to_vec(); out.extend(nonce); out.extend(Aes256Gcm::new((&**k).into()).encrypt(&nonce.into(), plain).map_err(|_| Broken::Damaged)?); Ok(out)
            }
        }
    }

    pub fn open(&self, sealed: &[u8]) -> Result<Secret, Broken> {
        if sealed.is_empty() { return Ok(Zeroizing::new(vec![])); }
        let (mark, b) = sealed.split_at_checked(3).ok_or(Broken::NotSealed)?;
        match (self, mark) {
            (Key::Mac(k), b"v10") => cbc_open(k, b),
            (Key::Windows(k), b"v10") => { let (nonce, b) = b.split_at_checked(NONCE).ok_or(Broken::Damaged)?; let nonce: [u8; NONCE] = nonce.try_into().map_err(|_| Broken::Damaged)?; Aes256Gcm::new((&**k).into()).decrypt(&nonce.into(), b).map(Zeroizing::new).map_err(|_| Broken::Damaged) }
            // Once a fault of Chromium sealed with an empty password (crbug.com/40055416): it tries that one last, and so does this.
            (Key::Linux(_), b"v10") => cbc_open(&derive(b"peanuts", 1), b).or_else(|_| cbc_open(&derive(b"", 1), b)),
            (Key::Linux(Some(k)), b"v11") => cbc_open(k, b).or_else(|_| cbc_open(&derive(b"", 1), b)),
            (Key::Linux(None), b"v11") => Err(Broken::NoKey),
            _ => Err(Broken::NotSealed),
        }
    }
}

/// A new password as Chromium makes one: 16 random bytes, written as base64.
#[cfg_attr(windows, allow(dead_code))]
pub fn new_password() -> Result<Zeroizing<String>, getrandom::Error> { use base64::Engine; let mut b = Zeroizing::new([0u8; 16]); getrandom::fill(b.as_mut())?; Ok(Zeroizing::new(base64::engine::general_purpose::STANDARD.encode(b.as_ref()))) }

#[cfg(test)]
mod tests {
    use super::*;
    const TEXT: &str = "{\"openai\":\"made-up\",\"note\":\"grün ✓\"}";

    /// The two keys that stand as bytes in os_crypt_linux.cc.
    #[test]
    fn the_keys_are_chromiums() {
        assert_eq!(*derive(b"peanuts", 1), [0xfd, 0x62, 0x1f, 0xe5, 0xa2, 0xb4, 0x02, 0x53, 0x9d, 0xfa, 0x14, 0x7c, 0xa9, 0x27, 0x27, 0x78]);
        assert_eq!(*derive(b"", 1), [0xd0, 0xd0, 0xec, 0x9c, 0x7d, 0x77, 0xd4, 0x3a, 0xc5, 0x41, 0x87, 0xfa, 0x48, 0x18, 0xd1, 0x7f]);
    }

    #[test]
    fn what_is_sealed_is_opened_on_every_system() {
        for (k, mark) in [(Key::mac(b"cGFzcw=="), b"v10"), (Key::linux(Some(b"cGFzcw==")), b"v11"), (Key::windows(&[7; 32]).unwrap(), b"v10")] {
            for n in [1, 15, 16, 17, 4096, 300_000] { let t = vec![b'x'; n]; let s = k.seal(&t).unwrap(); assert_eq!(&s[..3], mark); assert_eq!(*k.open(&s).unwrap(), t); }
            let s = k.seal(TEXT.as_bytes()).unwrap(); assert_eq!(*k.open(&s).unwrap(), TEXT.as_bytes()); assert!(!s.windows(7).any(|w| w == b"made-up"));
            assert_eq!(k.open(b"").unwrap().len(), 0); let nothing = k.seal(b"").unwrap(); assert_eq!(k.open(&nothing).unwrap().len(), 0); assert_eq!(nothing.is_empty(), !matches!(k, Key::Windows(_)));
            for bad in [&b"v1"[..], b"plain text", b"v12abcdefghijklmnop", &s[..s.len() - 1], &s[..4]] { assert!(k.open(bad).is_err()); }
        }
    }

    #[test]
    fn windows_notices_every_change_and_never_seals_twice_alike() {
        let k = Key::windows(&[9; 32]).unwrap(); let s = k.seal(TEXT.as_bytes()).unwrap(); assert_ne!(s, k.seal(TEXT.as_bytes()).unwrap());
        for i in 3..s.len() { let mut t = s.clone(); t[i] ^= 1; assert_eq!(k.open(&t).unwrap_err(), Broken::Damaged); }
        assert!(Key::windows(&[1; 31]).is_none()); assert_eq!(Key::windows(&[8; 32]).unwrap().open(&s).unwrap_err(), Broken::Damaged);
    }

    /// Without a keyring nothing is written that everybody could read; what lies there from before is still opened.
    #[test]
    fn linux_without_a_keyring() {
        let none = Key::linux(None); assert_eq!(none.seal(b"x").unwrap_err(), Broken::NoKey);
        let plain = cbc_seal(b"v10", &derive(b"peanuts", 1), TEXT.as_bytes()); assert_eq!(*none.open(&plain).unwrap(), TEXT.as_bytes()); assert_eq!(*Key::linux(Some(b"pw")).open(&plain).unwrap(), TEXT.as_bytes());
        assert_eq!(none.open(&Key::linux(Some(b"pw")).seal(b"x").unwrap()).unwrap_err(), Broken::NoKey);
        let fault = cbc_seal(b"v11", &derive(b"", 1), TEXT.as_bytes()); assert_eq!(*Key::linux(Some(b"pw")).open(&fault).unwrap(), TEXT.as_bytes());
    }

    #[test]
    fn a_new_password_is_24_letters_of_base64() { let (a, b) = (new_password().unwrap(), new_password().unwrap()); assert_eq!(a.len(), 24); assert!(a.ends_with("==")); assert_ne!(*a, *b); }
}
