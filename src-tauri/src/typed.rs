//! What is typed stays as it was typed. WebKit follows the text settings of macOS, and there "smart" quotes and dashes are
//! on from the start: `"` became a curly quote and `--` a long dash, in the message box as in the code. Chromium, and with
//! it the Electron version, does that only when a person asks for it, and it underlines misspelt words. Seen on 27 Dec 2026
//! by scripts/tauri/tour.js. The settings stand in this process alone and are written nowhere.
use objc2_foundation::{NSArgumentDomain, NSDictionary, NSMutableDictionary, NSNumber, NSString, NSUserDefaults};

const OFF: [&str; 5] = [
    "WebAutomaticQuoteSubstitutionEnabled",
    "WebAutomaticDashSubstitutionEnabled",
    "WebAutomaticTextReplacementEnabled",
    "WebAutomaticSpellingCorrectionEnabled",
    "WebSmartInsertDeleteEnabled",
];
const ON: [&str; 1] = ["WebContinuousSpellCheckingEnabled"];

/// Before the first page is made: WebKit reads these once.
pub fn as_typed() {
    let defaults = NSUserDefaults::standardUserDefaults();
    // SAFETY: the domain is a constant of Foundation, and every value is a number, as WebKit expects.
    unsafe {
        let own = NSMutableDictionary::<NSString, objc2::runtime::AnyObject>::dictionaryWithDictionary(&defaults.volatileDomainForName(NSArgumentDomain));
        for (names, value) in [(&OFF[..], false), (&ON[..], true)] {
            for name in names {
                let _: () = objc2::msg_send![&*own, setObject: &*NSNumber::new_bool(value), forKey: &*NSString::from_str(name)];
            }
        }
        let all: &NSDictionary<NSString, objc2::runtime::AnyObject> = &own;
        defaults.setVolatileDomain_forName(all, NSArgumentDomain);
    }
}
