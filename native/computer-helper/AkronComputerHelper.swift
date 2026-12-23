// akron-computer-helper — the native hands of Akron Code's Computer Use on macOS.
//
// A small long-lived process that the app starts once (electron/computer-helper.js)
// and talks to over stdin/stdout, one JSON object per line:
//
//   request:  {"id": 7, "cmd": "click", "x": 410, "y": 220, "button": "left", "clicks": 1}
//   response: {"id": 7, "ok": true, ...}            or {"id": 7, "ok": false, "code": "...", "error": "..."}
//
// It replaces the per-action `osascript` (JXA) round trip: no script file, no new
// process per click, and direct access to the APIs JXA cannot reach well:
//   - Accessibility: the whole tree of every window, read with one IPC per node
//     (AXUIElementCopyMultipleAttributeValues), a time budget instead of a node cap,
//     paged results, and AXPress on the control itself (no pixel maths).
//   - Keyboard: characters are mapped to key codes through the CURRENT input source
//     (TISCopyCurrentKeyboardLayoutInputSource + UCKeyTranslate), so typing works on
//     AZERTY, QWERTZ, Dvorak... Characters with no key are sent as Unicode.
//   - Mouse: CGEventPost at a human pace, flags always cleared (never a Shift-click).
//
// The app falls back to the JXA path when this binary is missing or fails.
// It exits when stdin closes, so it never outlives the app.
//
// Build: scripts/build-computer-helper.sh  (swiftc, universal, ad-hoc signed)
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit

let HELPER_VERSION = "1.6.0" // 1.6.0: `--badge`, `excludePid`

// MARK: - Output

struct HelperError: Error { let code: String; let message: String }
func bad(_ code: String, _ message: String) -> HelperError { HelperError(code: code, message: message) }

func send(_ obj: [String: Any]) {
    let data = (try? JSONSerialization.data(withJSONObject: obj, options: [])) ?? Data("{\"ok\":false,\"code\":\"encode\"}".utf8)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
}

func sleepMs(_ ms: Double) { if ms > 0 { usleep(useconds_t(ms * 1000)) } }
func num(_ v: Any?, _ d: Double = 0) -> Double {
    if let n = v as? NSNumber { return n.doubleValue }
    if let s = v as? String, let n = Double(s) { return n }
    return d
}
func text(_ v: Any?) -> String { (v as? String) ?? (v.map { "\($0)" } ?? "") }

// MARK: - Mouse

let src = CGEventSource(stateID: .hidSystemState)

// Deepdive: Background mode posts events to one process (CGEventPostToPid) so the user's pointer
// is never moved; Drive mode posts to the HID tap as before. `targetPid` is set per request.
var targetPid: pid_t? = nil
var lastPostAt = Date(timeIntervalSince1970: 0)
var lastPostedPoint: CGPoint? = nil
// Every event this helper posts carries this mark in its user-data field, so the input monitor
// (`--monitor`, a second helper process with a listen-only event tap) can tell our events from the
// user's and never pauses Deepdive for its own clicks.
let AKRON_MARK: Int64 = 0x414B524E // "AKRN"
// The mark is a property of the event *source*: every event created from `src` carries it in
// kCGEventSourceUserData all the way through the HID and session taps (a field set on the event
// itself is dropped on the way, as the first build showed).
let _markSet: Void = { src?.userData = AKRON_MARK }()
func postEvent(_ e: CGEvent) {
    _ = _markSet
    lastPostAt = Date()
    if let pid = targetPid { e.postToPid(pid) } else { e.post(tap: .cghidEventTap) }
}

func mouseButton(_ s: String) -> CGMouseButton {
    switch s.lowercased() { case "right", "2": return .right; case "middle", "3": return .center; default: return .left }
}
func mouseTypes(_ b: CGMouseButton) -> (down: CGEventType, up: CGEventType, drag: CGEventType) {
    switch b {
    case .right: return (.rightMouseDown, .rightMouseUp, .rightMouseDragged)
    case .center: return (.otherMouseDown, .otherMouseUp, .otherMouseDragged)
    default: return (.leftMouseDown, .leftMouseUp, .leftMouseDragged)
    }
}
func postMouse(_ type: CGEventType, _ p: CGPoint, _ b: CGMouseButton, clicks: Int64 = 0) {
    if targetPid == nil { lastPostedPoint = p }
    guard let e = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: p, mouseButton: b) else { return }
    e.flags = [] // never inherit a latched Shift/Cmd: that would be a Shift-click
    if clicks > 0 { e.setIntegerValueField(.mouseEventClickState, value: clicks) }
    postEvent(e)
}
func glide(_ req: [String: Any]) {
    guard let path = req["path"] as? [[Any]] else { return }
    for pt in path.prefix(40) where pt.count >= 2 {
        postMouse(.mouseMoved, CGPoint(x: num(pt[0]), y: num(pt[1])), .left)
        sleepMs(11)
    }
}
func clickAt(_ p: CGPoint, button: CGMouseButton, clicks: Int) {
    let t = mouseTypes(button)
    // Like a person: arrive on the target, settle, press ~50 ms, release.
    postMouse(.mouseMoved, p, .left)
    sleepMs(30)
    let n = max(1, min(clicks, 3))
    for c in 1...n {
        postMouse(t.down, p, button, clicks: Int64(c))
        sleepMs(c == n && n == 1 ? 50 : 30)
        postMouse(t.up, p, button, clicks: Int64(c))
        if c < n { sleepMs(30) }
    }
}
func point(_ req: [String: Any], _ kx: String = "x", _ ky: String = "y") -> CGPoint {
    CGPoint(x: num(req[kx]).rounded(), y: num(req[ky]).rounded())
}

// MARK: - Keyboard layout (any layout, not a US table)

struct Stroke { let code: CGKeyCode; let flags: CGEventFlags }
var layoutId = ""
var layoutMap: [String: Stroke] = [:]

func inputSourceString(_ src: TISInputSource, _ key: CFString) -> String {
    guard let p = TISGetInputSourceProperty(src, key) else { return "" }
    return Unmanaged<CFString>.fromOpaque(p).takeUnretainedValue() as String
}
func layoutData(_ src: TISInputSource) -> Data? {
    guard let p = TISGetInputSourceProperty(src, kTISPropertyUnicodeKeyLayoutData) else { return nil }
    return Unmanaged<CFData>.fromOpaque(p).takeUnretainedValue() as Data
}

// Keypad keys type digits too, but some apps treat them differently: use them
// only for characters the main block cannot produce.
let KEYPAD: Set<Int> = [65, 67, 69, 71, 75, 76, 78, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92]

func buildLayoutMap(_ data: Data) -> [String: Stroke] {
    var map: [String: Stroke] = [:]
    let kbType = UInt32(LMGetKbdType())
    // UCKeyTranslate takes the Carbon modifier bits shifted right by 8.
    let mods: [(UInt32, CGEventFlags)] = [
        (0, []),
        (UInt32(shiftKey >> 8) & 0xFF, .maskShift),
        (UInt32(optionKey >> 8) & 0xFF, .maskAlternate),
        (UInt32((shiftKey | optionKey) >> 8) & 0xFF, [.maskShift, .maskAlternate]),
    ]
    data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
        guard let base = raw.baseAddress else { return }
        let layout = base.assumingMemoryBound(to: UCKeyboardLayout.self)
        for keypadRound in [false, true] {
            for (modState, flags) in mods {
                for code in 0..<128 where KEYPAD.contains(code) == keypadRound {
                    var dead: UInt32 = 0
                    var len = 0
                    var chars = [UniChar](repeating: 0, count: 8)
                    let st = UCKeyTranslate(layout, UInt16(code), UInt16(kUCKeyActionDown), modState, kbType,
                                            0, &dead, chars.count, &len, &chars)
                    // A dead key types nothing on its own (it waits for the next key): skip it.
                    if st != noErr || dead != 0 || len == 0 { continue }
                    let s = String(utf16CodeUnits: chars, count: len)
                    if s.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F }) { continue }
                    if map[s] == nil { map[s] = Stroke(code: CGKeyCode(code), flags: flags) }
                }
            }
        }
    }
    map["\n"] = Stroke(code: 36, flags: [])
    map["\r"] = Stroke(code: 36, flags: [])
    map["\t"] = Stroke(code: 48, flags: [])
    return map
}

/** Re-reads the layout only when the user switched input source. */
func refreshLayout() {
    var srcRef = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue()
    if srcRef == nil || layoutData(srcRef!) == nil { srcRef = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue() }
    guard let s = srcRef else { return }
    let id = inputSourceString(s, kTISPropertyInputSourceID)
    if id == layoutId && !layoutMap.isEmpty { return }
    guard let data = layoutData(s) else { return }
    layoutMap = buildLayoutMap(data)
    layoutId = id
}

func postKey(_ code: CGKeyCode, down: Bool, flags: CGEventFlags, unicode: String?) {
    guard let e = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: down) else { return }
    e.flags = flags // set outright: a null-flag event would copy the session's modifiers
    if let u = unicode, !u.isEmpty {
        var utf16 = Array(u.utf16)
        e.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: &utf16)
    }
    postEvent(e)
}
let MOD_CODES: [(CGEventFlags, CGKeyCode)] = [(.maskCommand, 55), (.maskShift, 56), (.maskAlternate, 58), (.maskControl, 59)]
func releaseModifiers(_ flags: CGEventFlags) {
    for (f, code) in MOD_CODES where flags.contains(f) { postKey(code, down: false, flags: [], unicode: nil) }
}

func typeText(_ s: String, keyDelay: Double) -> [String: Any] {
    refreshLayout()
    var mapped = 0, unicodeOnly = 0
    var used: CGEventFlags = []
    for ch in s {
        let str = String(ch)
        if let k = layoutMap[str] {
            mapped += 1
            used.formUnion(k.flags)
            let u: String? = (str == "\n" || str == "\r") ? "\r" : str
            postKey(k.code, down: true, flags: k.flags, unicode: u)
            sleepMs(12) // a real key is held briefly; instant down/up pairs were dropped
            postKey(k.code, down: false, flags: k.flags, unicode: u)
        } else {
            // No key on this layout (emoji, CJK, a dead-key accent): send the text itself.
            unicodeOnly += 1
            postKey(0, down: true, flags: [], unicode: str)
            sleepMs(12)
            postKey(0, down: false, flags: [], unicode: str)
        }
        sleepMs(keyDelay) // human pace: at 6 ms apart Calculator lost random keys
    }
    releaseModifiers(used)
    return ["ok": true, "typed": s.count, "mapped": mapped, "unicodeOnly": unicodeOnly, "layout": layoutId]
}

let NAMED: [String: CGKeyCode] = [
    "return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51, "escape": 53, "esc": 53,
    "capslock": 57, "left": 123, "right": 124, "down": 125, "up": 126, "home": 115, "end": 119,
    "pageup": 116, "pagedown": 121, "forwarddelete": 117, "help": 114,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100,
    "f9": 101, "f10": 109, "f11": 103, "f12": 111, "f13": 105, "f14": 107, "f15": 113,
    "cmd": 55, "command": 55, "meta": 55, "shift": 56, "alt": 58, "option": 58, "ctrl": 59, "control": 59,
]

func pressCombo(_ combo: String, holdMs: Double) throws -> [String: Any] {
    refreshLayout()
    var flags: CGEventFlags = []
    var main = ""
    let parts = combo.lowercased().split(separator: "+").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    for p in parts {
        switch p {
        case "cmd", "command", "meta": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "alt", "option": flags.insert(.maskAlternate)
        case "ctrl", "control": flags.insert(.maskControl)
        default: main = p
        }
    }
    if main.isEmpty { main = parts.last ?? "return" }
    var code: CGKeyCode
    var unicode: String? = nil
    if let c = NAMED[main] {
        code = c
    } else if main.count == 1, let k = layoutMap[main] ?? layoutMap[main.uppercased()] {
        // The key that types this character on the CURRENT layout (cmd+z on AZERTY is
        // not US "z"), with the modifiers that layout needs for it ("?" is Shift+/ on US).
        // No Unicode override: the system translates the key itself, so shift+a is "A".
        code = k.code
        flags.formUnion(k.flags)
    } else if main.count == 1 {
        code = 0
        unicode = main
    } else {
        throw bad("bad_request", "unknown key: \(main)")
    }
    postKey(code, down: true, flags: flags, unicode: unicode)
    sleepMs(holdMs > 0 ? min(holdMs, 10000) : 12)
    postKey(code, down: false, flags: flags, unicode: unicode)
    releaseModifiers(flags)
    return ["ok": true, "code": Int(code), "layout": layoutId]
}

// MARK: - Apps

/// NSWorkspace learns of started, ended and switched apps through the main run loop, which this helper does not run by itself.
func turnRunLoop() {
    if Thread.isMainThread { for _ in 0..<8 where CFRunLoopRunInMode(.defaultMode, 0.002, true) != .handledSource { break } }
}

func runningApp(_ q: String) -> NSRunningApplication? {
    let want = q.trimmingCharacters(in: .whitespaces)
    if want.isEmpty { return frontApp() }
    if let pid = Int32(want), let ra = NSRunningApplication(processIdentifier: pid) { return ra }
    turnRunLoop() // an app started after this helper is not in the list before that
    let apps = NSWorkspace.shared.runningApplications.filter { !$0.isTerminated }
    let lower = want.lowercased().replacingOccurrences(of: ".app", with: "")
    if let hit = apps.first(where: { $0.bundleIdentifier?.lowercased() == want.lowercased() }) { return hit }
    let regular = apps.filter { $0.activationPolicy == .regular }
    if let hit = regular.first(where: { ($0.localizedName ?? "").lowercased() == lower }) { return hit }
    if let hit = apps.first(where: { ($0.localizedName ?? "").lowercased() == lower }) { return hit }
    // The name in the Applications folder can be another one than the app gives itself: "Visual Studio Code" runs as "Code".
    if let hit = regular.first(where: { ($0.bundleURL?.deletingPathExtension().lastPathComponent ?? "").lowercased() == lower }) { return hit }
    return regular.first(where: { ($0.localizedName ?? "").lowercased().contains(lower) })
}
/// The app in front right now. NSWorkspace learns of app switches through the main run loop, which this helper (it
/// blocks on stdin) does not run by itself: without a turn of it here the answer stays the app that was in front
/// when the helper started. Accessibility's focused app is asked first; it needs no run loop.
func frontApp() -> NSRunningApplication? {
    turnRunLoop()
    let sys = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(sys, 0.3)
    var v: CFTypeRef? = nil
    if AXUIElementCopyAttributeValue(sys, kAXFocusedApplicationAttribute as CFString, &v) == .success, let el = v, CFGetTypeID(el) == AXUIElementGetTypeID() {
        var pid: pid_t = 0
        if AXUIElementGetPid(el as! AXUIElement, &pid) == .success, let ra = NSRunningApplication(processIdentifier: pid) { return ra }
    }
    return NSWorkspace.shared.frontmostApplication
}
func appInfo(_ ra: NSRunningApplication?) -> [String: Any] {
    guard let ra = ra else { return [:] }
    return ["name": ra.localizedName ?? "", "bundleId": ra.bundleIdentifier ?? "", "pid": Int(ra.processIdentifier)]
}

// MARK: - Accessibility

func axApp(_ ra: NSRunningApplication) -> AXUIElement {
    let el = AXUIElementCreateApplication(ra.processIdentifier)
    AXUIElementSetMessagingTimeout(el, 1.5) // a hung app must not hang the helper
    // Electron/Chromium only builds the web accessibility tree when asked.
    AXUIElementSetAttributeValue(el, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    return el
}
func axAttr(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var v: AnyObject?
    return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}
func axString(_ v: AnyObject?) -> String {
    if let s = v as? String { return s }
    if let n = v as? NSNumber { return n.stringValue }
    if let a = v as? NSAttributedString { return a.string }
    return ""
}

let NODE_ATTRS: [String] = [
    kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute,
    "AXIdentifier", kAXHelpAttribute, "AXPlaceholderValue", kAXPositionAttribute, kAXSizeAttribute,
    kAXChildrenAttribute, kAXEnabledAttribute,
]

struct AXNode {
    let el: AXUIElement
    let role: String, subrole: String, title: String, desc: String, value: String
    let ident: String, help: String, placeholder: String
    let frame: CGRect?
    let enabled: Bool
    let children: [AXUIElement]
}

/** All the attributes a decision needs in ONE IPC round trip (JXA paid one Apple Event per attribute). */
func readNode(_ el: AXUIElement) -> AXNode {
    var raw: CFArray?
    var vals: [AnyObject?] = Array(repeating: nil, count: NODE_ATTRS.count)
    if AXUIElementCopyMultipleAttributeValues(el, NODE_ATTRS as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &raw) == .success,
       let arr = raw as [AnyObject]? {
        for (i, v) in arr.enumerated() where i < vals.count {
            if CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetType(v as! AXValue) == .axError { continue }
            if v is NSNull { continue }
            vals[i] = v
        }
    }
    var frame: CGRect? = nil
    if let pv = vals[8], let sv = vals[9], CFGetTypeID(pv) == AXValueGetTypeID(), CFGetTypeID(sv) == AXValueGetTypeID() {
        var p = CGPoint.zero, s = CGSize.zero
        AXValueGetValue(pv as! AXValue, .cgPoint, &p)
        AXValueGetValue(sv as! AXValue, .cgSize, &s)
        frame = CGRect(origin: p, size: s)
    }
    return AXNode(el: el, role: axString(vals[0]), subrole: axString(vals[1]), title: axString(vals[2]), desc: axString(vals[3]),
                  value: String(axString(vals[4]).prefix(200)), ident: axString(vals[5]), help: axString(vals[6]),
                  placeholder: axString(vals[7]), frame: frame, enabled: (vals[11] as? Bool) ?? true,
                  children: (vals[10] as? [AXUIElement]) ?? [])
}

struct AXQuery {
    let q: String, role: String
    let includeMenus: Bool
    func roleMatches(_ n: AXNode) -> Bool {
        if role.isEmpty { return true }
        let r = role.lowercased().replacingOccurrences(of: "ax", with: "", options: .anchored)
        return n.role.lowercased().contains(r) || n.subrole.lowercased().contains(r)
    }
    func fields(_ n: AXNode) -> [String] { [n.title, n.desc, n.value, n.ident, n.help, n.placeholder] }
    func textMatches(_ n: AXNode) -> Bool {
        q.isEmpty || fields(n).contains { $0.lowercased().contains(q) }
    }
    func exact(_ n: AXNode) -> Bool {
        !q.isEmpty && fields(n).contains { $0.trimmingCharacters(in: .whitespaces).lowercased() == q }
    }
}

struct WalkResult { var matches: [AXNode] = []; var inspected = 0; var timedOut = false; var exhausted = false }

/**
 * Breadth-first over every window of the app (not only the first), bounded by a
 * time budget instead of the old 400-node / 60-children caps, so a control past
 * the first few hundred elements is reachable. Stops early once `want` matches are in.
 */
func walk(_ app: AXUIElement, _ query: AXQuery, want: Int, budgetMs: Double, stopOnExact: Bool = false) -> WalkResult {
    var res = WalkResult()
    let deadline = Date().addingTimeInterval(budgetMs / 1000)
    var queue: [AXUIElement] = []
    var head = 0
    if let wins = axAttr(app, kAXWindowsAttribute) as? [AXUIElement] { queue.append(contentsOf: wins) }
    if query.includeMenus, let mb = axAttr(app, kAXMenuBarAttribute) { queue.append(mb as! AXUIElement) }
    if queue.isEmpty { queue.append(contentsOf: (axAttr(app, kAXChildrenAttribute) as? [AXUIElement]) ?? []) }
    while head < queue.count {
        if res.matches.count >= want { return res }
        if res.inspected >= 60000 || Date() > deadline { res.timedOut = true; return res }
        let el = queue[head]; head += 1
        res.inspected += 1
        let n = readNode(el)
        if !query.includeMenus && (n.role == "AXMenuBar" || n.role == "AXMenu") { continue }
        queue.append(contentsOf: n.children.prefix(4000))
        if head > 4096 { queue.removeFirst(head); head = 0 } // keep memory flat on huge trees
        guard let fr = n.frame, fr.width > 0, fr.height > 0 else { continue }
        if query.roleMatches(n) && query.textMatches(n) {
            res.matches.append(n)
            if stopOnExact && query.exact(n) { return res } // the exact control: no need to read the rest
        }
    }
    res.exhausted = true
    return res
}

func describe(_ n: AXNode) -> [String: Any] {
    let fr = n.frame ?? .zero
    let x = Int(fr.minX.rounded()), y = Int(fr.minY.rounded()), w = Int(fr.width.rounded()), h = Int(fr.height.rounded())
    var d: [String: Any] = [
        "role": n.role, "title": n.title.isEmpty ? n.desc : n.title, "value": String(n.value.prefix(80)),
        "x": x, "y": y, "width": w, "height": h, "centerX": x + w / 2, "centerY": y + h / 2,
    ]
    if !n.subrole.isEmpty { d["subrole"] = n.subrole }
    if !n.desc.isEmpty { d["description"] = n.desc }
    if !n.ident.isEmpty { d["identifier"] = n.ident }
    if !n.help.isEmpty { d["help"] = String(n.help.prefix(120)) }
    if !n.placeholder.isEmpty { d["placeholder"] = n.placeholder }
    if !n.enabled { d["enabled"] = false }
    return d
}

func targetApp(_ req: [String: Any]) throws -> NSRunningApplication {
    let name = text(req["app"])
    guard let ra = runningApp(name) else { throw bad("not_running", "app not running: \(name)") }
    return ra
}
func requireTrust() throws {
    if !AXIsProcessTrusted() { throw bad("not_trusted", "Akron Code is not trusted for Accessibility (System Settings › Privacy & Security › Accessibility).") }
}
func makeQuery(_ req: [String: Any]) -> AXQuery {
    let role = text(req["role"]).trimmingCharacters(in: .whitespaces)
    return AXQuery(q: text(req["query"]).trimmingCharacters(in: .whitespaces).lowercased(), role: role,
                   includeMenus: (req["includeMenus"] as? Bool) ?? role.lowercased().contains("menu"))
}

func axFind(_ req: [String: Any]) throws -> [String: Any] {
    try requireTrust()
    let ra = try targetApp(req)
    let started = Date()
    let max = Int(min(500, Swift.max(1, num(req["max"], 40))))
    let offset = Int(Swift.max(0, num(req["offset"], 0)))
    let budget = min(15000, Swift.max(200, num(req["budgetMs"], 3000)))
    let r = walk(axApp(ra), makeQuery(req), want: offset + max + 1, budgetMs: budget)
    let page = Array(r.matches.dropFirst(offset).prefix(max))
    let more = r.matches.count > offset + max || (!r.exhausted && r.timedOut)
    var out: [String: Any] = [
        "ok": true, "items": page.map(describe), "inspected": r.inspected, "timedOut": r.timedOut,
        "truncated": more, "elapsedMs": Int(Date().timeIntervalSince(started) * 1000), "app": appInfo(ra),
    ]
    if more { out["nextOffset"] = offset + page.count }
    return out
}

let PRESS_ACTIONS = ["AXPress", "AXConfirm", "AXPick", "AXOpen"]

/**
 * ax_click: press the control through Accessibility first (AXPress needs no
 * pixel maths, no frontmost window and cannot miss); a pixel click at its centre
 * only when the element offers no press action. The result says which path ran.
 */
func axPress(_ req: [String: Any]) throws -> [String: Any] {
    try requireTrust()
    let ra = try targetApp(req)
    let query = makeQuery(req)
    let nth = Int(Swift.max(0, num(req["nth"], 0)))
    let budget = min(15000, Swift.max(200, num(req["budgetMs"], 4000)))
    let r = walk(axApp(ra), query, want: 400, budgetMs: budget, stopOnExact: nth == 0)
    let exact = r.matches.filter { query.exact($0) }
    let pool = exact.isEmpty ? r.matches : exact
    guard nth < pool.count else {
        throw bad("not_found", "No control named \"\(text(req["query"]).isEmpty ? text(req["role"]) : text(req["query"]))\" in \(ra.localizedName ?? "the app") (\(r.inspected) elements read\(r.timedOut ? ", time budget reached" : "")).")
    }
    let n = pool[nth]
    let wantDouble = (req["double"] as? Bool) ?? false
    var actions: [String] = []
    var names: CFArray?
    if AXUIElementCopyActionNames(n.el, &names) == .success, let list = names as? [String] { actions = list }
    if !wantDouble, let action = PRESS_ACTIONS.first(where: { actions.contains($0) }) {
        let err = AXUIElementPerformAction(n.el, action as CFString)
        if err == .success {
            return ["ok": true, "via": "ax-press", "action": action, "item": describe(n), "matches": r.matches.count, "app": appInfo(ra)]
        }
    }
    if (req["allowPixel"] as? Bool) == false {
        throw bad("no_action", "The control offers no press action (actions: \(actions.joined(separator: ", ")))")
    }
    guard let fr = n.frame, fr.width > 0, fr.height > 0 else { throw bad("no_frame", "The control has no on-screen frame to click.") }
    if frontApp()?.processIdentifier != ra.processIdentifier {
        ra.activate(options: [.activateAllWindows]); sleepMs(300)
    }
    clickAt(CGPoint(x: fr.midX.rounded(), y: fr.midY.rounded()), button: .left, clicks: wantDouble ? 2 : 1)
    return ["ok": true, "via": "pixel", "actions": actions, "item": describe(n), "matches": r.matches.count, "app": appInfo(ra)]
}

/** FNV-1a: lets the app compare a field's text before/after without receiving it. */
func fnv(_ s: String) -> String {
    var h: UInt64 = 0xcbf29ce484222325
    for b in s.utf8 { h ^= UInt64(b); h = h &* 0x100000001b3 }
    return String(h, radix: 16)
}

/** A cheap "did anything change?" signal for see → act → check: focus, window, field value. */
func signal(_ req: [String: Any]) -> [String: Any] {
    let front = frontApp()
    var out: [String: Any] = ["ok": true, "front": appInfo(front)]
    guard AXIsProcessTrusted() else { out["trusted"] = false; return out }
    let ra = text(req["app"]).isEmpty ? front : runningApp(text(req["app"]))
    if let ra = ra {
        let app = axApp(ra)
        if let w = axAttr(app, kAXFocusedWindowAttribute) {
            let win = w as! AXUIElement
            out["window"] = axString(axAttr(win, kAXTitleAttribute))
        }
        out["windows"] = (axAttr(app, kAXWindowsAttribute) as? [AXUIElement])?.count ?? 0
        if let f = axAttr(app, kAXFocusedUIElementAttribute) {
            let el = f as! AXUIElement
            let n = readNode(el)
            let full = axString(axAttr(el, kAXValueAttribute))
            out["focused"] = ["role": n.role, "title": n.title.isEmpty ? n.desc : n.title, "valueHash": fnv(full), "valueLen": full.count]
            if let sel = axAttr(el, kAXSelectedTextRangeAttribute), CFGetTypeID(sel) == AXValueGetTypeID() {
                var range = CFRange(location: 0, length: 0)
                if AXValueGetValue(sel as! AXValue, .cfRange, &range) { out["selection"] = [range.location, range.length] }
            }
        }
    }
    return out
}

// MARK: - Deepdive: whole-tree snapshots with element handles (phase 1)
//
// `ax_tree` reads one app's accessibility tree (every window, breadth-first, time
// budget) and keeps the AXUIElement handles under a snapshot id, so the app can
// give the model short element ids ("e12") and later act on that very element
// with `ax_node` (press, focus, set value...) without finding it by name again.
// Only the newest MAX_SNAPSHOTS snapshots are held; an older id answers snap_gone.

let MAX_SNAPSHOTS = 4
var snapshots: [String: [AXUIElement]] = [:]
var snapshotOrder: [String] = []
var snapshotCounter = 0

func storeSnapshot(_ els: [AXUIElement]) -> String {
    snapshotCounter += 1
    let id = "s\(snapshotCounter)"
    snapshots[id] = els
    snapshotOrder.append(id)
    while snapshotOrder.count > MAX_SNAPSHOTS { snapshots.removeValue(forKey: snapshotOrder.removeFirst()) }
    return id
}

func actionNames(_ el: AXUIElement) -> [String] {
    var names: CFArray?
    if AXUIElementCopyActionNames(el, &names) == .success, let list = names as? [String] { return list }
    return []
}

/// One node of a snapshot as the app receives it; empty fields are left out to keep the lines short.
func snapNodeDict(_ n: AXNode, index: Int, parent: Int, depth: Int, focused: Bool, actions: [String]) -> [String: Any] {
    var d: [String: Any] = ["i": index, "p": parent, "d": depth, "role": n.role]
    if let fr = n.frame {
        d["x"] = Int(fr.minX.rounded()); d["y"] = Int(fr.minY.rounded())
        d["w"] = Int(fr.width.rounded()); d["h"] = Int(fr.height.rounded())
    }
    if !n.subrole.isEmpty { d["subrole"] = n.subrole }
    if !n.title.isEmpty { d["title"] = String(n.title.prefix(120)) }
    if !n.desc.isEmpty { d["desc"] = String(n.desc.prefix(120)) }
    if !n.value.isEmpty { d["value"] = String(n.value.prefix(120)) }
    if !n.ident.isEmpty { d["ident"] = n.ident }
    if !n.placeholder.isEmpty { d["placeholder"] = n.placeholder }
    if !n.enabled { d["enabled"] = false }
    if focused { d["focused"] = true }
    if !actions.isEmpty { d["actions"] = actions.map { $0.hasPrefix("AX") ? String($0.dropFirst(2)) : $0 } }
    return d
}

func axTree(_ req: [String: Any]) throws -> [String: Any] {
    try requireTrust()
    let started = Date()
    let name = text(req["app"])
    let ra: NSRunningApplication
    if name.isEmpty {
        guard let f = frontApp() else { throw bad("no_front", "no frontmost app") }
        ra = f
    } else {
        ra = try targetApp(req)
    }
    let budget = min(15000, Swift.max(200, num(req["budgetMs"], 2500)))
    let maxNodes = Int(min(20000, Swift.max(50, num(req["maxNodes"], 3000))))
    let includeMenus = (req["includeMenus"] as? Bool) ?? false
    let focusedWindowOnly = (req["focusedWindowOnly"] as? Bool) ?? false
    let deadline = Date().addingTimeInterval(budget / 1000)
    let app = axApp(ra)
    var focusedEl: AXUIElement? = nil
    if let f = axAttr(app, kAXFocusedUIElementAttribute) { focusedEl = (f as! AXUIElement) }
    var roots: [AXUIElement] = []
    if focusedWindowOnly, let w = axAttr(app, kAXFocusedWindowAttribute) { roots.append(w as! AXUIElement) }
    else if let wins = axAttr(app, kAXWindowsAttribute) as? [AXUIElement] { roots.append(contentsOf: wins) }
    if includeMenus, let mb = axAttr(app, kAXMenuBarAttribute) { roots.append(mb as! AXUIElement) }
    if roots.isEmpty { roots.append(contentsOf: (axAttr(app, kAXChildrenAttribute) as? [AXUIElement]) ?? []) }
    var els: [AXUIElement] = []
    var parents: [Int] = []
    var depths: [Int] = []
    for r in roots { els.append(r); parents.append(-1); depths.append(0) }
    var nodes: [[String: Any]] = []
    var head = 0
    var timedOut = false
    var truncated = false
    // Round 21: every password field the walk meets is reported on its own, so the app masks it even when
    // its element list is capped, and the focused control is described even when it lies outside the walk.
    var secureFrames: [[String: Int]] = []
    var focusSeen = false
    while head < els.count {
        if Date() > deadline { timedOut = true; break }
        if head >= maxNodes { truncated = true; break }
        let el = els[head]
        let n = readNode(el)
        let parent = parents[head], depth = depths[head]
        if !includeMenus && (n.role == "AXMenuBar" || n.role == "AXMenu") { head += 1; continue }
        let visible = n.frame.map { $0.width > 0 && $0.height > 0 } ?? false
        let acts = visible ? actionNames(el) : []
        let focused = focusedEl.map { CFEqual($0, el) } ?? false
        if focused { focusSeen = true }
        if (n.role == "AXSecureTextField" || n.subrole == "AXSecureTextField"), let fr = n.frame, fr.width > 0, fr.height > 0 {
            secureFrames.append(["x": Int(fr.minX.rounded()), "y": Int(fr.minY.rounded()), "w": Int(fr.width.rounded()), "h": Int(fr.height.rounded())])
        }
        nodes.append(snapNodeDict(n, index: head, parent: parent, depth: depth, focused: focused, actions: acts))
        for c in n.children.prefix(2000) { els.append(c); parents.append(head); depths.append(depth + 1) }
        head += 1
    }
    let snap = storeSnapshot(els)
    var out: [String: Any] = [
        "ok": true, "snap": snap, "nodes": nodes, "inspected": head, "timedOut": timedOut, "truncated": truncated,
        "elapsedMs": Int(Date().timeIntervalSince(started) * 1000), "app": appInfo(ra),
        "secureFrames": secureFrames, "focusKnown": focusedEl != nil,
    ]
    if let fe = focusedEl {
        let fn = readNode(fe)
        var f: [String: Any] = ["role": fn.role, "subrole": fn.subrole, "inTree": focusSeen,
                                "secure": fn.role == "AXSecureTextField" || fn.subrole == "AXSecureTextField"]
        if !fn.title.isEmpty { f["title"] = String(fn.title.prefix(120)) }
        if !fn.desc.isEmpty { f["desc"] = String(fn.desc.prefix(120)) }
        if !fn.placeholder.isEmpty { f["placeholder"] = String(fn.placeholder.prefix(120)) }
        if let fr = fn.frame { f["x"] = Int(fr.minX.rounded()); f["y"] = Int(fr.minY.rounded()); f["w"] = Int(fr.width.rounded()); f["h"] = Int(fr.height.rounded()) }
        out["focus"] = f
    }
    if let w = axAttr(app, kAXFocusedWindowAttribute) { out["focusedWindow"] = axString(axAttr(w as! AXUIElement, kAXTitleAttribute)) }
    return out
}

let NODE_ACTIONS: [String: String] = [
    "press": "AXPress", "confirm": "AXConfirm", "pick": "AXPick", "open": "AXOpen", "showMenu": "AXShowMenu",
    "raise": "AXRaise", "increment": "AXIncrement", "decrement": "AXDecrement", "cancel": "AXCancel",
]

/// Act on one element of a held snapshot. `refresh` only re-reads it (the app checks it is still the same control).
func axNode(_ req: [String: Any]) throws -> [String: Any] {
    try requireTrust()
    let snap = text(req["snap"])
    guard let els = snapshots[snap] else { throw bad("snap_gone", "snapshot \(snap) is no longer held (take a new one)") }
    let idx = Int(num(req["index"], -1))
    guard idx >= 0 && idx < els.count else { throw bad("bad_index", "no element \(idx) in snapshot \(snap)") }
    let el = els[idx]
    let n = readNode(el)
    let acts = actionNames(el)
    // A node with no role and no frame any more was destroyed by its app: say so instead of acting on a ghost.
    if n.role.isEmpty && n.frame == nil { throw bad("stale", "element \(idx) of \(snap) is gone") }
    let action = text(req["action"]).isEmpty ? "press" : text(req["action"])
    var out: [String: Any] = ["ok": true, "snap": snap, "index": idx,
                              "node": snapNodeDict(n, index: idx, parent: -1, depth: 0, focused: false, actions: acts)]
    switch action {
    case "refresh":
        return out
    case "text":
        // The whole text of one element (its last 20,000 characters), to check a result against the screen. Never a password field.
        if n.role == "AXSecureTextField" || n.subrole == "AXSecureTextField" { throw bad("secure", "a password field is never read") }
        var v: CFTypeRef? = nil
        AXUIElementCopyAttributeValue(el, kAXValueAttribute as CFString, &v)
        out["text"] = String(((v as? String) ?? "").suffix(20000))
        return out
    case "focus":
        let err = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        if err != .success { throw bad("ax_error", "could not focus the element (AXError \(err.rawValue))") }
        out["via"] = "ax-focus"
        return out
    case "setValue":
        let v = text(req["value"])
        let err = AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, v as CFTypeRef)
        if err != .success { throw bad("ax_error", "could not set the value (AXError \(err.rawValue))") }
        out["via"] = "ax-set-value"
        out["valueLen"] = v.count
        return out
    default:
        guard let wanted = NODE_ACTIONS[action] else { throw bad("bad_action", "unknown node action: \(action)") }
        var chosen = wanted
        if !acts.contains(wanted) {
            // Menu items confirm, pop-ups pick, rows open: for "press" take the first press-like action offered.
            guard action == "press", let alt = PRESS_ACTIONS.first(where: { acts.contains($0) }) else {
                throw bad("no_action", "the element offers no \(wanted) (actions: \(acts.joined(separator: ", ")))")
            }
            chosen = alt
        }
        let err = AXUIElementPerformAction(el, chosen as CFString)
        if err != .success { throw bad("ax_error", "\(chosen) failed (AXError \(err.rawValue))") }
        out["via"] = "ax-action"
        out["action"] = chosen
        return out
    }
}

// MARK: - Deepdive: user-priority interrupt
//
// `activity` answers "has the user touched the mouse or keyboard since the helper last posted an
// event?" without an event tap: the HID source's idle times (seconds since the last event of a
// kind) are compared with the moment of our own last post, and the pointer's real position is
// compared with where we last put it. Any real user input pauses Deepdive at once.
func idleMs(_ t: CGEventType) -> Int {
    Int(CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: t) * 1000)
}
func activity(_ req: [String: Any]) -> [String: Any] {
    // Round 21: a run starts (or resumes) from where the pointer is now. Without this a Computer Use click
    // from minutes ago left `lastPostedPoint` behind and every later probe read "the user moved the mouse".
    if (req["rebaseline"] as? Bool) == true { lastPostedPoint = nil }
    let sincePost = Int(Date().timeIntervalSince(lastPostAt) * 1000)
    let mouse = idleMs(.mouseMoved), key = idleMs(.keyDown), click = idleMs(.leftMouseDown), scroll = idleMs(.scrollWheel)
    let cursor = NSEvent.mouseLocation
    // NSEvent.mouseLocation is bottom-left based; CGEvents are top-left based on the main display.
    let mainH = NSScreen.screens.first?.frame.height ?? 0
    let cur = CGPoint(x: cursor.x, y: mainH - cursor.y)
    var pointerMoved = false
    if let p = lastPostedPoint { pointerMoved = hypot(cur.x - p.x, cur.y - p.y) > 8 }
    // A user event is one that happened at least 80 ms after our own last post (our posts count as events too).
    // ...and recent: older than `windowMs` (default 1200) it is history, not an interrupt. Without the window the
    // very first probe of a session counted every keystroke the user ever typed as an interrupt (hand test, 19 Dec).
    let margin = 80
    let windowMs = Int(min(120000, Swift.max(200, num(req["windowMs"], 1200))))
    let newest = min(mouse, min(key, min(click, scroll)))
    let userInput = newest < windowMs && (sincePost > margin) && (newest + margin < sincePost)
    return ["ok": true, "sincePostMs": sincePost, "mouseIdleMs": mouse, "keyIdleMs": key, "clickIdleMs": click, "scrollIdleMs": scroll,
            "cursor": ["x": Int(cur.x.rounded()), "y": Int(cur.y.rounded())], "pointerMoved": pointerMoved, "userInput": userInput || (pointerMoved && sincePost > margin)]
}


// MARK: - Live perception (ScreenCaptureKit)
//
// `watch_start` opens one ScreenCaptureKit stream of the main display (or of one app's windows when a
// pid is given), downscaled, a few frames per second. Each frame is reduced to a 32×18 mean-luma grid;
// the number of cells that moved against the previous frame is the change signal ("is the screen still
// moving?") and costs no process spawn and no PNG. The latest frame stays in memory only (never on
// disk) and is handed out by `frame` as a JPEG when the planner wants to see pixels. `watch_status`
// reports the change clock; `watch_stop` ends the stream.
final class WatchState {
    let lock = NSLock()
    var frames = 0
    var grid: [UInt8] = []
    var changedCells = 0
    var lastChangeAt = Date()
    var lastFrameAt = Date(timeIntervalSince1970: 0)
    var width = 0, height = 0
    var bgra: [UInt8] = []       // latest frame, BGRA, kept only in memory
    var changeFrame = 0          // the last frame with a change the luma grid sees (a blinking caret is not one)
    var keptFrame = 0            // the id (frame count) of the kept pixels, so a command can say which picture it was based on
    var keptAt = Date(timeIntervalSince1970: 0)
    var pointsW = 0.0, pointsH = 0.0
    var originX = 0.0, originY = 0.0   // 1.5.0: a cropped capture's top-left in screen points
    var fps = 0.0
    var error = ""
}
let watch = WatchState()
var watchStream: AnyObject? = nil
var watchOutput: AnyObject? = nil

func lumaGrid(_ base: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int) -> [UInt8] {
    let gw = 32, gh = 18
    var sums = [Double](repeating: 0, count: gw * gh)
    var counts = [Int](repeating: 0, count: gw * gh)
    let step = Swift.max(1, Swift.min(w / gw, h / gh) / 6)
    var y = 0
    while y < h {
        let gy = Swift.min(gh - 1, y * gh / h)
        var x = 0
        while x < w {
            let gx = Swift.min(gw - 1, x * gw / w)
            let i = y * stride + x * 4
            let l = 0.114 * Double(base[i]) + 0.587 * Double(base[i + 1]) + 0.299 * Double(base[i + 2])
            sums[gy * gw + gx] += l; counts[gy * gw + gx] += 1
            x += step
        }
        y += step
    }
    return (0..<(gw * gh)).map { counts[$0] > 0 ? UInt8(Swift.min(255, Int(sums[$0] / Double(counts[$0])))) : 0 }
}

@available(macOS 12.3, *)
final class WatchOutput: NSObject, SCStreamOutput, SCStreamDelegate {
    func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, let pb = CMSampleBufferGetImageBuffer(sb) else { return }
        // A frame whose status is not "complete" (idle screen) carries no new pixels.
        if let atts = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
           let st = atts.first?[.status] as? Int, st != SCFrameStatus.complete.rawValue { return }
        CVPixelBufferLockBaseAddress(pb, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(pb) else { return }
        let w = CVPixelBufferGetWidth(pb), h = CVPixelBufferGetHeight(pb), stride = CVPixelBufferGetBytesPerRow(pb)
        let p = base.assumingMemoryBound(to: UInt8.self)
        let g = lumaGrid(p, w, h, stride)
        watch.lock.lock(); defer { watch.lock.unlock() }
        var changed = 0
        if watch.grid.count == g.count { for i in 0..<g.count where abs(Int(watch.grid[i]) - Int(g[i])) > 10 { changed += 1 } } else { changed = g.count }
        watch.grid = g
        watch.frames += 1
        watch.lastFrameAt = Date()
        watch.changedCells = changed
        if changed > 0 { watch.lastChangeAt = Date(); watch.changeFrame = watch.frames }
        // Every new picture is kept (one copy; the previous one is released): a single typed digit is too small for
        // the luma grid, and a picture that lacked it would show the model an old result.
        do {
            var copy = [UInt8](repeating: 0, count: w * h * 4)
            copy.withUnsafeMutableBytes { dst in
                for row in 0..<h { memcpy(dst.baseAddress! + row * w * 4, p + row * stride, w * 4) }
            }
            watch.bgra = copy; watch.width = w; watch.height = h
            watch.keptFrame = watch.frames; watch.keptAt = watch.lastFrameAt
        }
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) {
        watch.lock.lock(); watch.error = "\(error)"; watch.lock.unlock()
    }
}

func watchStart(_ req: [String: Any]) throws -> [String: Any] {
    guard #available(macOS 12.3, *) else { throw bad("unsupported", "ScreenCaptureKit needs macOS 12.3") }
    if watchStream != nil { return ["ok": true, "already": true] }
    let fps = Swift.max(1, Swift.min(30, num(req["fps"], 4)))
    let scale = Swift.max(0.1, Swift.min(1, num(req["scale"], 0.25)))
    let pid = Int(num(req["pid"], 0))
    let excludeBundle = text(req["excludeBundle"])
    let sem = DispatchSemaphore(value: 0)
    var content: SCShareableContent? = nil
    var err: Error? = nil
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { c, e in content = c; err = e; sem.signal() }
    if sem.wait(timeout: .now() + 5) == .timedOut { throw bad("timeout", "ScreenCaptureKit did not answer (Screen Recording permission?)") }
    if let e = err { throw bad("sck", "\(e)") }
    guard let c = content, let display = c.displays.first else { throw bad("no_display", "no display to capture") }
    let filter: SCContentFilter
    if pid > 0, let app = c.applications.first(where: { Int($0.processID) == pid }) {
        filter = SCContentFilter(display: display, including: [app], exceptingWindows: [])
    } else {
        // Never capture Akron's own overlay (the HUD) into the frame the model sees.
        // `excludePid`: the same for Deepdive's own badge (`--badge`), a process without a bundle.
        let excludePid = Int(num(req["excludePid"], 0))
        let excluded = c.windows.filter { w in
            (!excludeBundle.isEmpty && w.owningApplication?.bundleIdentifier == excludeBundle) || (excludePid > 0 && Int(w.owningApplication?.processID ?? 0) == excludePid)
        }
        filter = SCContentFilter(display: display, excludingWindows: excluded)
    }
    let cfg = SCStreamConfiguration()
    // 1.5.0: `crop` {x,y,w,h} in screen points scopes the frames to one rectangle (the target's front window), so
    // the model sees only that app and nothing beside it; frames then carry the crop's origin.
    var ox = 0.0, oy = 0.0, cw = Double(display.width), ch = Double(display.height)
    if let crop = req["crop"] as? [String: Any], num(crop["w"]) >= 40, num(crop["h"]) >= 40 {
        let x = Swift.max(0, Swift.min(Double(display.width) - 40, num(crop["x"]))), y = Swift.max(0, Swift.min(Double(display.height) - 40, num(crop["y"])))
        cw = Swift.min(Double(display.width) - x, num(crop["w"])); ch = Swift.min(Double(display.height) - y, num(crop["h"]))
        ox = x; oy = y
        cfg.sourceRect = CGRect(x: x, y: y, width: cw, height: ch)
    }
    // `maxSide`: the picture's long side in pixels (up to the Retina 2x), so a small window stays readable.
    let maxSide = num(req["maxSide"])
    let outScale = maxSide > 0 ? Swift.max(0.1, Swift.min(2, maxSide / Swift.max(cw, ch))) : scale
    cfg.width = Int(cw * outScale); cfg.height = Int(ch * outScale)
    cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
    cfg.pixelFormat = kCVPixelFormatType_32BGRA
    cfg.showsCursor = false
    cfg.queueDepth = 3
    let out = WatchOutput()
    let stream = SCStream(filter: filter, configuration: cfg, delegate: out)
    try stream.addStreamOutput(out, type: .screen, sampleHandlerQueue: DispatchQueue(label: "akron.watch"))
    // Cleared before the stream starts: a still screen sends one frame only, and it must not be thrown away.
    watch.lock.lock()
    watch.frames = 0; watch.changeFrame = 0; watch.keptFrame = 0; watch.width = 0; watch.height = 0; watch.grid = []; watch.changedCells = 0; watch.lastChangeAt = Date(); watch.bgra = []; watch.error = ""
    watch.pointsW = cw; watch.pointsH = ch; watch.originX = ox; watch.originY = oy; watch.fps = fps
    watch.lock.unlock()
    let sem2 = DispatchSemaphore(value: 0)
    var startErr: Error? = nil
    stream.startCapture { e in startErr = e; sem2.signal() }
    // On a loaded Mac the "started" callback can come late or never while the frames already flow: a frame counts too.
    let giveUp = Date().addingTimeInterval(8)
    var started = false
    while !started {
        if sem2.wait(timeout: .now() + 0.05) == .success { started = true; break }
        watch.lock.lock(); started = watch.frames > 0; watch.lock.unlock()
        if !started && Date() > giveUp { stream.stopCapture { _ in }; throw bad("timeout", "the screen stream did not start") }
    }
    if let e = startErr { throw bad("sck", "\(e)") }
    watchStream = stream; watchOutput = out
    return ["ok": true, "fps": fps, "width": cfg.width, "height": cfg.height, "pointsWidth": cw, "pointsHeight": ch, "originX": ox, "originY": oy, "scope": ox > 0 || oy > 0 || cw < Double(display.width) || ch < Double(display.height) ? "window" : pid > 0 ? "app" : "display"]
}
func watchStop() -> [String: Any] {
    guard #available(macOS 12.3, *) else { return ["ok": true, "stopped": false] }
    guard let s = watchStream as? SCStream else { return ["ok": true, "stopped": false] }
    let sem = DispatchSemaphore(value: 0)
    s.stopCapture { _ in sem.signal() }
    _ = sem.wait(timeout: .now() + 3)
    watchStream = nil; watchOutput = nil
    watch.lock.lock(); watch.bgra = []; watch.grid = []; watch.lock.unlock()
    return ["ok": true, "stopped": true]
}
func watchStatus() -> [String: Any] {
    watch.lock.lock(); defer { watch.lock.unlock() }
    let now = Date()
    return ["ok": true, "watching": watchStream != nil, "frames": watch.frames, "changedCells": watch.changedCells,
            "stillMs": Int(now.timeIntervalSince(watch.lastChangeAt) * 1000), "frameAgeMs": watch.frames > 0 ? Int(now.timeIntervalSince(watch.lastFrameAt) * 1000) : -1,
            "fps": watch.fps, "width": watch.width, "height": watch.height, "pointsWidth": watch.pointsW, "pointsHeight": watch.pointsH, "originX": watch.originX, "originY": watch.originY, "error": watch.error,
            "changeId": watch.changeFrame, "frameId": watch.keptFrame, "capturedAt": Int(watch.keptAt.timeIntervalSince1970 * 1000)]
}

// MARK: - Hit test (the live mode's grounding)
// `hit` {x, y[, pid]}: the accessibility element under a screen point, read once, held as a one-element
// snapshot so `ax_node` can press it by its own action. The live planner names pixels of a frame; this
// snaps the pixel to the control under it when there is one (the one place Deepdive can be more exact
// than a pixel click).
func axHit(_ req: [String: Any]) throws -> [String: Any] {
    try requireTrust()
    let x = Float(num(req["x"])), y = Float(num(req["y"]))
    let pid = Int(num(req["pid"], 0))
    let root: AXUIElement = pid > 0 ? AXUIElementCreateApplication(pid_t(pid)) : AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(root, 1.0)
    var hitEl: AXUIElement? = nil
    let err = AXUIElementCopyElementAtPosition(root, x, y, &hitEl)
    guard err == .success, let el = hitEl else {
        // Nothing under the point: still say which app is in front, so the caller's grant and gate have a name.
        var miss: [String: Any] = ["ok": true, "hit": false, "code": "\(err.rawValue)"]
        if let fa = frontApp() { miss["app"] = appInfo(fa); miss["pid"] = Int(fa.processIdentifier) }
        return miss
    }
    let n = readNode(el)
    var owner: pid_t = 0
    AXUIElementGetPid(el, &owner)
    let acts = actionNames(el)
    let snap = storeSnapshot([el])
    var node = snapNodeDict(n, index: 0, parent: -1, depth: 0, focused: false, actions: acts)
    node["snap"] = snap
    var out: [String: Any] = ["ok": true, "hit": true, "snap": snap, "node": node, "pid": Int(owner)]
    if owner > 0, let ra = NSRunningApplication(processIdentifier: owner) { out["app"] = appInfo(ra) }
    return out
}
/// `rep` redrawn at the given size with a coordinate grid: thin lines every `grid` pixels, each crossing labelled "x,y".
func gridPicture(_ rep: NSBitmapImageRep, width: Int, height: Int, grid: Double, k1000: Bool) throws -> NSBitmapImageRep {
    guard let img = rep.cgImage,
          let out = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
          let g = NSGraphicsContext(bitmapImageRep: out) else { throw bad("encode", "could not resize the picture") }
    let W = Double(width), H = Double(height)
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    NSGraphicsContext.current = g
    g.cgContext.interpolationQuality = .high
    g.cgContext.draw(img, in: CGRect(x: 0, y: 0, width: W, height: H))
    if grid >= 20 {
        let cyan = NSColor(srgbRed: 0, green: 1, blue: 1, alpha: 1)
        cyan.withAlphaComponent(0.45).setFill()
        for x in stride(from: grid, to: W, by: grid) { CGRect(x: x, y: 0, width: 1, height: H).fill(using: .sourceOver) }
        for y in stride(from: grid, to: H, by: grid) { CGRect(x: 0, y: H - y, width: W, height: 1).fill(using: .sourceOver) }
        let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 12), .foregroundColor: cyan]
        for x in stride(from: grid, to: W, by: grid) { for y in stride(from: grid, to: H, by: grid) {
            let label = NSAttributedString(string: k1000 ? "\(Int((x / W * 1000).rounded())),\(Int((y / H * 1000).rounded()))" : "\(Int(x)),\(Int(y))", attributes: attrs)
            let box = label.size()
            NSColor.black.withAlphaComponent(0.6).setFill()
            let top: CGFloat = H - y; let low: CGFloat = top - box.height - 1 // in two steps: an older Swift finds the sum ambiguous
            CGRect(x: x + 1, y: low, width: box.width + 4, height: box.height).fill(using: .sourceOver)
            label.draw(at: CGPoint(x: x + 3, y: low))
        } }
    }
    g.flushGraphics()
    return out
}
/// The latest changed frame as a JPEG (base64), scaled to the stream size. Nothing is written to disk.
func watchFrame(_ req: [String: Any]) throws -> [String: Any] {
    watch.lock.lock()
    let w = watch.width, h = watch.height, bytes = watch.bgra
    let pw = watch.pointsW, ph = watch.pointsH, ox = watch.originX, oy = watch.originY
    let frameId = watch.keptFrame, keptAt = watch.keptAt
    watch.lock.unlock()
    guard w > 0, h > 0, bytes.count == w * h * 4 else { throw bad("no_frame", "no frame yet") }
    guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: w * 4, bitsPerPixel: 32),
          let dst = rep.bitmapData else { throw bad("encode", "could not make a bitmap") }
    // BGRA → RGBA
    bytes.withUnsafeBufferPointer { src in
        var i = 0
        while i < w * h * 4 { dst[i] = src[i + 2]; dst[i + 1] = src[i + 1]; dst[i + 2] = src[i]; dst[i + 3] = 255; i += 4 }
    }
    // Masks in screen points: `mask` rectangles are blacked out (password fields), and with `keep` everything
    // outside those rectangles is blacked out too (other apps' windows). Applied here, before any pixel leaves.
    // A cropped capture's rectangles are shifted by the crop's origin first.
    let sx = pw > 0 ? Double(w) / pw : 1, sy = ph > 0 ? Double(h) / ph : 1
    func rects(_ v: Any?) -> [(Int, Int, Int, Int)] {
        ((v as? [[String: Any]]) ?? []).compactMap { r in
            let x = num(r["x"]) - ox, y = num(r["y"]) - oy, rw = num(r["w"]), rh = num(r["h"])
            if rw <= 0 || rh <= 0 { return nil }
            return (Swift.max(0, Int(x * sx) - 1), Swift.max(0, Int(y * sy) - 1), Swift.min(w, Int((x + rw) * sx) + 1), Swift.min(h, Int((y + rh) * sy) + 1))
        }
    }
    func black(_ x: Int, _ y: Int) { let i = (y * w + x) * 4; dst[i] = 0; dst[i + 1] = 0; dst[i + 2] = 0 }
    let keep = rects(req["keep"])
    if !keep.isEmpty {
        for y in 0..<h { for x in 0..<w where !keep.contains(where: { x >= $0.0 && x < $0.2 && y >= $0.1 && y < $0.3 }) { black(x, y) } }
    }
    for m in rects(req["mask"]) { for y in m.1..<Swift.max(m.1, m.3) { for x in m.0..<Swift.max(m.0, m.2) { black(x, y) } } }
    let q = Swift.max(0.3, Swift.min(0.95, num(req["quality"], 0.6)))
    // 1.5.0: `shortSide` resizes the picture (its short side in pixels, the long one at most 2048), and `grid` draws
    // a labelled coordinate grid on it (`gridUnit` "k1000": labels on a 0–1000 scale), so the model can read off
    // where a point is. Drawn on the outgoing picture only, after the masks; never on the screen.
    var picture = rep
    // `region` {x,y,w,h} in screen points: only that part of the (already masked) picture, for a closer look at a spot.
    var rw = pw, rh = ph, rx = ox, ry = oy
    if let g = req["region"] as? [String: Any], num(g["w"]) >= 8, num(g["h"]) >= 8, pw > 0, ph > 0 {
        let x0 = Swift.max(0, Swift.min(w - 8, Int(((num(g["x"]) - ox) * sx).rounded()))), y0 = Swift.max(0, Swift.min(h - 8, Int(((num(g["y"]) - oy) * sy).rounded())))
        let cw = Swift.min(w - x0, Int((num(g["w"]) * sx).rounded())), ch = Swift.min(h - y0, Int((num(g["h"]) * sy).rounded()))
        guard let part = rep.cgImage?.cropping(to: CGRect(x: x0, y: y0, width: cw, height: ch)) else { throw bad("encode", "could not cut the region") }
        picture = NSBitmapImageRep(cgImage: part)
        rx = ox + Double(x0) / sx; ry = oy + Double(y0) / sy; rw = Double(cw) / sx; rh = Double(ch) / sy
    }
    let short = num(req["shortSide"]), grid = num(req["grid"])
    if short >= 200 || grid >= 20 {
        let fw = picture.pixelsWide, fh = picture.pixelsHigh
        let f = short >= 200 ? Swift.min(short / Double(Swift.min(fw, fh)), 2048 / Double(Swift.max(fw, fh))) : 1
        picture = try gridPicture(picture, width: Int(Double(fw) * f), height: Int(Double(fh) * f), grid: grid, k1000: text(req["gridUnit"]) == "k1000")
    }
    let outW = picture.pixelsWide, outH = picture.pixelsHigh
    guard let jpeg = picture.representation(using: .jpeg, properties: [.compressionFactor: q]) else { throw bad("encode", "could not encode JPEG") }
    return ["ok": true, "jpeg": jpeg.base64EncodedString(), "width": outW, "height": outH, "pointsWidth": rw, "pointsHeight": rh, "originX": rx, "originY": ry, "scale": rw > 0 ? Double(outW) / rw : 1,
            "frameId": frameId, "capturedAt": Int(keptAt.timeIntervalSince1970 * 1000)]
}

// MARK: - Input monitor (`--monitor`)
//
// A second, separate helper process whose only job is to watch the user's own input through a
// listen-only session event tap and report it at once on stdout, one JSON line per event:
//   {"evt":"input","kind":"key|mouse|click|scroll","t":<ms>}      the user touched the keyboard or mouse
//   {"evt":"stop","why":"esc2","t":<ms>}                           Escape twice within a second
// Events posted by the helper itself carry AKRON_MARK and are ignored, so Deepdive's own clicks and
// keystrokes never read as a takeover. The process exits when stdin closes or the tap is lost.
// The tap callback is a C function pointer, so its state lives in globals.
var monLastEsc = Date(timeIntervalSince1970: 0)
var monLastMoveLine = Date(timeIntervalSince1970: 0)
func runMonitor() -> Never {
    setvbuf(stdout, nil, _IOLBF, 0)
    let mask: CGEventMask = (1 << CGEventType.keyDown.rawValue) | (1 << CGEventType.mouseMoved.rawValue) | (1 << CGEventType.leftMouseDown.rawValue)
        | (1 << CGEventType.rightMouseDown.rawValue) | (1 << CGEventType.scrollWheel.rawValue) | (1 << CGEventType.leftMouseDragged.rawValue) | (1 << CGEventType.flagsChanged.rawValue)
    let cb: CGEventTapCallBack = { _, type, event, _ in
        if event.getIntegerValueField(.eventSourceUserData) == AKRON_MARK { return Unmanaged.passUnretained(event) }
        let now = Date()
        let t = Int(now.timeIntervalSince1970 * 1000)
        var kind = "mouse"
        switch type {
        case .keyDown:
            kind = "key"
            if event.getIntegerValueField(.keyboardEventKeycode) == 53 { // Escape
                if now.timeIntervalSince(monLastEsc) < 1.0 { send(["evt": "stop", "why": "esc2", "t": t]); monLastEsc = Date(timeIntervalSince1970: 0) } else { monLastEsc = now }
            }
        case .flagsChanged: kind = "key"
        case .leftMouseDown, .rightMouseDown: kind = "click"
        case .scrollWheel: kind = "scroll"
        case .mouseMoved, .leftMouseDragged:
            // Pointer motion comes at 60+ Hz: one line per 50 ms is enough to pause within a step.
            if now.timeIntervalSince(monLastMoveLine) < 0.05 { return Unmanaged.passUnretained(event) }
            monLastMoveLine = now
        default: break
        }
        send(["evt": "input", "kind": kind, "t": t])
        return Unmanaged.passUnretained(event)
    }
    guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly, eventsOfInterest: mask, callback: cb, userInfo: nil) else {
        send(["evt": "error", "code": "no_tap", "error": "could not create the event tap (Accessibility permission?)"])
        exit(2)
    }
    let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
    CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
    CGEvent.tapEnable(tap: tap, enable: true)
    send(["evt": "ready", "version": HELPER_VERSION, "pid": Int(getpid())])
    // Exit with the parent: stdin closes when Akron stops the monitor (or dies).
    DispatchQueue.global().async {
        while readLine(strippingNewline: true) != nil {}
        exit(0)
    }
    // A tap that macOS disabled (timeout) is turned on again.
    Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in if !CGEvent.tapIsEnabled(tap: tap) { CGEvent.tapEnable(tap: tap, enable: true) } }
    CFRunLoopRun()
    exit(0)
}

// MARK: - Dispatch

func handle(_ req: [String: Any]) throws -> [String: Any] {
    let cmd = text(req["cmd"])
    // Background mode: a request that names a pid has its events delivered to that process only.
    if let n = req["pid"] as? NSNumber, n.intValue > 0 { targetPid = pid_t(n.intValue) } else { targetPid = nil }
    switch cmd {
    case "activity":
        return activity(req)
    case "ping":
        refreshLayout()
        return ["ok": true, "version": HELPER_VERSION, "trusted": AXIsProcessTrusted(), "layout": layoutId, "pid": Int(getpid())]
    case "trusted":
        return ["ok": true, "trusted": AXIsProcessTrusted()]
    case "front":
        return ["ok": true, "front": appInfo(frontApp()), "secureInput": IsSecureEventInputEnabled()]
    case "activate":
        guard let ra = runningApp(text(req["app"])), !text(req["app"]).isEmpty else { throw bad("not_running", "app not running: \(text(req["app"]))") }
        if frontApp()?.processIdentifier != ra.processIdentifier {
            ra.unhide()
            ra.activate(options: [.activateAllWindows])
            // macOS may refuse activation from a background process; report it so
            // the app can fall back to LaunchServices (`open -b`).
            var waited = 0.0
            while waited < 600 && frontApp()?.processIdentifier != ra.processIdentifier { sleepMs(50); waited += 50 }
        }
        let isFront = frontApp()?.processIdentifier == ra.processIdentifier
        if !isFront { throw bad("not_front", "\(ra.localizedName ?? "The app") did not come to the front") }
        return ["ok": true, "front": appInfo(ra)]
    case "move":
        glide(req)
        postMouse(.mouseMoved, point(req), .left)
        return ["ok": true]
    case "click":
        glide(req)
        clickAt(point(req), button: mouseButton(text(req["button"])), clicks: Int(num(req["clicks"], 1)))
        return ["ok": true]
    case "down", "up":
        let b = mouseButton(text(req["button"]))
        let t = mouseTypes(b)
        postMouse(cmd == "down" ? t.down : t.up, point(req), b, clicks: 1)
        return ["ok": true]
    case "drag":
        let b = mouseButton(text(req["button"]))
        let t = mouseTypes(b)
        let p1 = point(req), p2 = point(req, "x2", "y2")
        glide(req)
        postMouse(.mouseMoved, p1, .left)
        postMouse(t.down, p1, b, clicks: 1)
        sleepMs(25)
        let steps = 12
        for i in 1...steps {
            let k = 1 - pow(1 - Double(i) / Double(steps), 3) // ease-out like a hand
            postMouse(t.drag, CGPoint(x: (p1.x + (p2.x - p1.x) * k).rounded(), y: (p1.y + (p2.y - p1.y) * k).rounded()), b, clicks: 1)
            sleepMs(12)
        }
        sleepMs(40) // the app has to see the end point before the button comes up
        postMouse(t.up, p2, b, clicks: 1)
        return ["ok": true]
    case "scroll":
        guard let e = CGEvent(scrollWheelEvent2Source: src, units: .line, wheelCount: 2,
                              wheel1: Int32(num(req["dy"])), wheel2: Int32(num(req["dx"])), wheel3: 0) else { throw bad("event", "could not create scroll event") }
        e.flags = []
        postEvent(e)
        return ["ok": true]
    case "type":
        return typeText(text(req["text"]), keyDelay: min(200, Swift.max(0, num(req["keyDelayMs"], 30))))
    case "key":
        return try pressCombo(text(req["combo"]), holdMs: num(req["holdMs"], 0))
    case "keymap":
        // Read-only: which key (and modifiers) types each character. `layout` reads a
        // named installed layout without switching the user's input source.
        var table = layoutMap
        var id = layoutId
        if !text(req["layout"]).isEmpty {
            let filter = [kTISPropertyInputSourceID as String: text(req["layout"])] as CFDictionary
            guard let list = TISCreateInputSourceList(filter, true)?.takeRetainedValue() as? [TISInputSource],
                  let src = list.first, let data = layoutData(src) else { throw bad("not_found", "no keyboard layout \(text(req["layout"]))") }
            table = buildLayoutMap(data)
            id = text(req["layout"])
        } else {
            refreshLayout()
            table = layoutMap
            id = layoutId
        }
        var m: [String: Any] = [:]
        for ch in text(req["chars"]) {
            if let k = table[String(ch)] {
                m[String(ch)] = [Int(k.code), (k.flags.contains(.maskShift) ? 1 : 0) | (k.flags.contains(.maskAlternate) ? 2 : 0)]
            }
        }
        return ["ok": true, "layout": id, "size": table.count, "map": m]
    case "ax_find":
        return try axFind(req)
    case "ax_press":
        return try axPress(req)
    case "ax_tree":
        return try axTree(req)
    case "ax_node":
        return try axNode(req)
    case "hit":
        return try axHit(req)
    case "watch_start":
        return try watchStart(req)
    case "watch_stop":
        return watchStop()
    case "watch_status":
        return watchStatus()
    case "frame":
        return try watchFrame(req)
    case "signal":
        return signal(req)
    default:
        throw bad("unknown_cmd", "unknown command: \(cmd)")
    }
}

// MARK: - Badge (`--badge`)
// While Deepdive has the mouse and keyboard: a small sign at the very top of the screen, and a pointer of its own that
// makes waves where it clicks. Its own process: it needs a run loop of its own, and it is gone with its parent. Clicks
// go through both, they never take the focus, and they have no accessibility element, so nothing can hit them.
// stdin, one JSON object per line: {"text": "what it is doing"}, {"click": [x, y]} (screen points), {"cursor": false}.

let DEEPDIVE_TEAL = NSColor(srgbRed: 0.10, green: 0.80, blue: 0.72, alpha: 1)   // #1ACCB8
let DEEPDIVE_DEEP = NSColor(srgbRed: 0.03, green: 0.18, blue: 0.42, alpha: 1)   // #082E6B

final class BadgeMark: NSView {
    // A waterline and an arrow diving under it, on deep water.
    override func draw(_ dirty: NSRect) {
        let r = bounds.insetBy(dx: 1, dy: 1)
        NSGradient(starting: DEEPDIVE_TEAL, ending: DEEPDIVE_DEEP)?.draw(in: NSBezierPath(ovalIn: r), angle: -90)
        func at(_ x: CGFloat, _ y: CGFloat) -> NSPoint { NSPoint(x: r.minX + r.width * x, y: r.minY + r.height * y) }
        NSColor.white.setStroke()
        let water = NSBezierPath()
        water.move(to: at(0.20, 0.71))
        water.curve(to: at(0.50, 0.71), controlPoint1: at(0.30, 0.81), controlPoint2: at(0.40, 0.81))
        water.curve(to: at(0.80, 0.71), controlPoint1: at(0.60, 0.61), controlPoint2: at(0.70, 0.61))
        let dive = NSBezierPath()
        dive.move(to: at(0.50, 0.56)); dive.line(to: at(0.50, 0.22))
        dive.move(to: at(0.35, 0.37)); dive.line(to: at(0.50, 0.22)); dive.line(to: at(0.65, 0.37))
        for p in [water, dive] { p.lineWidth = r.width * 0.075; p.lineCapStyle = .round; p.lineJoinStyle = .round; p.stroke() }
    }
}

func overlayPanel(_ frame: NSRect, level: NSWindow.Level) -> NSPanel {
    let win = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    win.level = level
    win.isOpaque = false; win.backgroundColor = .clear; win.hasShadow = false
    win.ignoresMouseEvents = true; win.hidesOnDeactivate = false
    win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    win.setAccessibilityElement(false); win.setAccessibilityHidden(true)
    return win
}

/// Hides the system's arrow while Deepdive's own is shown. macOS lets only the app in front do that unless the process
/// asks for it; where that is not possible both are seen. The system's arrow is back at once when this process ends.
final class SystemArrow {
    var hidden = false
    let may: Bool = {
        typealias Conn = @convention(c) () -> Int32
        typealias SetP = @convention(c) (Int32, Int32, CFString, CFTypeRef) -> Int32
        let all = UnsafeMutableRawPointer(bitPattern: -2) // RTLD_DEFAULT
        guard let a = dlsym(all, "_CGSDefaultConnection"), let b = dlsym(all, "CGSSetConnectionProperty") else { return false }
        let c = unsafeBitCast(a, to: Conn.self)()
        return unsafeBitCast(b, to: SetP.self)(c, c, "SetsCursorInBackground" as CFString, kCFBooleanTrue) == 0
    }()
    func hide(_ on: Bool) {
        if !may || on == hidden { return }
        if (on ? CGDisplayHideCursor(CGMainDisplayID()) : CGDisplayShowCursor(CGMainDisplayID())) == .success { hidden = on }
    }
}

/// Deepdive's pointer: an arrow of deep water with a wave through it, about as big as the system's.
/// `click` glides it to the point and sends a small wave out from its tip. The window covers the screen and stands still:
/// the pointer moves inside it (moving the window instead was ignored by macOS after the first time).
final class DivePointer {
    let side: CGFloat = 80
    let system = SystemArrow()
    let win: NSPanel
    let arrow = CALayer()
    let calm = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    var shown = false
    var arrives = 0.0 // when the pointer is where it is going
    init() {
        let screen = NSScreen.screens.first?.frame ?? NSRect(x: 0, y: 0, width: side, height: side)
        win = overlayPanel(screen, level: .screenSaver) // above menus and lists too, or it vanishes behind the menu it clicks in
        let v = NSView(frame: NSRect(origin: .zero, size: screen.size)); v.wantsLayer = true
        win.contentView = v
        let all = CGRect(x: 0, y: 0, width: side, height: side), c = side / 2
        // The arrow, tip first, y up.
        let shape = CGMutablePath()
        let pts: [(CGFloat, CGFloat)] = [(0, 0), (0, -20.5), (4.8, -16), (8, -23.8), (11.6, -22.3), (8.4, -14.8), (14.8, -14.8)]
        shape.addLines(between: pts.map { CGPoint(x: c + $0.0, y: c + $0.1) }); shape.closeSubpath()
        let edge = CAShapeLayer(); edge.frame = all; edge.path = shape
        edge.fillColor = NSColor.white.cgColor; edge.strokeColor = NSColor.white.cgColor; edge.lineWidth = 3; edge.lineJoin = .round
        edge.shadowColor = NSColor.black.cgColor; edge.shadowOpacity = 0.45; edge.shadowRadius = 2; edge.shadowOffset = CGSize(width: 0, height: -1.5)
        let water = CAGradientLayer(); water.frame = all
        water.colors = [DEEPDIVE_TEAL.cgColor, DEEPDIVE_DEEP.cgColor]
        water.startPoint = CGPoint(x: 0.5, y: c / side); water.endPoint = CGPoint(x: 0.5, y: (c - 21) / side)
        let cut = CAShapeLayer(); cut.frame = all; cut.path = shape; cut.strokeColor = NSColor.black.cgColor; cut.lineWidth = 0.4; cut.lineJoin = .round
        water.mask = cut
        let crest = CAShapeLayer(); crest.frame = all
        let w = CGMutablePath()
        w.move(to: CGPoint(x: c - 3, y: c - 11.5))
        for k in 0..<3 { let x = c - 3 + CGFloat(k) * 7; w.addCurve(to: CGPoint(x: x + 7, y: c - 11.5), control1: CGPoint(x: x + 2.3, y: c - 8.3), control2: CGPoint(x: x + 4.7, y: c - 14.7)) }
        crest.path = w; crest.strokeColor = NSColor(white: 1, alpha: 0.9).cgColor; crest.fillColor = nil; crest.lineWidth = 1.4
        water.addSublayer(crest)
        for l in [edge, water, cut, crest] as [CALayer] { l.contentsScale = 2 }
        arrow.frame = all; arrow.addSublayer(edge); arrow.addSublayer(water); arrow.opacity = 0
        v.layer?.addSublayer(arrow)
    }
    /// A ring that swings in and out like a wave, around the tip.
    func waveRing(_ r: CGFloat) -> CGPath {
        let p = CGMutablePath(), c = side / 2
        for k in 0...120 {
            let a = CGFloat(k) / 120 * 2 * .pi, q = r + 0.9 * sin(a * 9)
            let pt = CGPoint(x: c + cos(a) * q, y: c + sin(a) * q)
            if k == 0 { p.move(to: pt) } else { p.addLine(to: pt) }
        }
        p.closeSubpath()
        return p
    }
    /// Where the mouse is now, from the start of a job on: the pointer is there also while Deepdive only types.
    func rest() {
        if shown { return }
        guard let main = NSScreen.screens.first else { return }
        let m = NSEvent.mouseLocation
        go(Double(m.x), Double(main.frame.maxY - m.y), wave: false)
    }
    /// Moves to a point (with a wave where it clicks); `over`: how long the way takes.
    func go(_ x: Double, _ y: Double, wave: Bool, over: Double = 0) {
        guard let main = NSScreen.screens.first else { return }
        let global = NSPoint(x: CGFloat(x), y: main.frame.maxY - CGFloat(y))
        if let on = NSScreen.screens.first(where: { NSMouseInRect(global, $0.frame, false) }), on.frame != win.frame {
            win.setFrame(on.frame, display: false); shown = false // a click on another display
        }
        let to = CGPoint(x: global.x - win.frame.minX, y: global.y - win.frame.minY)
        // Far takes longer than near, so that the eye can follow; on its way there already, it just goes on.
        let at = arrow.presentation()?.position ?? arrow.position, now = CACurrentMediaTime()
        let same = shown && hypot(arrow.position.x - to.x, arrow.position.y - to.y) < 1
        let glide = calm || !shown ? 0 : same ? Swift.max(0, arrives - now) : over > 0 ? over : Swift.min(0.24, 0.09 + Double(hypot(at.x - to.x, at.y - to.y)) / 5000)
        arrives = now + glide
        CATransaction.begin(); CATransaction.setDisableActions(true)
        if glide > 0 && !same {
            let move = CABasicAnimation(keyPath: "position")
            move.fromValue = at; move.toValue = to
            move.duration = glide; move.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            arrow.add(move, forKey: "position")
        }
        arrow.position = to; arrow.opacity = 1
        CATransaction.commit()
        system.hide(true)
        shown = true
        if !calm && wave { ripple(to, after: glide) }
    }
    /// Typing: a small wave from where the pointer stands.
    func pulse() { if shown && !calm { ripple(arrow.position, after: 0) } }
    /// The user has the mouse: their arrow is back, and Deepdive's stays, pale, where it was.
    func dim() { if shown { CATransaction.begin(); CATransaction.setDisableActions(true); arrow.opacity = 0.4; CATransaction.commit(); system.hide(false); shown = false } }
    func ripple(_ to: CGPoint, after glide: Double) {
        let ring = CAShapeLayer(); ring.bounds = CGRect(x: 0, y: 0, width: side, height: side); ring.position = to; ring.contentsScale = 2
        ring.path = waveRing(12); ring.fillColor = nil; ring.strokeColor = DEEPDIVE_TEAL.cgColor; ring.lineWidth = 1.8; ring.opacity = 0
        CATransaction.begin(); CATransaction.setDisableActions(true)
        win.contentView?.layer?.insertSublayer(ring, below: arrow)
        let grow = CABasicAnimation(keyPath: "transform.scale"); grow.fromValue = 0.3; grow.toValue = 1.15
        let fade = CABasicAnimation(keyPath: "opacity"); fade.fromValue = 1; fade.toValue = 0
        let g = CAAnimationGroup(); g.animations = [grow, fade]; g.duration = 0.4
        g.beginTime = CACurrentMediaTime() + glide; g.timingFunction = CAMediaTimingFunction(name: .easeOut)
        ring.add(g, forKey: nil)
        CATransaction.commit()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { ring.removeFromSuperlayer() }
    }
    func hide() { arrow.opacity = 0; shown = false; system.hide(false) }
}

func runBadge() -> Never {
    // Never an app that can be in front: as an accessory app it took the focus when it started, and keys went to it.
    NSApplication.shared.setActivationPolicy(.prohibited)
    let h: CGFloat = 30
    let win = overlayPanel(NSRect(x: 0, y: 0, width: 200, height: h), level: .screenSaver) // on top of everything, in every space and beside full-screen apps, whatever app is in front
    win.hasShadow = true
    let back = NSView(frame: NSRect(x: 0, y: 0, width: 200, height: h))
    back.wantsLayer = true
    back.layer?.cornerRadius = h / 2
    back.layer?.backgroundColor = NSColor(srgbRed: 0.03, green: 0.07, blue: 0.14, alpha: 0.92).cgColor
    back.layer?.borderWidth = 1; back.layer?.borderColor = DEEPDIVE_TEAL.withAlphaComponent(0.55).cgColor
    back.addSubview(BadgeMark(frame: NSRect(x: 4, y: 4, width: 22, height: 22)))
    let words = NSTextField(labelWithString: "")
    back.addSubview(words)
    win.contentView = back
    func show(_ note: String, title: String = "Deepdive is using this Mac") {
        let t = NSMutableAttributedString(string: title, attributes: [.font: NSFont.systemFont(ofSize: 12, weight: .semibold), .foregroundColor: NSColor.white])
        if !note.isEmpty { t.append(NSAttributedString(string: "   " + note, attributes: [.font: NSFont.systemFont(ofSize: 11), .foregroundColor: NSColor(white: 1, alpha: 0.70)])) }
        words.attributedStringValue = t
        words.sizeToFit()
        let w = ceil(words.frame.width) + 33 + 14
        words.setFrameOrigin(NSPoint(x: 33, y: (h - words.frame.height) / 2))
        guard let s = NSScreen.screens.first else { return }
        // Right under the menu bar: in the middle of the bar itself is the camera on many Macs.
        win.setFrame(NSRect(x: (s.frame.midX - w / 2).rounded(), y: s.visibleFrame.maxY - h - 3, width: w, height: h), display: true)
        back.frame = NSRect(x: 0, y: 0, width: w, height: h)
    }
    show("")
    let pointer = DivePointer()
    pointer.win.orderFrontRegardless() // from the start, so that a capture that leaves this process out knows the window
    win.orderFrontRegardless()
    DispatchQueue.global().async {
        while let l = readLine() {
            guard let d = l.data(using: .utf8), let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { continue }
            DispatchQueue.main.async {
                if let t = o["text"] as? String { show(String(t.prefix(60)), title: String(((o["title"] as? String) ?? "Deepdive is using this Mac").prefix(40))) }
                if let c = o["click"] as? [Any], c.count == 2 { pointer.go(num(c[0]), num(c[1]), wave: true) }
                if let c = o["move"] as? [Any], c.count == 2 { pointer.go(num(c[0]), num(c[1]), wave: false, over: Swift.min(1, num(o["ms"], 0) / 1000)) }
                if o["pulse"] as? Bool == true { pointer.pulse() }
                if o["dim"] as? Bool == true { pointer.dim() }
                if o["cursor"] as? Bool == true { pointer.rest() }
                if o["cursor"] as? Bool == false { pointer.hide() }
            }
        }
        exit(0) // the parent closed it, or is gone
    }
    setvbuf(stdout, nil, _IOLBF, 0)
    // Another app came to the front, or another space: both go back on top of whatever that one shows.
    for n in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.activeSpaceDidChangeNotification] {
        NSWorkspace.shared.notificationCenter.addObserver(forName: n, object: nil, queue: .main) { _ in win.orderFrontRegardless(); pointer.win.orderFrontRegardless() }
    }
    DispatchQueue.main.async { send(["evt": "ready", "pid": Int(getpid())]) }
    while true { RunLoop.main.run(mode: .default, before: .distantFuture) } // not app.run(): that activates
}

// MARK: - Main loop

if CommandLine.arguments.contains("--version") { print(HELPER_VERSION); exit(0) }
if CommandLine.arguments.contains("--monitor") { runMonitor() }
if CommandLine.arguments.contains("--badge") { runBadge() }
setvbuf(stdout, nil, _IOLBF, 0)
while let line = readLine(strippingNewline: true) {
    if line.trimmingCharacters(in: .whitespaces).isEmpty { continue }
    guard let data = line.data(using: .utf8),
          let req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
        send(["ok": false, "code": "bad_json", "error": "request is not a JSON object"])
        continue
    }
    var res: [String: Any]
    do {
        res = try autoreleasepool { try handle(req) }
    } catch let e as HelperError {
        res = ["ok": false, "code": e.code, "error": e.message]
    } catch {
        res = ["ok": false, "code": "error", "error": "\(error)"]
    }
    res["id"] = req["id"] ?? NSNull()
    send(res)
}
exit(0)
