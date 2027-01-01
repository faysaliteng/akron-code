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
import Vision

let HELPER_VERSION = "1.33.1" // 1.33.1: a long text goes in at once beside the person too (`paste`). 1.33.0: what moves is told in every job, not only while it listens (`moving`). 1.32.0: SwoopDive's voice as the microphone of a call (`line`, Line.swift); 1.31.0: a picture or a short film for the user (`shoot`, Shoot.swift); 1.30.0: the badge draws on top of the screen (`draw`), and its sign can go while a drawing stays (`sign`); 1.29.0: `--record` tells what the user does by hand, by the names of the controls, so that it can be repeated as steps (Record.swift); 1.28.0: before every stroke of a text it is looked whether the window and the field are still those of the first one, and `type` says how much went out (`sent`, `left`, `into`), goes back there (`back`) and puts a password only into a field for one (`secret`). 1.27.0: one window only, which screen; a question of the system for a permission or a password is worked in like any other window, unless a request says `leave`; 1.24.2: a window is not woken while the button is held in it; 1.24.1: a click made ready also arrives after the person has changed to another app; 1.24.0: a thing is followed and places are watched beside the person too, with a pointer of its own: moves, clicks and keys go to the window that is worked in, never to the mouse or the keyboard of the person. 1.23.0: `react_start` with `to: "follow"`: the pointer stays on a thing that moves. 1.22.0: two keystrokes that no key has never follow each other (" a" and " b" of "a bad" were overtaken by the letters after them); while something is pulled on a web page with a pointer of its own, the page is told that the button is down. 1.21.0: a stream that ends by itself (locked screen, sleeping display, the user, the permission) says so and gives no picture of before; no click and no key into a locked screen; `hide`, programs whose windows are black in every picture and whose words are left out. 1.20.1: a window that only floats where menus do (SwoopDive's own box) is no open menu, so no click waits for it to close. 1.20.0: a tree asks for the actions of an element only where they say something new, and the page of an Electron program is asked for every five seconds and not with every question. 1.19.0: the keys of the number pad; `real`, modifiers pressed for a program that draws itself while the person works beside it. 1.18.0: `paste`, a long text at once; modifiers pressed as keys of their own. 1.17.0: `prose`, words that macOS does not correct. 1.16.1: `host`, the program whose floating window no click is meant for. 1.16.0: an identity of its own (Info.plist) together with `hush`. 1.15.3: a line may take its time; `hush`. 1.15.2: one process at a time prepares the word reader, and reading what came and went has a limit. 1.15.1: the arrow is lent to programs that ask macOS for it; dialogs of an app that another program started. 1.15.0: `shapes` with `marks` (small drawings that stand alone) and with `cuts` (small parts of the picture for the recogniser of icons); 1.14.1: long keys, lines and turns end with the stop, files dragged beside the person; 1.14.0: `click` with `pressMs`, `drag` with `restMs`; 1.13.2: `shapes` with `page` and `stays` says when that page is gone; 1.13.1: also while it waits; 1.13.0: a reflex ends before its next click when the page it began on is gone (`react_start` with `page`); 1.12.0: `type` with `holdMs`; 1.11.0: the words are read along while the screen changes (`ocr` with `live`), a quick reader until the accurate one is ready; 1.10.0: `ocr` reads again only what changed, `react_start`/`react_status`/`react_stop`, `shapes`, `turn`; 1.9.0: `hold`, `through`, `ax_node` with `show`; 1.8.0: `menus`, `ocr` with `find`, the word reader is loaded ahead; 1.6.0: `--badge`, `excludePid`; 1.7.0: `patch`, `ocr`, `type` with `chunks`, the display with the window in front

// MARK: - Output

struct HelperError: Error { let code: String; let message: String }
func bad(_ code: String, _ message: String) -> HelperError { HelperError(code: code, message: message) }

func send(_ obj: [String: Any]) {
    let data = (try? JSONSerialization.data(withJSONObject: obj, options: [])) ?? Data("{\"ok\":false,\"code\":\"encode\"}".utf8)
    sending.lock(); FileHandle.standardOutput.write(data + Data("\n".utf8)); sending.unlock()
}
let sending = NSLock() // an answer that was worked out aside may come in the middle of another one

func sleepMs(_ ms: Double) { if ms > 0 { usleep(useconds_t(ms * 1000)) } }
func num(_ v: Any?, _ d: Double = 0) -> Double {
    if let n = v as? NSNumber { return n.doubleValue }
    if let s = v as? String, let n = Double(s) { return n }
    return d
}
func text(_ v: Any?) -> String { (v as? String) ?? (v.map { "\($0)" } ?? "") }

// MARK: - Mouse

let src = CGEventSource(stateID: .hidSystemState)

// SwoopDive: Background mode posts events to one process (CGEventPostToPid) so the user's pointer
// is never moved; Drive mode posts to the HID tap as before. `targetPid` is set per request.
var targetPid: pid_t? = nil
var lastPostAt = Date(timeIntervalSince1970: 0)
var lastPostedPoint: CGPoint? = nil
// Every event this helper posts carries this mark in its user-data field, so the input monitor
// (`--monitor`, a second helper process with a listen-only event tap) can tell our events from the
// user's and never pauses SwoopDive for its own clicks.
let AKRON_MARK: Int64 = 0x414B524E // "AKRN"
// The mark is a property of the event *source*: every event created from `src` carries it in
// kCGEventSourceUserData all the way through the HID and session taps (a field set on the event
// itself is dropped on the way, as the first build showed).
let _markSet: Void = {
    src?.userData = AKRON_MARK
    src?.localEventsSuppressionInterval = 0 // otherwise the person's own mouse stands still for a quarter of a second after each of our events
}()
/// Keys held down during a click or a drag (`hold`: "cmd+shift"): several things are selected, a copy is dragged.
var held: CGEventFlags = []
func holdKeys(_ s: String) -> CGEventFlags {
    var f: CGEventFlags = []
    for k in s.lowercased().split(separator: "+") {
        switch k { case "cmd": f.insert(.maskCommand); case "shift": f.insert(.maskShift); case "alt": f.insert(.maskAlternate); case "ctrl": f.insert(.maskControl); default: break }
    }
    return f
}
/// Only in the tests (`--play`): what would have been sent, instead of sending it, and the windows that are made up.
var playPosted: [[String: Any]]? = nil, playWindows: [ScreenWindow]? = nil, playWoken: [Int] = []
func postEvent(_ e: CGEvent) {
    if Asker.bars(e.type, e.location, to: targetPid) { return }
    if let k = kept, !k.mayPost(e) { return }
    if playPosted != nil { playPosted!.append(["type": Int(e.type.rawValue), "to": targetPid.map { Int($0) } ?? 0, "own": false]); return }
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
func postMouse(_ type: CGEventType, _ p: CGPoint, _ b: CGMouseButton, clicks: Int64 = 0, passing: Bool = false) {
    if beside, let w = aimed { if !passing { arrow.lend(p, w.pid) }; postOwn(type, p, b, clicks: clicks, to: w); arrow.taken(type); return }
    if targetPid == nil { lastPostedPoint = p }
    guard let e = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: p, mouseButton: b) else { return }
    e.flags = held // never inherit a latched Shift/Cmd: that would be a Shift-click nobody asked for
    if clicks > 0 { e.setIntegerValueField(.mouseEventClickState, value: clicks) }
    postEvent(e)
}
var wayFrom: CGPoint? = nil
func glide(_ req: [String: Any]) {
    // A program that draws itself closes a small window of its own only when it sees the pointer leave it: three places on the way, as a hand passes them, and one beside the end.
    if realKeys, req["path"] == nil, req["x"] != nil {
        let to = point(req); if let from = wayFrom, hypot(to.x - from.x, to.y - from.y) > 6 {
            for t in [0.35, 0.7, 0.92] { postMouse(.mouseMoved, CGPoint(x: (from.x + (to.x - from.x) * t).rounded(), y: (from.y + (to.y - from.y) * t).rounded()), .left, passing: true); sleepMs(5) }
            postMouse(.mouseMoved, CGPoint(x: to.x + 1, y: to.y), .left, passing: true); sleepMs(3)
        }
        wayFrom = to
    }
    guard let path = req["path"] as? [[Any]] else { return }
    for pt in path.prefix(40) where pt.count >= 2 {
        postMouse(.mouseMoved, CGPoint(x: num(pt[0]), y: num(pt[1])), .left, passing: true)
        sleepMs(11)
    }
}
/// The wait of a long press or a rest. It ends early when anything comes in (the user has stopped it) or when the program that started this one is gone, so the button never stays down.
func holdOn(_ ms: Double) {
    if let i = inbox { i.rest(Swift.min(ms, 10000)); return }
    var p = pollfd(fd: 0, events: Int16(POLLIN), revents: 0)
    _ = poll(&p, 1, Int32(Swift.min(ms, 10000)))
}
/// The same, asked between two points of a long line or a long turn.
func calledOff() -> Bool { if let i = inbox { return i.calls }; var p = pollfd(fd: 0, events: Int16(POLLIN), revents: 0); return poll(&p, 1, 0) > 0 }
/// What comes in, read by a thread of its own. The eyes of a program (`eyes`) and words that are read for it (`aside`) are answered beside everything else; a look that takes long goes aside too, so that the hand of a program
/// does not wait for it. All the rest keeps its order, and so does a look with what acts before and after it.
var inbox: Inbox? = nil
final class Inbox {
    static let looks: Set<String> = ["ax_tree", "shapes", "ocr"]
    private let c = NSCondition(); private var list: [[String: Any]] = [], over = false, rings = 0, hands = 0, seen = 0, seenHands = 0, byHand = false
    private static let lane = DispatchSpecificKey<Bool>()
    let eyes = DispatchQueue(label: "eyes", qos: .userInteractive), aside = DispatchQueue(label: "aside", qos: .userInitiated), looking = DispatchQueue(label: "looking", qos: .userInitiated), looks = DispatchGroup()
    init() { for q in [eyes, aside, looking] { q.setSpecific(key: Inbox.lane, value: true) } }
    /// One line. An empty one is no request: it only calls off what is going on.
    func came(_ line: String, _ answer: @escaping ([String: Any]) -> Void) {
        if line.trimmingCharacters(in: .whitespaces).isEmpty { c.lock(); rings += 1; hands += 1; c.broadcast(); c.unlock(); return }
        guard let data = line.data(using: .utf8), let req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { send(["ok": false, "code": "bad_json", "error": "request is not a JSON object"]); return }
        let cmd = text(req["cmd"]); if cmd == "eyes" { eyes.async { autoreleasepool { answer(req) } }; return }; if cmd == "ocr", req["part"] != nil, (req["aside"] as? Bool) == true { aside.async { autoreleasepool { answer(req) } }; return }
        c.lock(); list.append(req); if !Inbox.looks.contains(cmd) { rings += 1 }; if cmd == "hand" { hands += 1 }; c.broadcast(); c.unlock()
    }
    func ends() { c.lock(); over = true; c.broadcast(); c.unlock() }
    /// The next one for the main thread, or nil: whoever started this helper is gone.
    func next() -> [String: Any]? {
        c.lock(); defer { c.unlock() }; while list.isEmpty && !over { c.wait() }; guard !list.isEmpty else { return nil }; let r = list.removeFirst(); byHand = text(r["cmd"]) == "hand"
        seen = rings - list.filter { !Inbox.looks.contains(text($0["cmd"])) }.count; seenHands = hands - list.filter { text($0["cmd"]) == "hand" }.count; return r
    }
    private var rung: Bool { over || (byHand ? hands > seenHands : rings > seen) }
    var calls: Bool { c.lock(); defer { c.unlock() }; return DispatchQueue.getSpecific(key: Inbox.lane) == true ? over : rung }
    func rest(_ ms: Double) { let end = Date().addingTimeInterval(ms / 1000), side = DispatchQueue.getSpecific(key: Inbox.lane) == true; c.lock(); defer { c.unlock() }; while !(side ? over : rung), c.wait(until: end) {} }
}
/// When a file, a picture or a card is dragged, macOS runs the drag itself, and it follows the person's real arrow as well: what lies under that one comes to the front, and the
/// thing falls in there. So from the moment such a drag has begun the real arrow comes along to the drop, and goes back after it. Not while the person moves it.
final class DragEscort {
    private let bag = NSPasteboard(name: .drag), before: Int, home: CGPoint?, may: Bool
    private var led: CGPoint?
    init() {
        may = beside && aimed != nil && (kept != nil || CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .mouseMoved) > 0.7)
        before = may ? bag.changeCount : 0; home = may ? CGEvent(source: nil)?.location : nil
    }
    var leads: Bool { led != nil }
    /// Something was picked up on the way (a file, a picture, a card), or that cannot be told, since the person had the mouse in their hand.
    var carries: Bool { !may || bag.changeCount != before }
    private var theirs: Bool { guard let l = led, let c = CGEvent(source: nil)?.location else { return false }; return hypot(c.x - l.x, c.y - l.y) > 4 }
    func to(_ p: CGPoint) {
        guard may, home != nil, led != nil || bag.changeCount != before, !theirs || kept != nil else { return }
        guard let p = kept == nil ? p : kept!.safe(p) else { return } // with one window only: never over another one, it would fall in there
        CGWarpMouseCursorPosition(p); led = p
    }
    /// macOS holds the mouse fast for a quarter of a second after such a move. On the way that is right: a hand that starts to move just then would take the thing along to another place.
    /// Home again it is told that mouse and arrow belong together, and the person's mouse is free at once.
    func back() { if let h = home, led != nil, !theirs { sleepMs(60); if !theirs { CGWarpMouseCursorPosition(h); CGAssociateMouseAndMouseCursorPosition(1) } } }
}
/// Some programs do not read the place that stands in a mouse event: they ask macOS where the arrow is (LibreOffice and its family do, for every press, move and turn of the wheel). SwoopDive's
/// own pointer is none to them, and its click would fall wherever the person's arrow happens to be. For such a program the real arrow is lent for as long as the click or the pull lasts, and goes back.
final class LentArrow {
    private var home: CGPoint?, led = CGPoint.zero, known: [pid_t: Bool] = [:]
    /// The caller has seen what a pull does there with and without it.
    func set(_ pid: pid_t, _ on: Bool) { known[pid] = on }
    func asks(_ pid: pid_t) -> Bool {
        if let k = known[pid] { return k }
        var k = false
        if let at = NSRunningApplication(processIdentifier: pid)?.bundleURL?.appendingPathComponent("Contents/Frameworks"), let all = try? FileManager.default.contentsOfDirectory(atPath: at.path) { k = all.contains { $0.hasPrefix("libvcl") } }
        known[pid] = k; return k
    }
    /// macOS holds the mouse itself fast for a quarter of a second after each of these moves, so a hand that is on it does not pull the click away.
    func lend(_ p: CGPoint, _ pid: pid_t) { guard asks(pid) else { return }; if home == nil { home = CGEvent(source: nil)?.location }; CGWarpMouseCursorPosition(p); led = p }
    /// The program reads its events a moment later, and the arrow has to be there still.
    func taken(_ type: CGEventType) { guard home != nil else { return }; switch type { case .leftMouseDown, .rightMouseDown, .otherMouseDown: sleepMs(60); case .leftMouseUp, .rightMouseUp, .otherMouseUp: sleepMs(90); default: break } }
    func back() { guard let h = home else { return }; home = nil; if let c = CGEvent(source: nil)?.location, hypot(c.x - led.x, c.y - led.y) <= 4 { CGWarpMouseCursorPosition(h) }; CGAssociateMouseAndMouseCursorPosition(1) }
}
let arrow = LentArrow()
/// A web page is told with every move whether the button is down, and Chrome and Safari ask macOS for that, not the event: with a pointer of its own SwoopDive holds nothing down there. A slider then
/// followed for the first bit only, and a page that lets go when no button is down let go. So for as long as such a pull lasts the button is held on a tiny clear window of our own, under the person's
/// arrow: macOS says "down", and nothing of theirs is pressed. Not while their hand is on the mouse, and only when that window really lies on top there.
final class Grip {
    private static var pane: NSPanel?
    private static let away = NSPoint(x: -4000, y: -4000)
    private(set) var on = false, laid = false, home = CGPoint.zero; private let one = NSLock()
    /// When a button last came up on a page. A program reads an event a moment after it was sent, and asks macOS only then which buttons are down: a hold that began 15 ms after the last one ended made
    /// Safari take that "up" for a move with the button still held, and the page then knew of no new press either.
    static var upAt = Date.distantPast; static let gap = 0.06
    static func settle() { let left = gap - Date().timeIntervalSince(upAt); if left > 0, left <= gap { sleepMs(left * 1000) } }
    /// Set up once and then only moved: to open a window for every pull costs up to half a second now and then.
    static func ready() {
        guard pane == nil else { return }
        NSApplication.shared.setActivationPolicy(.prohibited)
        let p = overlayPanel(NSRect(x: away.x, y: away.y, width: 14, height: 14), level: NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.assistiveTechHighWindow))))
        p.ignoresMouseEvents = false; p.backgroundColor = NSColor(white: 0.5, alpha: 0.02); p.sharingType = .none; p.animationBehavior = .none
        p.orderFrontRegardless(); p.display(); pane = p; RunLoop.main.run(until: Date().addingTimeInterval(0.03)) // undrawn, a press would go through it
    }
    init(_ wanted: Bool) {
        guard wanted, beside, aimed != nil, playPosted == nil, CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .mouseMoved) > 0.7, !CGEventSource.buttonState(.combinedSessionState, button: .left), let c = CGEvent(source: nil)?.location, let main = NSScreen.screens.first else { return }
        Grip.settle(); Grip.ready(); guard let p = Grip.pane else { return }
        let at = NSPoint(x: c.x, y: main.frame.height - c.y); p.setFrameOrigin(NSPoint(x: at.x - 7, y: at.y - 7)); RunLoop.main.run(until: Date().addingTimeInterval(0.001))
        for _ in 0..<15 where !on { if NSWindow.windowNumber(at: at, belowWindowWithWindowNumber: 0) == p.windowNumber { on = true } else { sleepMs(2) } }
        if !on { p.setFrameOrigin(Grip.away); return }
        laid = true; home = c; send(.leftMouseDown, c)
        for _ in 0..<15 where !CGEventSource.buttonState(.combinedSessionState, button: .left) { sleepMs(2) }
    }
    private func send(_ t: CGEventType, _ c: CGPoint) {
        guard let s = CGEventSource(stateID: .combinedSessionState), let e = CGEvent(mouseEventSource: s, mouseType: t, mouseCursorPosition: c, mouseButton: .left) else { return }
        s.userData = AKRON_MARK; e.setIntegerValueField(.eventSourceUserData, value: AKRON_MARK); e.post(tap: .cgSessionEventTap)
    }
    /// The person's hand is on the mouse again, or they have clicked.
    var taken: Bool { guard on else { return false }; if let c = CGEvent(source: nil)?.location, hypot(c.x - home.x, c.y - home.y) > 3 { return true }; return !CGEventSource.buttonState(.combinedSessionState, button: .left) }
    /// The button comes up at once, from any thread; the small window goes away with `open`.
    func letGo() { one.lock(); let was = on; on = false; one.unlock(); if was { send(.leftMouseUp, CGEvent(source: nil)?.location ?? .zero) } }
    /// Before the button comes up on the page. A page is told with that, too, whether a button is still down, and Safari asks macOS for it: on a page where nothing went on, our "up" was read while this one was
    /// still held, so for the page the button had never come up, and it did not count the next press as one.
    func before() { let was = on; letGo(); if was { for _ in 0..<20 where CGEventSource.buttonState(.combinedSessionState, button: .left) { sleepMs(1) } } }
    /// Also as soon as something is carried (a card, a file): macOS runs that itself from there on, and with the button held elsewhere the thing would not be let go in its place.
    func open() {
        letGo(); guard laid else { return }; laid = false
        for _ in 0..<15 where CGEventSource.buttonState(.combinedSessionState, button: .left) { sleepMs(2) }
        Grip.pane?.setFrameOrigin(Grip.away)
        while let e = NSApplication.shared.nextEvent(matching: .any, until: nil, inMode: .default, dequeue: true) { _ = e } // read away: nobody else does
    }
}
/// The programs that show web pages: Chrome and its family, Safari, and those made with Electron.
func showsPages(_ pid: pid_t) -> Bool {
    guard let ra = NSRunningApplication(processIdentifier: pid) else { return false }
    if isChromium(ra) || (ra.bundleIdentifier ?? "").hasPrefix("com.apple.Safari") { return true }
    guard let at = ra.bundleURL?.appendingPathComponent("Contents/Frameworks/Electron Framework.framework").path else { return false }
    return FileManager.default.fileExists(atPath: at)
}
func clickAt(_ p: CGPoint, button: CGMouseButton, clicks: Int, press: Double = 0) {
    let t = mouseTypes(button)
    // Arrive on the target, press long enough for an app that draws 60 pictures a second to see it, release.
    postMouse(.mouseMoved, p, .left)
    sleepMs(12)
    let n = max(1, min(clicks, 3))
    for c in 1...n {
        postMouse(t.down, p, button, clicks: Int64(c))
        sleepMs(c == n && n == 1 ? 20 : 30); if c == n && press > 30 { holdOn(press - (n == 1 ? 20 : 30)) } // `press`: a long press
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

var asciiKeys: [String: Stroke] = [:]
/// The keys of the user's Latin layout, for shortcuts while another script is chosen.
func asciiMap() -> [String: Stroke] {
    if asciiKeys.isEmpty, let s = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(), let d = layoutData(s) { asciiKeys = buildLayoutMap(d) }
    return asciiKeys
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
/// Which of them is down, as a keyboard says it: the left one of the two.
let MOD_SIDE: [(CGEventFlags, UInt64)] = [(.maskCommand, 0x8), (.maskShift, 0x2), (.maskAlternate, 0x20), (.maskControl, 0x1)]
/// Cmd, Shift, Alt and Control pressed as keys of their own, the way a hand does it. A program that draws itself (Blender, a
/// game) counts only what was really pressed: a shortcut that merely says so in its event is a plain letter to it.
/// `real`: such a program is in front while the person works beside it. The keys go to that program alone, so the person's own typing and clicking stays as it is.
var realKeys = false
func pressModifiers(_ flags: CGEventFlags) {
    if targetPid != nil || beside, !realKeys { return }
    let was = targetPid; if beside, targetPid == nil { targetPid = ownApp }; defer { targetPid = was }
    var down: CGEventFlags = []
    for (f, code) in MOD_CODES where flags.contains(f) {
        down.insert(f); var say = down.rawValue; for (g, bit) in MOD_SIDE where down.contains(g) { say |= bit }
        postKey(code, down: true, flags: CGEventFlags(rawValue: say), unicode: nil)
    }
    if !down.isEmpty { sleepMs(3) }
}

// MARK: - Letters stay where they began

/// Typing takes a while, and meanwhile a window opens by itself, the person changes to another one, or the job is stopped. So before every stroke it is asked whether the letters still go where the
/// first one went, and with the first doubt nothing more is sent. What costs nothing is asked right here: did something come in (the job was stopped), is the same program in front. Which of its
/// windows and fields has the keyboard, only that program can say: a thread of its own asks it every few milliseconds, so that no letter waits for the answer; for a password, a code or a card
/// (`careful`) it is asked before every single letter. Windows that change places for a moment get a short while to come back. The answer says how much really went out (`sent`, counted as the
/// text of the request is), why it ended (`left`: stop, window, field) and where it went (`into`), so that the caller can come back there (`back`) and type the rest.
/// What was sent and not yet taken waits in the queue of the program, and all of it would go to a window that opens in that moment. The caret tells how far the program has come (`Flow`): more
/// than a few letters are never under way, for a password not one, and with `left` it is said how many of the last ones did not arrive (`stray`).
final class Stay {
    typealias Kind = (role: String, secret: Bool, box: CGRect)
    struct Place { var pid: pid_t = 0, win = 0, field: CFTypeRef? = nil, kind: Kind? = nil, turned = Date.distantPast, ended = false, flow = Flow() } // win 0: not known, -1: none; turned: when a Tab or a Return went there, which move on by themselves; ended: it was the last one
    struct Flow { var on = false, base = 0, out = 0, seen = 0, moved = Date(), sure = false, tired = false; var under: Int { on ? out - seen : 0 } } // base: where the caret stood before the first letter; out: sent since; seen: arrived; sure: the two were equal once, which is seen to after the first letters; tired: the caret stopped going along, so nobody waits for it any more, unless it catches up
    static let BUSY = Int.min // the program did not answer in time
    /// How it looks outside. The tests with made-up windows (`--play`) put their own here.
    struct Eyes {
        var look: () -> Place?                   // nil: no answer, so nothing is known and nothing changes
        var here: () -> Bool = { true }          // the quick question
        var called: () -> Bool = calledOff, hushed: () -> Bool = IsSecureEventInputEnabled, kind: (CFTypeRef) -> Kind = Stay.kind
        var caret: (CFTypeRef) -> Int? = Stay.caret // nil: this field does not say it
    }
    static var last: (into: String, place: Place, at: Date, front: [UInt8])? = nil, eyes: Eyes? = nil
    static let WRITES: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"]
    static let ENTRIES: Set<String> = ["", "AXMenu", "AXMenuItem", "AXList", "AXRow", "AXCell", "AXStaticText", "AXOutline", "AXTable", "AXBrowser", "AXColumn"] // of the list that a field opens under itself
    private(set) var left = "", sent = 0
    private var place = Place(), doubt = "", over = false, hush = false, heard = Date.distantFuture, usual = 0.0, stray = -1 // heard: when the program last said where the keyboard is; usual: how long that takes
    private let see: Eyes, careful: Bool, secret: Bool, path: Bool, most: Int, began = Date(), lock = NSLock()

    init(_ req: [String: Any]) {
        secret = req["secret"] as? Bool == true; careful = secret || req["careful"] as? Bool == true || (beside && targetPid == nil)
        path = ["/", "~"].contains(text(req["text"]).prefix(1)); see = Stay.eyes ?? Stay.real(); most = careful ? 0 : req["chunks"] as? Bool == true ? 1 : 20 // measured: a letter takes some milliseconds to arrive, so with fewer than 20 under way the fast way would get slower; of a long text it is one piece
    }
    private var into: String { "\(place.pid):\(place.win)" }
    private func locked<T>(_ f: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return f() }

    // MARK: What is seen
    private static func real() -> Eyes {
        if beside, targetPid == nil, let q = Asker.byHand { return Eyes(look: { Place(pid: Asker.hasKeys(q.pid) ? q.pid : 0, win: windowsNow(all: true).contains { $0.id == q.win } ? q.win : -1) }) } // a question of the system
        if let to = targetPid {
            let mine = beside ? ownApp : to, look = { () -> Place? in inside(mine).map { Place(pid: to, win: kept == nil ? $0.win : 0, field: $0.field) } } // with one window only, `mayPost` watches over the window
            if !beside { return Eyes(look: look) }
            let win = keyWindow(); return Eyes(look: look, here: { wake(mine, win); return true }) // the person has changed to another program: that took the keyboard from this window, and it gets it back
        }
        let front = frontOne(); return Eyes(look: { let p = typist(), i = p > 0 ? inside(p) : nil; return p > 0 ? Place(pid: p, win: i?.win ?? 0, field: i?.field) : nil }, here: { frontOne() == front })
    }
    /// Whoever has the person's keyboard: a panel like Spotlight has it without being the program in front.
    private static func typist() -> pid_t {
        let sys = AXUIElementCreateSystemWide(); AXUIElementSetMessagingTimeout(sys, 0.2); var v: CFTypeRef? = nil, pid: pid_t = 0
        guard AXUIElementCopyAttributeValue(sys, kAXFocusedApplicationAttribute as CFString, &v) == .success, let el = v, CFGetTypeID(el) == AXUIElementGetTypeID(), AXUIElementGetPid(el as! AXUIElement, &pid) == .success else { return 0 }
        return pid
    }
    private static func inside(_ pid: pid_t) -> (win: Int, field: CFTypeRef?)? {
        let app = AXUIElementCreateApplication(pid); AXUIElementSetMessagingTimeout(app, 0.2); var w: CFTypeRef? = nil, f: CFTypeRef? = nil
        let said = AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &w); if said != .success && said != .noValue { return nil }
        var win = -1; if let w = w, CFGetTypeID(w) == AXUIElementGetTypeID() { win = windowIdOf(w as! AXUIElement) }
        guard !isBrittle(pid), AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &f) == .success, let e = f, CFGetTypeID(e) == AXUIElementGetTypeID() else { return (win, nil) }
        return (win, e)
    }
    private static func kind(_ f: CFTypeRef) -> Kind {
        let e = f as! AXUIElement; AXUIElementSetMessagingTimeout(e, 0.2); var o = CGPoint.zero, z = CGSize.zero
        if let p = axAttr(e, kAXPositionAttribute), CFGetTypeID(p) == AXValueGetTypeID() { AXValueGetValue(p as! AXValue, .cgPoint, &o) }
        if let s = axAttr(e, kAXSizeAttribute), CFGetTypeID(s) == AXValueGetTypeID() { AXValueGetValue(s as! AXValue, .cgSize, &z) }
        return (axString(axAttr(e, kAXRoleAttribute)), axString(axAttr(e, kAXSubroleAttribute)) == "AXSecureTextField", CGRect(origin: o, size: z))
    }
    private static func caret(_ f: CFTypeRef) -> Int? {
        let e = f as! AXUIElement; AXUIElementSetMessagingTimeout(e, 0.2); var v: CFTypeRef? = nil, r = CFRange(); let said = AXUIElementCopyAttributeValue(e, kAXSelectedTextRangeAttribute as CFString, &v); if said == .cannotComplete { return BUSY }
        guard said == .success, let a = v, CFGetTypeID(a) == AXValueGetTypeID(), AXValueGetValue(a as! AXValue, .cfRange, &r), r.location >= 0, r.location < 1 << 40 else { return nil }; return r.location
    }

    // MARK: What is made of it
    private func fresh(_ f: CFTypeRef?) -> Flow { var w = Flow(); if let f = f, let c = see.caret(f), c != Stay.BUSY { w.on = true; w.base = c }; return w }
    /// How far has the program come? False: it does not answer just now.
    @discardableResult private func measure() -> Bool {
        guard let f = locked({ place.flow.on ? place.field : nil }) else { return true }; let c = see.caret(f); if c == Stay.BUSY { return false }
        locked { guard place.flow.on, let now = place.field, CFEqual(now, f) else { return }; guard let c = c, c - place.flow.base >= place.flow.seen else { place.flow.on = false; return } // back: the field was emptied, or somebody else writes in it
            if c - place.flow.base > place.flow.seen { place.flow.seen = c - place.flow.base; place.flow.moved = Date() }; if place.flow.under == 0 { place.flow.tired = false; if place.flow.out > 2 { place.flow.sure = true } } }
        return true
    }
    /// Waits until the program has taken most of what was sent, so it costs no time: it writes no faster than that. A caret that did go along and now stands still is given a little longer: a page
    /// may have put the keyboard somewhere else and say so only later.
    private func pace(_ most: Int) {
        let began = Date(); var idle = locked { max(place.flow.moved, Date().addingTimeInterval(-0.02)) }
        while locked({ place.flow.under > most && !place.flow.tired }) {
            if !measure() { idle = Date() } else { idle = max(idle, locked { place.flow.moved }) }; if locked({ place.flow.under <= most }) || see.called() { return }
            judge(see.look()); if locked({ !doubt.isEmpty }) { return }; if locked({ -idle.timeIntervalSinceNow > (place.flow.sure ? 0.3 : 0.1) }) || -began.timeIntervalSinceNow > 1.5 { locked { place.flow.tired = true; if !place.flow.sure { place.flow.on = false } }; return }; sleepMs(1)
        }
    }
    /// A program that always said at once where the keyboard is, and now says nothing: a window is just opening in it, or it is busy and would take no letter anyway.
    private func overdue() -> Bool { !careful && Stay.eyes == nil && locked { -heard.timeIntervalSinceNow > max(0.06, usual * 5) && -heard.timeIntervalSinceNow < 1 } }
    /// The keyboard is in another part of the same window. Does it go on there by itself: after a Tab or a Return, from one small box for a digit to the next, out of a list into the field for
    /// searching, to an entry of the list under a field, in a page that has made its field anew? Everything else has taken it away: a question that came up in the page, or the page itself,
    /// where single letters are orders.
    private func follows(_ a: Kind, _ b: Kind) -> Bool {
        let c = a.box, d = b.box, row = c.width > 0 && c.width < 120 && abs(c.width - d.width) < 3 && abs(c.height - d.height) < 3 && abs(c.midY - d.midY) < 3 && abs(c.midX - d.midX) < c.width * 2.5
        if secret { return b.secret && (row || c == d) }
        return -place.turned.timeIntervalSinceNow < 0.6 || !Stay.WRITES.contains(a.role) || Stay.ENTRIES.contains(b.role) || (Stay.WRITES.contains(b.role) && (row || c == d))
    }
    private func judge(_ seen: Place?) { locked {
        guard let n = seen else { return }; if place.kind == nil, let f = place.field { place.kind = see.kind(f) }
        if n.pid != place.pid || (place.win > 0 && n.win != 0 && n.win != place.win) {
            // A path that is typed in a window for opening files brings up a small window of its own, which takes the rest.
            if path, n.pid == place.pid, n.win > 0, -began.timeIntervalSinceNow < 1.5, let k = place.kind, !Stay.WRITES.contains(k.role) { place.win = n.win; place.field = n.field; place.kind = nil; place.flow = Flow(); doubt = ""; return }
            doubt = "window"; return
        }
        if let a = place.field, let b = n.field, !CFEqual(a, b) { let k = see.kind(b); if let was = place.kind, !follows(was, k) { doubt = "field"; return }; place.field = b; place.kind = k; place.flow = fresh(b) } else if place.field == nil { place.field = n.field }
        doubt = secret && hush && !see.hushed() ? "field" : ""
    } }
    private func same() -> Bool {
        if !see.here() { locked { doubt = "window" }; return false }
        if careful || Stay.eyes != nil || locked({ !doubt.isEmpty }) { judge(see.look()) }; return locked { doubt.isEmpty }
    }

    /// Before the first letter; `back` has been done by then. False: nothing may be typed, and `left` says why.
    func begin(_ req: [String: Any]) -> Bool {
        let want = text(req["into"]), a = want.split(separator: ":").compactMap { Int($0) }
        let on = !careful && Stay.eyes == nil && a.count == 2 && req["back"] == nil && !text(req["text"]).isEmpty && Stay.last.map { $0.into == want && -$0.at.timeIntervalSinceNow < 0.3 && $0.front == frontOne() } ?? false // the next part of a text that is going on: the thread looks at once, and nobody waits for it
        let now = on ? nil : see.look(); place = now ?? Place(pid: targetPid ?? 0)
        if a.count == 2 { place = Stay.last.flatMap { $0.into == want ? $0.place : nil } ?? Place(pid: pid_t(a[0]), win: a[1], field: now?.field); if now == nil, !on, targetPid == nil, !isRealFront(place.pid) { left = "window"; return false } }
        if a.count != 2 || !place.flow.on { place.flow = fresh(place.field) }
        if a.count == 2, place.ended { place.turned = Date() } // the part before ended with a Tab: where it led counts, however long ago that was
        if secret { // a password goes into a field for passwords and nowhere else
            let ok = { [self] in locked { place.field.map { see.kind($0).secret } ?? see.hushed() } }, end = Date().addingTimeInterval(0.3)
            while !ok() { if Date() > end { left = "field"; return false }; sleepMs(20); if a.count != 2, let n = see.look() { locked { place = n } } }
            hush = see.hushed()
        }
        if a.count == 2 { judge(now); if text(req["text"]).isEmpty { pace(0) }; if !goesOn() { return false } }
        if !careful, Stay.eyes == nil {
            if now != nil || on { heard = Date() }
            DispatchQueue.global(qos: .userInitiated).async { [self] in while true { if locked({ over }) || Stay.eyes != nil { return }; let t = Date(), n = see.look(); locked { if n != nil { usual = usual * 0.8 - t.timeIntervalSinceNow * 0.2; if heard != .distantFuture { heard = Date() } } }; judge(n); measure(); usleep(6000) } }
        }
        return true
    }
    /// Before every stroke.
    func goesOn() -> Bool {
        if !left.isEmpty { return false }; var end = Date().addingTimeInterval(0.18)
        while true { pace(locked { !place.flow.sure && place.flow.out >= 8 } ? 0 : most); if see.called() { left = "stop"; return false }; if overdue() { end = Date().addingTimeInterval(0.18); sleepMs(2); continue }; if same() { return true }; if Date() > end { break }; sleepMs(4) }
        left = locked { doubt }; return false
    }
    /// After it was sent. False: it was held back (one window only, a question of the system), so it does not count.
    func went(_ s: String) -> Bool {
        if Asker.barred { left = "window" }; if let k = kept, !k.lost.isEmpty { k.lost = ""; left = "window" }; if !left.isEmpty { return false }
        sent += s.utf16.count; locked { if place.flow.under == 0 { place.flow.moved = Date() }; place.flow.out += s.utf16.count }; if s.contains(where: { $0.isNewline || $0 == "\t" }) { locked { place.turned = Date() } }; let turn = s.last.map { $0.isNewline || $0 == "\t" } ?? false; locked { place.ended = turn }; return true
    }
    func end(_ res: [String: Any]) -> [String: Any] {
        locked { over = true }; var out = res; out["sent"] = sent
        if left == "window" || left == "field", locked({ place.flow.on && !place.ended }) { // the last ones that arrive still count
            for _ in 0..<20 { let was = locked { place.flow.seen }; measure(); if locked({ place.flow.under <= 0 || !place.flow.on }) { break }; sleepMs(10); if Stay.eyes == nil, locked({ place.flow.seen == was && -place.flow.moved.timeIntervalSinceNow > 0.08 }) { break } }
            locked { if place.flow.on, place.flow.sure || secret { stray = max(0, place.flow.under); place.flow.out = place.flow.seen } else { place.flow.on = false } }; if stray >= 0 { out["stray"] = stray }
        }
        if place.pid > 0 { Stay.last = (into, place, Date(), Stay.eyes == nil ? frontOne() : []); out["into"] = into }
        if !left.isEmpty { out["left"] = left; out["typed"] = sent }
        if left == "window", Stay.eyes == nil { let p = Stay.typist(), f = beside && targetPid != nil ? ownApp : targetPid ?? (p > 0 ? p : realFront()?.processIdentifier ?? 0); out["by"] = [NSRunningApplication(processIdentifier: f)?.localizedName ?? "", frontTitle(f)].filter { !$0.isEmpty }.joined(separator: ": ") }
        return out
    }
    /// Back to the window that was typed into, after another one has come up by itself.
    static func goBack(_ into: String) {
        let a = into.split(separator: ":").compactMap { Int($0) }; guard a.count == 2, a[1] > 0, kept == nil else { return }; let app = beside ? ownApp : pid_t(a[0])
        if !beside, !isRealFront(app) { if AXUIElementSetAttributeValue(AXUIElementCreateApplication(app), kAXFrontmostAttribute as CFString, kCFBooleanTrue) != .success { NSRunningApplication(processIdentifier: app)?.activate(options: []) }; for _ in 0..<40 where !isRealFront(app) { sleepMs(10) } }
        if inside(app)?.win == a[1] { return }; let el = AXUIElementCreateApplication(app); AXUIElementSetMessagingTimeout(el, 0.5)
        for w in (axAttr(el, kAXWindowsAttribute) as? [AXUIElement]) ?? [] where windowIdOf(w) == a[1] { AXUIElementPerformAction(w, kAXRaiseAction as CFString); AXUIElementSetAttributeValue(w, kAXMainAttribute as CFString, kCFBooleanTrue); if beside { awake = nil; wake(app, a[1]) }; break }
        for _ in 0..<40 where inside(app)?.win != a[1] { sleepMs(10) }; sleepMs(30)
    }
}

/// A long text in pieces of up to 16 characters, each sent as one keystroke that carries its text; line ends and tabs stay
/// real keys. For documents and forms: a calculator or a terminal wants every key by itself. Between two pieces stands a real
/// key, a letter from the middle of a word: it waits for the piece in front of it, so no piece can be overtaken.
func typeChunks(_ s: String, _ stay: Stay) -> [String: Any] {
    refreshLayout()
    var piece = ""; let all = Array(s)
    func flush() {
        if piece.isEmpty || !stay.goesOn() { return }
        postKey(0, down: true, flags: [], unicode: piece); sleepMs(6)
        postKey(0, down: false, flags: [], unicode: piece); lastBare = Date(); bareRow += 1; _ = stay.went(piece); sleepMs(10)
        piece = ""
    }
    for (i, ch) in all.enumerated() {
        if !stay.left.isEmpty { break }
        if piece.utf16.count >= 11, ch.isLetter, i + 1 < all.count, all[i + 1].isLetter, let k = layoutMap[String(ch)] {
            flush(); letThemArrive(); if !stay.goesOn() { break }
            postKey(k.code, down: true, flags: k.flags, unicode: String(ch)); sleepMs(2)
            postKey(k.code, down: false, flags: k.flags, unicode: String(ch)); _ = stay.went(String(ch)); sleepMs(2); releaseModifiers(k.flags)
            continue
        }
        if ch == "\n" || ch == "\r" || ch == "\r\n" || ch == "\t" {
            flush(); letThemArrive(); sleepMs(8); if !stay.goesOn() { break }
            let code: CGKeyCode = ch == "\t" ? 48 : 36
            postKey(code, down: true, flags: [], unicode: ch == "\t" ? "\t" : "\r"); sleepMs(12)
            postKey(code, down: false, flags: [], unicode: ch == "\t" ? "\t" : "\r"); _ = stay.went(String(ch)); sleepMs(16)
            continue
        }
        if piece.utf16.count + String(ch).utf16.count > 16 { flush() }
        piece.append(ch)
    }
    flush()
    return ["ok": true, "typed": s.count, "chunks": true, "layout": layoutId]
}

/// Cuts prose so that no keystroke ends right behind a word: macOS "corrects" a word (colour, organisation, a name) in the
/// moment a space or a sign follows it and nothing else does. The space or sign goes together with the letter after it, and at
/// the end of a line with the letter before it. Letters inside a word stay keystrokes of their own; line ends and tabs too.
func proseStrokes(_ s: String) -> [String] {
    func inWord(_ c: Character) -> Bool { return c.isLetter || c.isNumber }
    func isLineEnd(_ c: Character) -> Bool { return c.isNewline || c == "\t" }
    let c = Array(s); var out: [String] = []; var i = 0
    while i < c.count {
        if inWord(c[i]) || isLineEnd(c[i]) || i == 0 || !inWord(c[i - 1]) { out.append(String(c[i])); i += 1; continue }
        var j = i
        while j < c.count && j - i < 8 && !inWord(c[j]) && !isLineEnd(c[j]) { j += 1 }
        let signs = String(c[i..<j])
        if j < c.count && inWord(c[j]) { out.append(signs + String(c[j])); i = j + 1 } else { out[out.count - 1] += signs; i = j }
    }
    return out
}

/// Two strokes that no key has (a space with its letter, an accent, a Bengali letter) never follow each other: macOS hands each
/// of them to its input methods first, some 5 to 10 ms, and while two are on their way the letters behind overtake the second:
/// "a bad" arrived as "aad b". So they are joined into one stroke, which carries the text of both.
func joined(_ strokes: [String]) -> [String] {
    var out: [String] = []; var open = false
    for s in strokes {
        let bare = layoutMap[s] == nil && !(s.first.map { $0.isNewline || $0 == "\t" } ?? true)
        if bare, open, out[out.count - 1].utf16.count + s.utf16.count <= 16 { out[out.count - 1] += s } else { out.append(s) }
        open = bare
    }
    return out
}
/// When the last stroke that no key has was sent, and how many of them went out in a row: a key behind two of them waits until they have arrived.
var lastBare = Date.distantPast; var bareRow = 0
func letThemArrive() {
    if bareRow > 1 { let ms = 40 + lastBare.timeIntervalSinceNow * 1000; if ms > 0 { sleepMs(ms) } }
    bareRow = 0
}

func typeText(_ s: String, keyDelay: Double, hold: Double = 12, prose: Bool = false, _ stay: Stay) -> [String: Any] {
    refreshLayout()
    var mapped = 0, unicodeOnly = 0
    var used: CGEventFlags = []
    for stroke in prose ? joined(proseStrokes(s)) : s.map({ String($0) }) {
        if !stay.goesOn() { break }
        let str = stroke == "\r\n" ? "\n" : stroke // the two are one character to Swift, and no key has it
        if let k = layoutMap[str] {
            mapped += 1; letThemArrive()
            used.formUnion(k.flags)
            let u: String? = (str == "\n" || str == "\r") ? "\r" : str
            postKey(k.code, down: true, flags: k.flags, unicode: u)
            sleepMs(hold) // a real key is held briefly; instant down/up pairs were dropped by some apps
            postKey(k.code, down: false, flags: k.flags, unicode: u)
        } else {
            // No key on this layout (emoji, CJK, a dead-key accent): send the text itself.
            unicodeOnly += 1
            postKey(0, down: true, flags: [], unicode: str)
            sleepMs(hold)
            postKey(0, down: false, flags: [], unicode: str); lastBare = Date(); bareRow += 1
        }
        if !stay.went(stroke) { break }
        sleepMs(keyDelay) // human pace: at 6 ms apart Calculator lost random keys
    }
    releaseModifiers(used)
    return ["ok": true, "typed": s.count, "mapped": mapped, "unicodeOnly": unicodeOnly, "layout": layoutId]
}

// MARK: - A long text at once

/// Hands over a long text the way a person pastes it. It is only promised to the clipboard: the program asks for it in the
/// moment it pastes, so it is certain that it has it, and nothing waits longer than that.
final class Handover: NSObject, NSPasteboardItemDataProvider {
    let words: String; var asked: Date?
    init(_ s: String) { words = s }
    func pasteboard(_ pasteboard: NSPasteboard?, item: NSPasteboardItem, provideDataForType type: NSPasteboard.PasteboardType) {
        item.setString(words, forType: type); asked = Date()
    }
}
/// What lies on the clipboard, to be put back; nil when it cannot be kept whole: macOS would ask the person before it lets a
/// program read it, it is very large, or it is only promised by the program it comes from.
func keptClipboard(_ pb: NSPasteboard) -> [NSPasteboardItem]? {
    let items = pb.pasteboardItems ?? []
    if items.isEmpty { return (pb.types ?? []).isEmpty ? [] : nil }
    if pb.responds(to: Selector(("accessBehavior"))), (pb.value(forKey: "accessBehavior") as? NSNumber)?.intValue != 2 { return nil }
    if items.count > 200 || items.contains(where: { $0.types.contains { $0.rawValue.contains("promise") } }) { return nil }
    var out: [NSPasteboardItem] = [], size = 0; let until = Date().addingTimeInterval(0.4)
    for it in items {
        let copy = NSPasteboardItem()
        for t in it.types {
            guard let d = it.data(forType: t) else { continue }
            size += d.count; if size > 32_000_000 || Date() > until { return nil }
            copy.setData(d, forType: t)
        }
        if !it.types.isEmpty && copy.types.isEmpty { return nil }
        out.append(copy)
    }
    return out
}
/// For tests on a computer that somebody uses: the clipboard is left alone, and a long text is typed.
let leavesClipboard = ProcessInfo.processInfo.environment["SWOOPDIVE_LEAVES_CLIPBOARD"] != nil
func pasteText(_ s: String, wait: Double, rest: Double) throws -> [String: Any] {
    if leavesClipboard { return ["ok": true, "pasted": false, "why": "clipboard"] }
    let pb = NSPasteboard.general, began = Date(), stay = Stay(["careful": true]); if !stay.begin([:]) { return ["ok": true, "pasted": false, "why": "window"] }
    guard let kept = keptClipboard(pb) else { return ["ok": true, "pasted": false, "why": "clipboard"] }
    let hand = Handover(s), item = NSPasteboardItem()
    item.setDataProvider(hand, forTypes: [.string])
    // Programs that keep a history of the clipboard leave these two out.
    for t in ["org.nspasteboard.TransientType", "org.nspasteboard.AutoGeneratedType"] { item.setData(Data(), forType: NSPasteboard.PasteboardType(t)) }
    pb.prepareForNewContents(with: .currentHostOnly) // not to the person's other devices
    pb.writeObjects([item]); let mine = pb.changeCount
    func back() {
        guard pb.changeCount == mine else { return } // somebody copied something meanwhile: that stays
        pb.clearContents(); if !kept.isEmpty { pb.writeObjects(kept) }
    }
    if !stay.goesOn() { back(); return stay.end(["ok": true, "pasted": false, "why": "window"]) }
    do { _ = try pressCombo("cmd+v", holdMs: 0) } catch { back(); throw error }
    let pressed = Date()
    while hand.asked == nil, Date().timeIntervalSince(pressed) < wait / 1000 { _ = RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.004)); sleepMs(1) }
    let took = hand.asked.map { $0.timeIntervalSince(pressed) * 1000 }
    if took != nil { let until = Date().addingTimeInterval(rest / 1000); while Date() < until { _ = RunLoop.current.run(mode: .default, before: until); sleepMs(1) } }
    back()
    return ["ok": true, "pasted": took != nil, "typed": took != nil ? s.count : 0, "why": took != nil ? "" : "not taken", "takenMs": Int(took ?? -1), "ms": Int(Date().timeIntervalSince(began) * 1000)]
}

let NAMED: [String: CGKeyCode] = [
    "return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51, "escape": 53, "esc": 53,
    "capslock": 57, "left": 123, "right": 124, "down": 125, "up": 126, "home": 115, "end": 119,
    "pageup": 116, "pagedown": 121, "forwarddelete": 117, "help": 114,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100,
    "f9": 101, "f10": 109, "f11": 103, "f12": 111, "f13": 105, "f14": 107, "f15": 113,
    "cmd": 55, "command": 55, "meta": 55, "shift": 56, "alt": 58, "option": 58, "ctrl": 59, "control": 59,
    "numpad0": 82, "numpad1": 83, "numpad2": 84, "numpad3": 85, "numpad4": 86, "numpad5": 87, "numpad6": 88, "numpad7": 89, "numpad8": 91, "numpad9": 92,
    "numpaddecimal": 65, "numpadmultiply": 67, "numpadadd": 69, "numpaddivide": 75, "numpadenter": 76, "numpadsubtract": 78, "numpadequal": 81,
]

/// Signs that are said by name, the plus above all: it is what stands between the keys of a combination.
let SIGN_NAMES: [String: String] = ["plus": "+", "minus": "-", "hyphen": "-", "equals": "=", "equal": "=", "comma": ",", "period": ".", "slash": "/"]

/// macOS switches the keyboard a moment after the keys: as soon as it has, the one that was chosen before is chosen again.
func keepKeyboard(_ was: TISInputSource) {
    let id = inputSourceString(was, kTISPropertyInputSourceID), end = Date().addingTimeInterval(0.35)
    while Date() < end {
        CFRunLoopRunInMode(.defaultMode, 0.015, false) // a program without a running loop is not told of the change
        if let now = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue(), inputSourceString(now, kTISPropertyInputSourceID) != id { TISSelectInputSource(was); return }
    }
}
/// The keys for sound and music. They belong to the whole computer and to no window, so macOS takes them as an event of its own kind.
let MEDIA: [String: Int] = ["volumeup": 0, "volumedown": 1, "mute": 7, "playpause": 16, "nexttrack": 17, "previoustrack": 18]
func pressMedia(_ key: Int) throws {
    if kept != nil { throw bad("bad_request", "with one window only, sound and music stay with the person") }
    for down in [true, false] {
        guard let e = NSEvent.otherEvent(with: .systemDefined, location: .zero, modifierFlags: NSEvent.ModifierFlags(rawValue: down ? 0xa00 : 0xb00), timestamp: 0, windowNumber: 0, context: nil,
                                         subtype: 8, data1: (key << 16) | ((down ? 0xa : 0xb) << 8), data2: -1)?.cgEvent else { throw bad("error", "macOS did not make the key") }
        if playPosted != nil { playPosted!.append(["type": Int(e.type.rawValue), "to": 0, "own": false]); continue }
        lastPostAt = Date(); e.post(tap: .cghidEventTap); sleepMs(12)
    }
}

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
    main = SIGN_NAMES[main] ?? main
    if let m = MEDIA[main] { try pressMedia(m); return ["ok": true] }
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
    } else if main.count == 1, let k = asciiMap()[main] {
        // A layout without Latin letters (Cyrillic, Arabic, …): macOS takes shortcuts from the Latin layout beside it.
        code = k.code
        flags.formUnion(k.flags)
        unicode = flags.contains(.maskCommand) || flags.contains(.maskControl) ? nil : main
    } else if main.count == 1 {
        // Key code 0 is the A key: with cmd it would be "select all", so a character no key has is only typed, never a shortcut.
        if !flags.intersection([.maskCommand, .maskControl]).isEmpty { throw bad("bad_request", "no key for \(main) on this keyboard") }
        code = 0
        unicode = main
    } else {
        throw bad("bad_request", "unknown key: \(main)")
    }
    // Control and the space bar make an area large in one app and choose the next word in another, and macOS takes the same keys to switch the person's keyboard. The app gets them; the keyboard stays theirs.
    let theirs = main == "space" && flags.contains(.maskControl) ? TISCopyCurrentKeyboardInputSource()?.takeRetainedValue() : nil
    defer { if let theirs { keepKeyboard(theirs) } }
    pressModifiers(flags)
    if main.hasPrefix("numpad") { flags.insert(.maskNumericPad) }
    postKey(code, down: true, flags: flags, unicode: unicode)
    if holdMs > 30 { holdOn(holdMs) } else { sleepMs(holdMs > 0 ? holdMs : 12) } // held for long it comes up as soon as it is called off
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
    if let hit = regular.first(where: { appName($0).lowercased() == lower }) { return hit }
    if let hit = apps.first(where: { appName($0).lowercased() == lower }) { return hit }
    // The name in the Applications folder can be another one than the app gives itself: "Visual Studio Code" runs as "Code".
    if let hit = regular.first(where: { ($0.bundleURL?.deletingPathExtension().lastPathComponent ?? "").lowercased() == lower }) { return hit }
    return regular.first(where: { appName($0).lowercased().contains(lower) })
}
/// The app in front right now. NSWorkspace learns of app switches through the main run loop, which this helper (it
/// blocks on stdin) does not run by itself: without a turn of it here the answer stays the app that was in front
/// when the helper started. Accessibility's focused app is asked first; it needs no run loop.
func frontApp() -> NSRunningApplication? {
    if beside, ownApp > 0, let mine = NSRunningApplication(processIdentifier: ownApp), !mine.isTerminated { return mine }
    turnRunLoop()
    let sys = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(sys, 0.3)
    var v: CFTypeRef? = nil
    if AXUIElementCopyAttributeValue(sys, kAXFocusedApplicationAttribute as CFString, &v) == .success, let el = v, CFGetTypeID(el) == AXUIElementGetTypeID() {
        var pid: pid_t = 0
        if AXUIElementGetPid(el as! AXUIElement, &pid) == .success, let ra = NSRunningApplication(processIdentifier: pid) { return Asker.asks(pid) ? NSRunningApplication(processIdentifier: Asker.beneath()) : ra }
    }
    let f = NSWorkspace.shared.frontmostApplication
    return f.map { Asker.asks($0.processIdentifier) } == true ? NSRunningApplication(processIdentifier: Asker.beneath()) : f
}
/// Some apps put a sign nobody sees into their name ("\u{200E}WhatsApp"): it is left out, or the app would never be the one that was named.
func appName(_ ra: NSRunningApplication) -> String { String(String.UnicodeScalarView((ra.localizedName ?? "").unicodeScalars.filter { $0.properties.generalCategory != .format })).trimmingCharacters(in: .whitespaces) }
func appInfo(_ ra: NSRunningApplication?) -> [String: Any] {
    guard let ra = ra else { return [:] }
    return ["name": appName(ra), "bundleId": ra.bundleIdentifier ?? "", "pid": Int(ra.processIdentifier), "file": ra.bundleURL?.deletingPathExtension().lastPathComponent ?? ""]
}

// MARK: - Beside the person

/// SwoopDive works with a pointer of its own: its clicks and keys go to the window it works in, wherever that lies on the screen.
/// The person's mouse, their keyboard and the app they have in front stay theirs. `ownApp` is what "the app in front" means for
/// SwoopDive then, and the picture shows the screen as if that app's window lay on top.
var beside = false
var ownApp: pid_t = 0
var aimed: ScreenWindow? = nil // where the mouse events of this request go
var signPid: pid_t = 0         // SwoopDive's own sign and pointer
struct ScreenWindow { let id: Int; let pid: pid_t; let layer: Int; let box: CGRect; var alpha = 1.0 }

func realFront() -> NSRunningApplication? { let b = beside; beside = false; defer { beside = b }; return frontApp() }

/// Every window on the screen, the front one first. `clear`: also those that are drawn quite clear just now, and SwoopDive's own sign.
/// With "one window only" those that belong to it (OneWindow.swift); `all`: every one all the same.
func windowsNow(clear: Bool = false, all every: Bool = false) -> [ScreenWindow] {
    if !every, kept != nil { return keptOnly(windowsNow(clear: clear, all: true)) }
    if let made = playWindows { return made }
    let all = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? []
    return all.compactMap { w in
        guard let b = w[kCGWindowBounds as String], let box = CGRect(dictionaryRepresentation: b as! CFDictionary), let id = w[kCGWindowNumber as String] as? Int, let pid = w[kCGWindowOwnerPID as String] as? Int else { return nil }
        let alpha = (w[kCGWindowAlpha as String] as? Double) ?? 1; if !clear && (alpha < 0.02 || pid_t(pid) == signPid) { return nil }
        return ScreenWindow(id: id, pid: pid_t(pid), layer: (w[kCGWindowLayer as String] as? Int) ?? 0, box: box, alpha: clear && (w[kCGWindowSharingState as String] as? Int) == 0 ? 0 : alpha) // one that lets nobody take a picture of it is not in the picture either
    }
}
// MARK: - Questions of the system
//
// macOS itself asks the person for a permission or a password, in a window that belongs to a process of its own. SwoopDive may answer there like anywhere else: that is the owner's decision and the
// default (README, "When the computer itself asks something"). Only when the user has switched that off in the settings (`leave`, with every request) is that answer theirs, whatever the job says and whatever the AI writes:
// nothing is clicked in such a window, no key goes to it, and it never counts as the app in front. `may` refuses a whole command before anything of it is done; `bars` is the last gate, which
// every single event passes, also those of the reflexes. A process is known by the file it runs from, in the part of the disk that nobody can write to, never by its name or its words.
//
// Not known here, because their process does a lot more: the question whether a program from the internet shall be opened (CoreServicesUIAgent), the permission for notifications, which is a
// notice like any other, and what an app draws in its own window.
enum Asker {
    static let files = ["UserNotificationCenter.app", "universalAccessAuthWarn.app", "SecurityAgent.bundle", "coreautha.bundle", "LocalAuthenticationRemoteService.xpc", "AuthorizationPromptService.app", "CoreLocationAgent.app", "NetAuthAgent.app", "KerberosAgent.bundle", "EscrowSecurityAlert.app", "Keychain Circle Notification.app", "AuthKitUIMacService.app", "MCXDiskAuthorization.app"]
    static let why = "macOS asks the person something there, and that answer is theirs"
    static var leave = false // the user answers these themselves; false: such a window is a window like any other
    static let inApp = (Bundle.main.executablePath ?? CommandLine.arguments[0]).contains(".app/")
    /// Only for the tests: the file of a program of ours that plays such a question. A helper that lies in an app does not listen to it.
    static let stand = inApp ? "" : ProcessInfo.processInfo.environment["SWOOPDIVE_TEST_ASKER"] ?? ""
    static var made: Set<pid_t>? = nil, madeFront: pid_t = 0 // the tests with made-up windows (`--play`)
    static func isOne(_ file: String) -> Bool { (file.hasPrefix("/System/") && files.contains { file.contains("/\($0)/") }) || (!stand.isEmpty && file == stand) }
    static func file(_ pid: pid_t) -> String { var b = [CChar](repeating: 0, count: 4096); return proc_pidpath(pid, &b, UInt32(b.count)) > 0 ? String(cString: b) : "" }
    static func asks(_ pid: pid_t) -> Bool { if let m = made { return m.contains(pid) }; return leave && pid > 0 && isOne(file(pid)) }
    /// SwoopDive may answer: the window of the question that it clicked last. Its program belongs to another user of the system and takes nothing that is sent to it alone, so the
    /// computer's own mouse and keyboard do it, as a hand does, for as long as that window is open and nothing else has been clicked.
    static var byHand: (win: Int, pid: pid_t)? = nil
    static func handles(_ w: ScreenWindow?) -> Bool { guard !leave, made == nil, let w = w, isOne(file(w.pid)) else { return false }; return true }
    static func stillOpen() -> Bool { guard let q = byHand else { return false }; if leave || !windowsNow().contains(where: { $0.id == q.win }) { byHand = nil; return false }; return true }
    /// Would a key go there? Otherwise it would land in whatever the person has in front.
    static func hasKeys(_ q: pid_t) -> Bool {
        if isRealFront(q) || IsSecureEventInputEnabled() { return true }; let sys = AXUIElementCreateSystemWide(); AXUIElementSetMessagingTimeout(sys, 0.2); var v: CFTypeRef? = nil, pid: pid_t = 0
        guard AXUIElementCopyAttributeValue(sys, kAXFocusedApplicationAttribute as CFString, &v) == .success, let el = v, CFGetTypeID(el) == AXUIElementGetTypeID(), AXUIElementGetPid(el as! AXUIElement, &pid) == .success else { return false }
        return pid == q
    }
    private static let lock = NSLock()
    private static var kept: (at: Date, all: [ScreenWindow], asked: Bool) = (.distantPast, [], false)
    /// The windows on the screen, the front one first, not older than `ms`, and nothing at all while none of them asks: that is nearly always.
    static func windows(_ ms: Double = 30) -> [ScreenWindow] {
        lock.lock(); defer { lock.unlock() }
        if playWindows != nil || -kept.at.timeIntervalSinceNow * 1000 > ms { let all = windowsNow(all: true); var known: [pid_t: Bool] = [:]; kept = (Date(), all, all.contains { w in guard w.box.width >= 40, w.box.height >= 30 else { return false }; if let k = known[w.pid] { return k }; let k = asks(w.pid); known[w.pid] = k; return k }) }
        return kept.asked ? kept.all : []
    }
    /// The question that lies at a point, as the picture shows it: the first window there that is not one of the clear ones over everything.
    static func at(_ p: CGPoint) -> ScreenWindow? {
        let all = windows(); if all.isEmpty { return nil }; let over = covering(all)
        for w in all where w.box.contains(p) && !over.contains(w.id) && !isHidden(w.pid) { if w.box.width >= 40, asks(w.pid) { return w }; if w.pid == ownApp || (w.layer >= 0 && w.layer < 20 && isApp(w.pid)) { return nil } }
        return nil
    }
    /// Has a question the keyboard? One for a password takes it without being the app in front; that the keys are kept secret then gives it away.
    static func keyboard() -> Bool {
        let l = windows(100).filter { asks($0.pid) }; if l.isEmpty { return false }
        if made != nil { return asks(madeFront) }
        if l.contains(where: { isRealFront($0.pid) }) || (IsSecureEventInputEnabled() && l.contains { let f = file($0.pid); return f.contains("/SecurityAgent.bundle/") || f.contains("/coreautha.bundle/") }) { return true }
        let sys = AXUIElementCreateSystemWide(); AXUIElementSetMessagingTimeout(sys, 0.2); var v: CFTypeRef? = nil, pid: pid_t = 0
        guard AXUIElementCopyAttributeValue(sys, kAXFocusedApplicationAttribute as CFString, &v) == .success, let el = v, CFGetTypeID(el) == AXUIElementGetTypeID(), AXUIElementGetPid(el as! AXUIElement, &pid) == .success else { return false }
        return asks(pid)
    }
    /// The question that is open now, by the number of its window; nothing while others lie over all of it.
    static func open() -> [String: Any]? {
        for w in windows(100) where w.box.width >= 40 && w.box.height >= 30 && asks(w.pid) {
            let b = w.box.insetBy(dx: Swift.min(12, w.box.width / 4), dy: Swift.min(12, w.box.height / 4))
            if [CGPoint(x: b.midX, y: b.midY), CGPoint(x: b.minX, y: b.minY), CGPoint(x: b.maxX, y: b.minY), CGPoint(x: b.minX, y: b.maxY), CGPoint(x: b.maxX, y: b.maxY)].contains(where: { at($0)?.id == w.id }) { return ["id": w.id, "keys": keyboard()] }
        }
        return nil
    }
    /// What is in front when the question is left out: the app of the topmost window that an app has. 0: there is none.
    static func beneath() -> pid_t { windowsNow().first { $0.layer == 0 && $0.box.width > 60 && $0.box.height > 60 && isApp($0.pid) && !asks($0.pid) }?.pid ?? 0 }
    /// Which question has the front, so that it gets it back when an app of SwoopDive takes it by itself.
    static func inFront() -> pid_t? { windows(100).first { asks($0.pid) && isRealFront($0.pid) }?.pid }
    /// Before a reflex: what stands in the way, or nothing. Without a place it is a key.
    static func stops(_ click: CGPoint?) -> String { if let p = click { return at(p) != nil ? why : "" }; return !beside && keyboard() ? why : "" }
    /// Before a command: nothing of it is done when it would end in a question.
    static func may(_ cmd: String, _ req: [String: Any]) throws {
        let no = { (yes: Bool) throws in if yes { throw bad("system_asks", why) } }
        if let p = targetPid { try no(["click", "down", "drag", "scroll", "type", "paste", "key"].contains(cmd) && asks(p)) }
        switch cmd {
        case "click", "down", "scroll": if req["menu"] as? Bool != true { try no(at(point(req)) != nil) }
        case "drag": if req["only"] as? Bool != true { try no(([point(req), point(req, "x2", "y2")] + ((req["through"] as? [[Any]]) ?? []).filter { $0.count >= 2 }.map { CGPoint(x: num($0[0]), y: num($0[1])) }).contains { at($0) != nil }) }
        case "key", "type", "paste": try no(!beside && targetPid == nil && keyboard())
        case "activate", "ax_press": if let ra = runningApp(text(req["app"])) { try no(asks(ra.processIdentifier)) }
        default: break
        }
    }
    private static var cut = false, cutKey = false
    static var barred = false // something was held back since this was last looked at
    /// The last gate. A button or a key that comes up is let through, unless it never went down.
    static func bars(_ t: CGEventType, _ p: CGPoint, to pid: pid_t?) -> Bool {
        var no = false; let there = { () -> Bool in pid.map { asks($0) } == true || at(p) != nil }
        switch t {
        case .leftMouseDown, .rightMouseDown, .otherMouseDown: no = there(); cut = no
        case .leftMouseUp, .rightMouseUp, .otherMouseUp: no = cut; cut = false
        case .leftMouseDragged, .rightMouseDragged, .otherMouseDragged: no = cut
        case .scrollWheel: no = there()
        case .keyDown: no = pid.map { asks($0) } ?? (!windows(100).isEmpty && keyboard()); cutKey = no
        case .keyUp: no = cutKey; cutKey = false
        default: break
        }
        if no { barred = true }; return no
    }
}

/// Is a small window of the app open right below or above this field, as Safari's list of accounts is?
func listAt(_ field: CGRect, pid: pid_t) -> Bool {
    windowsNow().contains { w in
        guard w.pid == pid || !isApp(w.pid), w.box.width >= 40, w.box.width < 700, w.box.height >= 12, w.box.height < 460 else { return false }
        guard abs(w.box.minX - field.minX) <= 40 || (w.box.minX < field.maxX && w.box.maxX > field.maxX - 40) else { return false }
        return (w.box.minY > field.maxY - 10 && w.box.minY < field.maxY + 26) || (w.box.maxY < field.minY + 10 && w.box.maxY > field.minY - 26)
    }
}
/// Has it an icon in the Dock? What has none works for another app, as the service does that draws the dialog for saving.
var apps: [pid_t: Bool] = [:]
let appsLock = NSLock()
func isApp(_ pid: pid_t) -> Bool {
    appsLock.lock(); defer { appsLock.unlock() }
    if let known = apps[pid] { return known }
    let is_ = NSRunningApplication(processIdentifier: pid)?.activationPolicy == .regular
    apps[pid] = is_
    return is_
}
/// The app SwoopDive was started from is not in the pictures, so nothing is clicked in it either.
var hostPid: pid_t = 0 // the program that floats a window of its own over everything (`host`): no click is meant for that window
func isHidden(_ pid: pid_t) -> Bool { if pid == hostPid && pid > 0 && pid != ownApp { return true }; return !watchBundle.isEmpty && pid != ownApp && NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == watchBundle }
/// The windows of others that lie over the front window of `ownApp`: left out of the picture, and out of the way of a click.
/// With them goes what they hide from the person now: no picture shows more of their other windows than they see themselves.
func covering(_ all: [ScreenWindow]) -> Set<Int> {
    guard beside, ownApp > 0, let k = all.firstIndex(where: { $0.pid == ownApp && $0.layer == 0 && $0.box.width > 60 && $0.box.height > 60 }) else { return [] }
    let over = all[..<k].filter { $0.pid != ownApp && $0.layer >= 0 && $0.layer < 20 && $0.box.intersects(all[k].box) && isApp($0.pid) }
    let under = over.isEmpty ? [] : all[k...].filter { u in u.pid != ownApp && u.layer >= 0 && u.layer < 20 && over.contains { $0.box.intersects(u.box) } }
    return Set((over + under).map { $0.id })
}
/// The window at a point as the picture shows it.
func windowAt(_ p: CGPoint) -> ScreenWindow? {
    let all = windowsNow(), over = covering(all), dock = dockPid(), notices = noticePid() // the Dock's window lies clear over the whole screen, and that of the notices, too, as long as one of them is there
    return all.first { $0.layer < 500 && !over.contains($0.id) && $0.box.contains(p) && $0.pid != dock && !isHidden($0.pid) && ($0.pid != notices || $0.layer < 1 || noticeAt(p, notices)) }
}
func noticePid() -> pid_t { NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.notificationcenterui").first?.processIdentifier ?? 0 }
/// Is there a notice itself at this point, and not only the clear window around it?
func noticeAt(_ p: CGPoint, _ pid: pid_t) -> Bool {
    let app = AXUIElementCreateApplication(pid); AXUIElementSetMessagingTimeout(app, 0.3)
    var hit: AXUIElement? = nil
    guard AXUIElementCopyElementAtPosition(app, Float(p.x), Float(p.y), &hit) == .success, let el = hit, let at = axAttr(el, kAXPositionAttribute), let size = axAttr(el, kAXSizeAttribute) else { return false }
    var o = CGPoint.zero, s = CGSize.zero; AXValueGetValue(at as! AXValue, .cgPoint, &o); AXValueGetValue(size as! AXValue, .cgSize, &s)
    return CGRect(origin: o, size: s).contains(p) && s.width < 700 && s.height < 700
}
func dockPid() -> pid_t { NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.dock").first?.processIdentifier ?? 0 }
/// The app whose icon in the Dock is at a point.
func dockApp(_ p: CGPoint) -> URL? {
    if kept != nil { return nil }
    let dock = AXUIElementCreateApplication(dockPid()); AXUIElementSetMessagingTimeout(dock, 0.3)
    var hit: AXUIElement? = nil
    guard AXUIElementCopyElementAtPosition(dock, Float(p.x), Float(p.y), &hit) == .success, let el = hit, axString(axAttr(el, kAXSubroleAttribute)) == "AXApplicationDockItem" else { return nil }
    return axAttr(el, kAXURLAttribute) as? URL
}

/// Menus stand in a layer of their own, and so does whatever wants to float above everything: SwoopDive's own box (the program that started this one), or a bar of somebody else. Those do not close when
/// something is chosen. One that stayed where it was through a whole wait is known from then on.
let mother = getppid()
var floats = Set<Int>()
func openMenuWindows() -> [ScreenWindow] { windowsNow().filter { $0.layer == 101 && $0.box.width > 20 && $0.box.height > 12 && $0.pid != mother && !floats.contains($0.id) } }

let skyLight = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY)
func symbol<T>(_ name: String, _ type: T.Type) -> T? {
    guard let f = dlsym(skyLight, name) ?? dlsym(UnsafeMutableRawPointer(bitPattern: -2), name) else { return nil }
    return unsafeBitCast(f, to: T.self)
}
typealias PostToPid = @convention(c) (pid_t, CGEvent) -> Void
typealias PlaceInWindow = @convention(c) (CGEvent, CGPoint) -> Void
typealias PostRecord = @convention(c) (UnsafeMutableRawPointer, UnsafeMutablePointer<UInt8>) -> Int32
typealias SerialOf = @convention(c) (pid_t, UnsafeMutableRawPointer) -> Int32
typealias FrontSerial = @convention(c) (UnsafeMutableRawPointer) -> Int32
typealias Responsible = @convention(c) (pid_t) -> pid_t
let responsible = symbol("responsibility_get_pid_responsible_for_pid", Responsible.self)
typealias WindowOfElement = @convention(c) (AXUIElement, UnsafeMutablePointer<UInt32>) -> Int32
let postToPid = symbol("SLEventPostToPid", PostToPid.self), placeInWindow = symbol("CGEventSetWindowLocation", PlaceInWindow.self)
let postRecord = symbol("SLPSPostEventRecordTo", PostRecord.self), serialOf = symbol("GetProcessForPID", SerialOf.self)
let frontSerial = symbol("_SLPSGetFrontProcess", FrontSerial.self), windowOfElement = symbol("_AXUIElementGetWindow", WindowOfElement.self)

func serial(_ pid: pid_t) -> [UInt8] { var n = [UInt8](repeating: 0, count: 8); _ = serialOf?(pid, &n); return n }
/// Is this app the one the person has in front? Quick, and from any thread.
func isRealFront(_ pid: pid_t) -> Bool {
    guard let f = frontSerial else { return NSWorkspace.shared.frontmostApplication?.processIdentifier == pid }
    var n = [UInt8](repeating: 0, count: 8); _ = f(&n)
    return n == serial(pid)
}
/// Tells an app that one of its windows has the keyboard, without bringing it to the front: only then does it take keys and clicks as usual.
/// When the person changes to another app, the system takes the keyboard from that window again: `front` is who was in front then.
var awake: (pid: pid_t, win: Int, at: Date, front: [UInt8])? = nil
func frontOne() -> [UInt8] { var n = [UInt8](repeating: 0, count: 8); _ = frontSerial?(&n); return n }
func wake(_ pid: pid_t, _ win: Int) {
    // Being woken ends what is under way in a window. While a button of SwoopDive's own is down nothing is woken, whoever asks for it: the pull goes on by itself, also behind another app.
    if let p = pressedAt { if -p.timeIntervalSinceNow < 130 { return }; pressedAt = nil }
    if playPosted != nil { playWoken.append(win); return }
    if isRealFront(pid) { awake = nil; return }
    if let a = awake, a.pid == pid, a.win == win, -a.at.timeIntervalSinceNow < 20, a.front == frontOne() || !openMenuWindows().isEmpty { return } // nor is an open menu closed by it
    if let a = awake, a.pid != pid { sleepAgain(a.pid, a.win) }
    guard let send = postRecord else { return }
    var n = serial(pid), w = UInt32(win)
    var b = [UInt8](repeating: 0, count: 0xf8); b[4] = 0xf8; b[8] = 0x0d; b[0x8a] = 1; memcpy(&b[0x3c], &w, 4)
    _ = send(&n, &b)
    var k = [UInt8](repeating: 0, count: 0xf8); k[4] = 0xf8; k[0x3a] = 0x10; memcpy(&k[0x3c], &w, 4); for i in 0x20..<0x30 { k[i] = 0xff }
    k[8] = 1; _ = send(&n, &k); k[8] = 2; _ = send(&n, &k)
    awake = (pid, win, Date(), frontOne())
    sleepMs(20)
}
func sleepAgain(_ pid: pid_t, _ win: Int) {
    if isRealFront(pid) { return }
    var n = serial(pid), w = UInt32(win)
    var b = [UInt8](repeating: 0, count: 0xf8); b[4] = 0xf8; b[8] = 0x0d; b[0x8a] = 2; memcpy(&b[0x3c], &w, 4)
    _ = postRecord?(&n, &b)
}
/// The window of `ownApp` that has its keyboard: as accessibility says, else its front one.
func keyWindow() -> Int {
    if let k = kept { return k.keyWindow() }
    let el = AXUIElementCreateApplication(ownApp); AXUIElementSetMessagingTimeout(el, 0.5)
    if let w = axAttr(el, kAXFocusedWindowAttribute), CFGetTypeID(w) == AXUIElementGetTypeID(), let f = windowOfElement { var id: UInt32 = 0; if f(w as! AXUIElement, &id) == 0, id > 0 { return Int(id) } }
    return windowsNow().first { $0.pid == ownApp && $0.layer == 0 && $0.box.width > 60 }?.id ?? 0
}
/// The dialogs for opening and saving are drawn by a service of macOS, which has a window of its own in the very place of the
/// one that is seen. What is not in front gets its clicks and keys only there.
func dialogService(_ w: ScreenWindow) -> ScreenWindow? {
    let all = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.appkit.xpc.openAndSavePanelService").map { $0.processIdentifier }
    if all.isEmpty { return nil }
    // An app that another program has started (a terminal, a launcher) answers to that one, and so does its dialog.
    let mine = all.filter { p in responsible.map { let r = $0(p); return r == w.pid || r == $0(w.pid) } ?? true }
    if mine.isEmpty { return nil }
    for x in (CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]]) ?? [] {
        guard let pid = x[kCGWindowOwnerPID as String] as? Int, mine.contains(pid_t(pid)), let id = x[kCGWindowNumber as String] as? Int, let b = x[kCGWindowBounds as String], let box = CGRect(dictionaryRepresentation: b as! CFDictionary) else { continue }
        if abs(box.minX - w.box.minX) < 2 && abs(box.minY - w.box.minY) < 2 && abs(box.width - w.box.width) < 2 && abs(box.height - w.box.height) < 2 { return ScreenWindow(id: id, pid: pid_t(pid), layer: w.layer, box: w.box) }
    }
    return nil
}
/// Who takes the keys of `ownApp`: itself, or the service that draws the dialog in its window.
func keyPid(_ win: Int) -> pid_t {
    guard let w = windowsNow().first(where: { $0.id == win }) else { return ownApp }
    return dialogService(w)?.pid ?? ownApp
}
func frontTitle(_ pid: pid_t) -> String {
    let el = AXUIElementCreateApplication(pid); AXUIElementSetMessagingTimeout(el, 0.5)
    guard let w = axAttr(el, kAXFocusedWindowAttribute), CFGetTypeID(w) == AXUIElementGetTypeID() else { return "" }
    return axString(axAttr(w as! AXUIElement, kAXTitleAttribute))
}
func focusedRole(_ pid: pid_t) -> String {
    if isBrittle(pid) { return "" }
    let el = AXUIElementCreateApplication(pid); AXUIElementSetMessagingTimeout(el, 0.5)
    guard let f = axAttr(el, kAXFocusedUIElementAttribute), CFGetTypeID(f) == AXUIElementGetTypeID() else { return "" }
    return axString(axAttr(f as! AXUIElement, kAXRoleAttribute))
}
/// Where the next letter goes: the caret, else the field that has the keyboard. Empty when neither is known.
func caretPlace() -> [String: Any] {
    let pid = beside ? keyPid(keyWindow()) : frontApp()?.processIdentifier ?? 0
    let app = AXUIElementCreateApplication(pid); AXUIElementSetMessagingTimeout(app, 0.15)
    guard pid > 0, !isBrittle(pid), let v = axAttr(app, kAXFocusedUIElementAttribute), CFGetTypeID(v) == AXUIElementGetTypeID() else { return ["ok": true] }
    let f = v as! AXUIElement; AXUIElementSetMessagingTimeout(f, 0.15); if let k = kept, !k.has(f) { return ["ok": true] }
    if let sel = axAttr(f, kAXSelectedTextRangeAttribute), CFGetTypeID(sel) == AXValueGetTypeID() {
        var r = CFRange(); AXValueGetValue(sel as! AXValue, .cfRange, &r)
        for (from, end) in [(r.location, false), (r.location - 1, true)] where from >= 0 { // at the end of a text there is only a letter before it
            var one = CFRange(location: from, length: end ? 1 : 0), out: CFTypeRef? = nil
            guard let q = AXValueCreate(.cfRange, &one), AXUIElementCopyParameterizedAttributeValue(f, kAXBoundsForRangeParameterizedAttribute as CFString, q, &out) == .success, let o = out, CFGetTypeID(o) == AXValueGetTypeID() else { continue }
            var b = CGRect.zero; AXValueGetValue(o as! AXValue, .cgRect, &b)
            if b.height > 3 && b.height < 200 && (b.minX != 0 || b.minY != 0) { return ["ok": true, "caret": true, "x": Double(end ? b.maxX : b.minX), "y": Double(b.minY), "w": 1.0, "h": Double(b.height)] }
        }
    }
    guard ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(axString(axAttr(f, kAXRoleAttribute))), let p = axAttr(f, kAXPositionAttribute), let s = axAttr(f, kAXSizeAttribute) else { return ["ok": true] }
    var o = CGPoint.zero, z = CGSize.zero; AXValueGetValue(p as! AXValue, .cgPoint, &o); AXValueGetValue(s as! AXValue, .cgSize, &z)
    guard let b = sane(CGRect(origin: o, size: z)) else { return ["ok": true] }
    return ["ok": true, "caret": false, "x": Double(b.origin.x), "y": Double(b.origin.y), "w": Double(b.width), "h": Double(b.height)]
}
/// A list has the keyboard, and a name field is about to open in it (a new folder in the Finder, F2 in a table): what is
/// typed before it stands there is lost. A word meant for the list itself is typed after the same moment.
var openedAt = Date.distantPast // the last shortcut or menu entry: the Finder takes up to two seconds to make a folder and open its name
func fieldOpens(_ pid: pid_t, _ s: String) {
    guard pid > 0, s.count > 1, ["AXOutline", "AXTable", "AXList", "AXBrowser", "AXRow", "AXCell"].contains(focusedRole(pid)) else { return }
    let end = Date().addingTimeInterval(Date().timeIntervalSince(openedAt) < 2.5 ? 2.2 : 0.3)
    while Date() < end {
        sleepMs(25)
        if ["AXTextField", "AXTextArea", "AXComboBox"].contains(focusedRole(pid)) { sleepMs(30); return }
    }
}
var ownEvents = 0, pressedAt: Date? = nil // since when a button of SwoopDive's own is down in some window
func postOwn(_ type: CGEventType, _ p: CGPoint, _ b: CGMouseButton, clicks: Int64, to w: ScreenWindow) {
    let kinds: [CGEventType: NSEvent.EventType] = [.mouseMoved: .mouseMoved, .leftMouseDown: .leftMouseDown, .leftMouseUp: .leftMouseUp, .leftMouseDragged: .leftMouseDragged, .rightMouseDown: .rightMouseDown, .rightMouseUp: .rightMouseUp, .rightMouseDragged: .rightMouseDragged, .otherMouseDown: .otherMouseDown, .otherMouseUp: .otherMouseUp, .otherMouseDragged: .otherMouseDragged]
    if Asker.bars(type, p, to: w.pid) { return }
    if [.leftMouseDown, .rightMouseDown, .otherMouseDown].contains(type) { pressedAt = Date() } else if [.leftMouseUp, .rightMouseUp, .otherMouseUp].contains(type) { pressedAt = nil; Grip.upAt = Date() }
    if playPosted != nil { playPosted!.append(["type": Int(type.rawValue), "to": Int(w.pid), "own": true, "win": w.id, "x": Int(p.x), "y": Int(p.y)]); return }
    let down = [.leftMouseDown, .rightMouseDown, .otherMouseDown].contains(type)
    if down { ownEvents += 1 }
    guard let kind = kinds[type], let e = NSEvent.mouseEvent(with: kind, location: NSPoint(x: p.x - w.box.minX, y: w.box.maxY - p.y), modifierFlags: NSEvent.ModifierFlags(rawValue: UInt(held.rawValue)), timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: w.id, context: nil, eventNumber: ownEvents, clickCount: type == .mouseMoved ? 0 : Int(Swift.max(1, clicks)), pressure: down ? 1 : 0)?.cgEvent else { return }
    e.location = p
    e.setIntegerValueField(.mouseEventSubtype, value: 3)
    e.setIntegerValueField(.mouseEventButtonNumber, value: Int64(b.rawValue))
    e.setIntegerValueField(.eventSourceUserData, value: AKRON_MARK)
    for f in [UInt32(91), 92] { if let field = CGEventField(rawValue: f) { e.setIntegerValueField(field, value: Int64(w.id)) } }
    placeInWindow?(e, CGPoint(x: p.x - w.box.minX, y: p.y - w.box.minY))
    lastPostAt = Date()
    if let post = postToPid { post(w.pid, e) } else { e.postToPid(w.pid) }
}
/// Before a mouse event of SwoopDive's own: which window it goes to. That one's app is the one SwoopDive works in from here on.
func aim(_ p: CGPoint) throws {
    guard let w = windowAt(p) else { throw bad("no_window", "there is no window at that point") }
    let ra = NSRunningApplication(processIdentifier: w.pid)
    if w.layer >= 20 && w.layer < 100 && w.pid != ownApp { throw bad("not_ours", "the menu bar belongs to the app the person has in front: use a shortcut, or the controls in the window") }
    if w.pid != ownApp, ra?.activationPolicy == .regular { ownApp = w.pid }
    aimed = w
    if w.layer < 100 { wake(w.pid, w.id); if let s = dialogService(w) { aimed = s } } // an open menu has the keyboard already
}
/// Beside the person a reflex goes the way of a click of the loop: to the window that lies there, for as long as it is one of the program that it was made for. `was`: where the last one
/// went; within `keep` seconds it is not looked up again. Under `acting`. Says what stands in the way, or nothing.
struct Aim { var seen: Int, pid: pid_t, to: ScreenWindow, at: Date }
func aimOwn(_ p: CGPoint, _ pid: pid_t, _ was: inout Aim?, keep: Double = 0) -> String {
    let asks = Asker.stops(p); if !asks.isEmpty { return asks }
    if let a = was, keep > 0, -a.at.timeIntervalSinceNow < keep, a.to.box.contains(p) { aimed = a.to; return "" }
    guard let w = windowAt(p) else { return "there is no window at that point" }
    if let a = was, a.pid == w.pid || a.seen == w.id { aimed = a.seen == w.id && a.to.id != w.id ? a.to : w; if w.layer < 100 { wake(w.pid, w.id) } } // the person may have changed to another app since the last one
    else if was != nil || (pid > 0 && w.pid != pid && (playWindows != nil || isApp(w.pid))) { return "another window lies over that place" }
    else { do { try aim(p) } catch { return (error as? HelperError)?.message ?? "there is no way to click there" } }
    guard let to = aimed else { return "there is no window at that point" }; was = Aim(seen: w.id, pid: w.pid, to: to, at: Date()); return ""
}
/// The keyboard of the window that is worked in, not that of the person.
func keysOwn() { let w = keyWindow(); targetPid = playWindows != nil ? ownApp : keyPid(w); wake(ownApp, w) }
/// Is another program worked in by now than the one this was made for?
func elsewhere(_ pid: pid_t) -> Bool { if pid <= 0 { return false }; if beside, ownApp > 0 { return ownApp != pid }; guard let f = frontApp() else { return false }; return f.processIdentifier != pid }
/// Some apps come to the front by themselves when they are worked in, and a new window of theirs opens on top of everything.
/// The person's app and window go back there at once, unless they changed it themselves.
func guardFront(_ was: pid_t) {
    if !beside || was <= 0 || was == ownApp || ownApp <= 0 { return }
    let mine = ownApp, began = Date(), first = windowsNow(all: true).filter { $0.layer == 0 }
    let theirs = first.first { $0.pid == was && $0.box.width > 60 && $0.box.height > 60 }
    let above = Set(first.prefix { $0.id != theirs?.id }.map { $0.id }) // what lay over it before is as they left it
    guards += 1; let round = guards
    DispatchQueue.global(qos: .userInitiated).async {
        let el = AXUIElementCreateApplication(was); AXUIElementSetMessagingTimeout(el, 0.5)
        let theyDid = { () -> Bool in Swift.min(CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .leftMouseDown), CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .keyDown)) < -began.timeIntervalSinceNow }
        while -began.timeIntervalSinceNow < 1.2 && guards == round {
            usleep(20000)
            if isRealFront(mine) {
                if theyDid() { return }
                if AXUIElementSetAttributeValue(el, kAXFrontmostAttribute as CFString, kCFBooleanTrue) != .success { NSRunningApplication(processIdentifier: was)?.activate(options: []) }
                usleep(60000)
            }
            guard let t = theirs else { continue }
            let now = windowsNow(all: true).filter { $0.layer == 0 }
            guard let k = now.firstIndex(where: { $0.id == t.id }) else { continue }
            if !now[..<k].contains(where: { $0.pid == mine && !above.contains($0.id) && $0.box.intersects(t.box) }) || theyDid() { continue }
            for w in (axAttr(el, kAXWindowsAttribute) as? [AXUIElement]) ?? [] { var id: UInt32 = 0; if windowOfElement?(w, &id) == 0, Int(id) == t.id { AXUIElementPerformAction(w, kAXRaiseAction as CFString); break } }
        }
    }
}
var guards = 0

/// Where SwoopDive works is to be seen: its app comes to the front, unless the person is busy in another one at that moment. Whoever
/// goes to another window during the job is left there until they have not clicked or typed for a while; the work goes on behind it.
var raised: pid_t = 0, away = false
/// Its app counts as the one in front, and still a window of another app can lie on top of it: a panel that was put there without
/// its app coming forward. Then the window is raised, once for each window that covers it.
var lifted = Set<Int>()
func lift() {
    let now = windowsNow(all: true).filter { $0.layer == 0 }
    guard let k = now.firstIndex(where: { $0.pid == ownApp && $0.box.width > 200 && $0.box.height > 120 && kept?.has($0.id) != false }) else { return }
    let w = now[k]
    let over = now[..<k].filter { let i = $0.box.intersection(w.box); return $0.pid != ownApp && !lifted.contains($0.id) && !i.isNull && i.width * i.height > w.box.width * w.box.height / 4 }
    if over.isEmpty { return }
    for o in over { lifted.insert(o.id) }
    let el = AXUIElementCreateApplication(ownApp); AXUIElementSetMessagingTimeout(el, 0.5)
    for x in (axAttr(el, kAXWindowsAttribute) as? [AXUIElement]) ?? [] { var id: UInt32 = 0; if windowOfElement?(x, &id) == 0, Int(id) == w.id { AXUIElementPerformAction(x, kAXRaiseAction as CFString); break } }
}
func comeForward() {
    if !beside || ownApp <= 0 { return }
    if isRealFront(ownApp) { raised = ownApp; away = false; lift(); return }
    if raised == ownApp { away = true }
    if Asker.inFront() != nil { return } // the question keeps the keyboard until it is answered; the work goes on behind it
    let idle = [CGEventType.keyDown, .leftMouseDown, .rightMouseDown, .scrollWheel].map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }.min() ?? 0
    if idle < (away ? 10 : raised == 0 ? 1 : 3) { return }
    guards += 1 // the one that watches over their window has nothing to bring back now
    let el = AXUIElementCreateApplication(ownApp); AXUIElementSetMessagingTimeout(el, 0.5)
    if AXUIElementSetAttributeValue(el, kAXFrontmostAttribute as CFString, kCFBooleanTrue) != .success { NSRunningApplication(processIdentifier: ownApp)?.activate(options: []) }
    for _ in 0..<25 where !isRealFront(ownApp) { sleepMs(12) }
    raised = ownApp; away = false; awake = nil
    recover()
}

// MARK: - Accessibility

/// Chrome, Edge, Brave and the like show what is on a page only after the switch that VoiceOver uses, and about two seconds after it.
/// It is on only while SwoopDive works in that browser. A small process of its own (`--web`) turns it off again, because this one may
/// be ended at any moment; one that somebody else had turned on stays on.
var chromium: [pid_t: Bool] = [:]
var webAsked: [pid_t: Date] = [:]
let WEB_USED = Notification.Name("com.akronlogic.swoopdive.web")
let WEB_SWITCH = "AXEnhancedUserInterface" as CFString
func isChromium(_ ra: NSRunningApplication) -> Bool {
    if let known = chromium[ra.processIdentifier] { return known }
    var yes = (ra.bundleIdentifier ?? "").hasPrefix("company.thebrowser.")
    if let dir = ra.bundleURL?.appendingPathComponent("Contents/Frameworks"), let all = try? FileManager.default.contentsOfDirectory(atPath: dir.path) {
        yes = yes || all.contains { $0.hasSuffix(" Framework.framework") && $0 != "Electron Framework.framework" && FileManager.default.fileExists(atPath: dir.appendingPathComponent($0 + "/Helpers").path) }
    }
    chromium[ra.processIdentifier] = yes
    return yes
}
func readsPages(_ ra: NSRunningApplication, _ el: AXUIElement) {
    guard isChromium(ra) else { return }
    let pid = ra.processIdentifier
    var v: CFTypeRef? = nil
    if AXUIElementCopyAttributeValue(el, WEB_SWITCH, &v) == .success, (v as? Bool) == true {
        if webAsked[pid].map({ -$0.timeIntervalSinceNow > 5 }) ?? true { webAsked[pid] = Date(); tellWeb(pid) }
        return
    }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: Bundle.main.executablePath ?? CommandLine.arguments[0])
    p.arguments = ["--web", String(pid)]
    p.standardInput = FileHandle.nullDevice; p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
    do { try p.run() } catch { return } // nobody could turn it off again
    AXUIElementSetAttributeValue(el, WEB_SWITCH, kCFBooleanTrue)
    webSince[pid] = Date(); webAsked[pid] = Date()
}
var webSince: [pid_t: Date] = [:]
/// How long until this browser shows its pages, in ms; 0 when it does, or is no such browser.
func webSoon(_ ra: NSRunningApplication) -> Int { webSince[ra.processIdentifier].map { Swift.max(0, Int(2300 + $0.timeIntervalSinceNow * 1000)) } ?? 0 }
func tellWeb(_ pid: pid_t) { DistributedNotificationCenter.default().postNotificationName(WEB_USED, object: String(pid), userInfo: nil, deliverImmediately: true) }
/// `--web <pid>`: turns the switch off when SwoopDive has not read this browser for a while.
func runWebGuard(_ pid: pid_t) -> Never {
    let el = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(el, 1.5)
    var last = Date()
    DistributedNotificationCenter.default().addObserver(forName: WEB_USED, object: String(pid), queue: .main) { _ in last = Date() }
    Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { _ in
        if kill(pid, 0) != 0 { exit(0) }
        if -last.timeIntervalSinceNow > 90 { AXUIElementSetAttributeValue(el, WEB_SWITCH, kCFBooleanFalse); exit(0) }
    }
    while true { RunLoop.main.run(mode: .default, before: .distantFuture) }
}

func axApp(_ ra: NSRunningApplication) -> AXUIElement {
    let el = AXUIElementCreateApplication(ra.processIdentifier)
    AXUIElementSetMessagingTimeout(el, 1.5) // a hung app must not hang the helper
    readsPages(ra, el)
    // Electron/Chromium only builds the web accessibility tree when asked. The answer holds for a while: each question costs a program that draws everything itself a turn of its loop.
    let pid = ra.processIdentifier
    if pagesAsked[pid].map({ -$0.timeIntervalSinceNow > 5 }) ?? true {
        let e = AXUIElementSetAttributeValue(el, "AXManualAccessibility" as CFString, kCFBooleanTrue)
        if e == .success || (e != .cannotComplete && ra.launchDate.map { -$0.timeIntervalSinceNow > 10 } ?? true) { pagesAsked[pid] = Date() } // still starting, or busy: asked again the next time
    }
    return el
}
var pagesAsked: [pid_t: Date] = [:]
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
        frame = sane(CGRect(origin: p, size: s))
    }
    return AXNode(el: el, role: axString(vals[0]), subrole: axString(vals[1]), title: axString(vals[2]), desc: axString(vals[3]),
                  value: written(axString(vals[4]), axString(vals[0]), axString(vals[1]), 600), ident: axString(vals[5]), help: axString(vals[6]),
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
    if !AXIsProcessTrusted() { throw bad("not_trusted", "this program may not use the mouse and keyboard yet: allow it under Accessibility (System Settings › Privacy & Security › Accessibility).") }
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
        if !isBrittle(ra.processIdentifier), let f = axAttr(app, kAXFocusedUIElementAttribute) {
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

// MARK: - SwoopDive: whole-tree snapshots with element handles (phase 1)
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

/// Whether what can be done with an element says anything that is not known already: a button is a control by its kind, a text with words is told anyway, and a
/// group without a name or a window never is. That question is a second way to the program for every element, and most elements are of these kinds.
let CONTROL_ROLES: Set<String> = ["AXButton", "AXPopUpButton", "AXMenuButton", "AXCheckBox", "AXRadioButton", "AXTextField", "AXTextArea", "AXSecureTextField", "AXComboBox", "AXLink", "AXSlider", "AXIncrementor", "AXDisclosureTriangle", "AXMenuItem", "AXMenuBarItem", "AXTab", "AXSwitch", "AXToggle", "AXColorWell", "AXCell", "AXRow", "AXOutlineRow", "AXSearchField", "AXDateField", "AXTimeField", "AXStepper", "AXRadioGroup", "AXTabGroup", "AXSegmentedControl"]
func actionsMatter(_ n: AXNode) -> Bool {
    if CONTROL_ROLES.contains(n.role) || n.role == "AXWindow" { return false }
    if ["AXGroup", "AXScrollArea", "AXSplitGroup", "AXToolbar"].contains(n.role) { return !(n.title.isEmpty && n.desc.isEmpty && n.placeholder.isEmpty && n.ident.isEmpty && n.value.isEmpty) }
    if ["AXStaticText", "AXHeading"].contains(n.role) { return [n.value, n.title, n.desc].first { !$0.isEmpty }?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true }
    return true
}

/// One node of a snapshot as the app receives it; empty fields are left out to keep the lines short.
/// Some apps report a place or a size without end (infinite, or no number at all). Such an element has no place; rounding it would end the helper.
func sane(_ r: CGRect) -> CGRect? {
    for v in [r.origin.x, r.origin.y, r.size.width, r.size.height] where !v.isFinite || abs(v) > 10_000_000 { return nil }
    return r
}

/// A text that is being written is told whole; of a very long one its beginning and its end, for what is added to it comes at the end.
func written(_ s: String, _ role: String, _ subrole: String, _ most: Int) -> String {
    guard ["AXTextArea", "AXTextField", "AXComboBox"].contains(role), subrole != "AXSecureTextField" else { return String(s.prefix(most)) }
    return s.utf16.count <= 920 ? s : String(s.prefix(300)) + " […] " + String(s.suffix(600))
}

func snapNodeDict(_ n: AXNode, index: Int, parent: Int, depth: Int, focused: Bool, actions: [String]) -> [String: Any] {
    var d: [String: Any] = ["i": index, "p": parent, "d": depth, "role": n.role]
    if let fr = n.frame {
        d["x"] = Int(fr.minX.rounded()); d["y"] = Int(fr.minY.rounded())
        d["w"] = Int(fr.width.rounded()); d["h"] = Int(fr.height.rounded())
    }
    if !n.subrole.isEmpty { d["subrole"] = n.subrole }
    if !n.title.isEmpty { d["title"] = String(n.title.prefix(n.role == "AXHeading" ? 600 : 120)) }
    if !n.desc.isEmpty { d["desc"] = String(n.desc.prefix(120)) }
    if !n.value.isEmpty { d["value"] = written(n.value, n.role, n.subrole, n.role == "AXStaticText" ? 600 : 120) } // what a page says is told whole: often it is the very instruction
    // How far a slider goes: without it nobody knows where on it a value lies.
    if n.role == "AXSlider" || n.role == "AXIncrementor" {
        for (k, a) in [("min", kAXMinValueAttribute), ("max", kAXMaxValueAttribute)] { if let v = axAttr(n.el, a) as? NSNumber, v.doubleValue.isFinite { d[k] = v.doubleValue } }
    }
    if !n.ident.isEmpty { d["ident"] = n.ident }
    if !n.placeholder.isEmpty { d["placeholder"] = n.placeholder }
    if !n.enabled { d["enabled"] = false }
    if focused { d["focused"] = true }
    if !actions.isEmpty { d["actions"] = actions.map { $0.hasPrefix("AX") ? String($0.dropFirst(2)) : $0 } }
    return d
}

/// Programs that crash when somebody reads their lists: Qt lets go of a list that is still being told about (`QAccessibleTable`, seen in Krita 6.0.5). Of them
/// only the windows are asked for, never what lies inside; the rest is read in the picture, as with a program that draws itself.
let brittle: Set<String> = ["org.kde.krita"]
func isBrittle(_ pid: pid_t) -> Bool { pid > 0 && brittle.contains((NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? "").lowercased()) }

/// The menus an app has open at this moment. A list opened in a web page stands in no window's tree: it is found where it lies.
func openMenus(_ pid: pid_t, _ app: AXUIElement) -> [AXUIElement] {
    var out: [AXUIElement] = []
    for w in openMenuWindows() where w.pid == pid {
        var hit: AXUIElement? = nil
        guard AXUIElementCopyElementAtPosition(app, Float(w.box.midX), Float(w.box.midY), &hit) == .success, var el = hit else { continue }
        for _ in 0..<4 {
            if axString(axAttr(el, kAXRoleAttribute)) == "AXMenu" { if !out.contains(where: { CFEqual($0, el) }) { out.append(el) }; break }
            guard let up = axAttr(el, kAXParentAttribute), CFGetTypeID(up) == AXUIElementGetTypeID() else { break }
            el = up as! AXUIElement
        }
    }
    return out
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
    let asked = Date(); let app = axApp(ra)
    var focusedEl: AXUIElement? = nil, v: AnyObject? = nil; let shell = isBrittle(ra.processIdentifier)
    // An app without accessibility says "cannot complete" at once; one that hangs says it when the time is up.
    // Asked by itself: together with other questions Safari does not say what has the keyboard.
    if !shell, AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &v) == .cannotComplete, Date().timeIntervalSince(asked) > 1.2 { throw bad("app_hangs", "\(ra.localizedName ?? "The app") does not answer right now") }
    if let f = v { focusedEl = (f as! AXUIElement) }
    var focusedNode: AXNode? = nil, titles: [(AXUIElement, String)] = [] // what the walk has read of them is not asked for again
    var roots: [AXUIElement] = []
    if focusedWindowOnly, let w = axAttr(app, kAXFocusedWindowAttribute) { roots.append(w as! AXUIElement) }
    else if let wins = axAttr(app, kAXWindowsAttribute) as? [AXUIElement] { roots.append(contentsOf: wins) }
    if includeMenus, let mb = axAttr(app, kAXMenuBarAttribute) { roots.append(mb as! AXUIElement) }
    if let k = kept { roots = keptRoots(roots, axAttr(app, kAXMenuBarAttribute), k); if let f = focusedEl, !k.has(f) { focusedEl = nil } }
    let open = shell ? [] : openMenus(ra.processIdentifier, app)
    roots.insert(contentsOf: open, at: 0)
    if roots.isEmpty, kept == nil { roots.append(contentsOf: (axAttr(app, kAXChildrenAttribute) as? [AXUIElement]) ?? []) }
    var els: [AXUIElement] = []
    var parents: [Int] = []
    var depths: [Int] = []
    // A web page is read from what is in view; what is scrolled away comes after it, marked `off`, and only while there is time.
    var views: [CGRect?] = [], inPage: [Bool] = []
    var later: [(AXUIElement, Int, Int, CGRect?)] = []
    for r in roots { els.append(r); parents.append(-1); depths.append(0); views.append(nil); inPage.append(false) }
    var nodes: [[String: Any]] = []
    var head = 0
    var timedOut = false
    var truncated = false
    // Round 21: every password field the walk meets is reported on its own, so the app masks it even when
    // its element list is capped, and the focused control is described even when it lies outside the walk.
    var secureFrames: [[String: Int]] = []
    var focusSeen = false
    while true {
        if head >= els.count {
            if later.isEmpty || Date().timeIntervalSince(started) > 0.2 { break }
            for l in later { els.append(l.0); parents.append(l.1); depths.append(l.2); views.append(l.3); inPage.append(true) }
            later = []
        }
        if Date() > deadline { timedOut = true; break }
        if head >= maxNodes { truncated = true; break }
        let el = els[head]
        let n = readNode(el)
        let parent = parents[head], depth = depths[head]
        if !includeMenus && head >= open.count && (n.role == "AXMenuBar" || n.role == "AXMenu") { head += 1; continue }
        let visible = n.frame.map { $0.width > 0 && $0.height > 0 } ?? false
        let acts = visible && actionsMatter(n) ? actionNames(el) : []
        let focused = focusedEl.map { CFEqual($0, el) } ?? false
        if focused { focusSeen = true; focusedNode = n }
        if depth == 0 { titles.append((el, n.title)) }
        if (n.role == "AXSecureTextField" || n.subrole == "AXSecureTextField"), let fr = n.frame, fr.width > 0, fr.height > 0 {
            secureFrames.append(["x": Int(fr.minX.rounded()), "y": Int(fr.minY.rounded()), "w": Int(fr.width.rounded()), "h": Int(fr.height.rounded())])
        }
        var view = views[head]
        if n.role == "AXWindow" { view = n.frame } else if n.role == "AXWebArea", let f = n.frame, let v = view { view = v.intersection(f) }
        let page = inPage[head] || n.role == "AXWebArea"
        var off = false
        if inPage[head], let f = n.frame, let v = view, f.width > 1, f.height > 1 { off = !f.intersects(v) }
        var d = snapNodeDict(n, index: head, parent: parent, depth: depth, focused: focused, actions: acts)
        if off { d["off"] = true }
        // Where a page comes from, by the browser's own word: a saved password is typed only there. Never the rest of its address.
        if n.role == "AXWebArea", let u = axAttr(el, "AXURL") as? URL, let host = u.host { d["url"] = "\(u.scheme ?? "")://\(host.contains(":") ? "[\(host)]" : host)\(u.port.map { ":\($0)" } ?? "")" }
        nodes.append(d)
        for c in n.children.prefix(shell ? 0 : 2000) {
            if off { later.append((c, head, depth + 1, view)); continue }
            els.append(c); parents.append(head); depths.append(depth + 1); views.append(view); inPage.append(page)
        }
        head += 1
    }
    let snap = storeSnapshot(els)
    var out: [String: Any] = [
        "ok": true, "snap": snap, "nodes": nodes, "inspected": head, "timedOut": timedOut, "truncated": truncated,
        "elapsedMs": Int(Date().timeIntervalSince(started) * 1000), "app": appInfo(ra),
        "secureFrames": secureFrames, "focusKnown": focusedEl != nil,
    ]
    if let fe = focusedEl {
        let fn = focusedNode ?? readNode(fe)
        var f: [String: Any] = ["role": fn.role, "subrole": fn.subrole, "inTree": focusSeen,
                                "secure": fn.role == "AXSecureTextField" || fn.subrole == "AXSecureTextField"]
        if !fn.title.isEmpty { f["title"] = String(fn.title.prefix(120)) }
        if !fn.desc.isEmpty { f["desc"] = String(fn.desc.prefix(120)) }
        if !fn.placeholder.isEmpty { f["placeholder"] = String(fn.placeholder.prefix(120)) }
        if let fr = fn.frame { f["x"] = Int(fr.minX.rounded()); f["y"] = Int(fr.minY.rounded()); f["w"] = Int(fr.width.rounded()); f["h"] = Int(fr.height.rounded()) }
        out["focus"] = f
    }
    if let f = axAttr(app, kAXFocusedWindowAttribute), kept?.has(f as! AXUIElement) != false { let w = f as! AXUIElement; out["focusedWindow"] = titles.first { CFEqual($0.0, w) }?.1 ?? axString(axAttr(w, kAXTitleAttribute)) }
    let soon = webSoon(ra); if soon > 0 { out["webSoon"] = soon }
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
    var whose: pid_t = 0; if AXUIElementGetPid(el, &whose) == .success, !["refresh", "text"].contains(action), Asker.asks(whose) { throw bad("system_asks", Asker.why) }
    var out: [String: Any] = ["ok": true, "snap": snap, "index": idx,
                              "node": snapNodeDict(n, index: idx, parent: -1, depth: 0, focused: false, actions: acts)]
    switch action {
    case "refresh":
        return out
    case "show":
        // Scrolled out of view: its app brings it there. Nothing is pressed.
        var at: AXUIElement? = el, did = false
        for _ in 0..<4 { // the words of a row, or the row they stand in
            guard let e = at, axString(axAttr(e, kAXRoleAttribute)) != "AXWindow" else { break }
            var names: CFArray? = nil; AXUIElementCopyActionNames(e, &names)
            if ((names as? [String]) ?? []).contains("AXScrollToVisible"), AXUIElementPerformAction(e, "AXScrollToVisible" as CFString) == .success { did = true; break }
            at = axAttr(e, kAXParentAttribute).map { $0 as! AXUIElement }
        }
        if !did { throw bad("no_action", "the element cannot be scrolled to") }
        sleepMs(60)
        out["node"] = snapNodeDict(readNode(el), index: idx, parent: -1, depth: 0, focused: false, actions: acts); return out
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

// MARK: - SwoopDive: user-priority interrupt
//
// `activity` answers "has the user touched the mouse or keyboard since the helper last posted an
// event?" without an event tap: the HID source's idle times (seconds since the last event of a
// kind) are compared with the moment of our own last post, and the pointer's real position is
// compared with where we last put it. Any real user input pauses SwoopDive at once.
func idleMs(_ t: CGEventType) -> Int {
    Int(CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: t) * 1000)
}
var hushedAt: Date? = nil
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
    var shownAt = Date(timeIntervalSince1970: 0) // when the kept picture stood on the screen, which is a little before it was kept
    var pointsW = 0.0, pointsH = 0.0
    var originX = 0.0, originY = 0.0   // 1.5.0: a cropped capture's top-left in screen points
    var fps = 0.0
    var error = ""
    var ended = ""               // why macOS ended the stream by itself (`endReason`), "" while it runs
    var veil = Veil.Look()       // where windows that stay hidden are in the kept picture
    var given: [(id: Int, bgra: [UInt8], w: Int, h: Int, at: Date)] = [] // the last two pictures handed out, in color (`react_start`)
    var looks: [(id: Int, luma: [UInt8], w: Int, h: Int)] = [] // what the last pictures handed out looked like, small and grey (`patch`)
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
        let p = base.assumingMemoryBound(to: UInt8.self), shown = ((CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first?[.displayTime] as? UInt64) ?? mach_absolute_time()
        if lookouts.on { lookouts.see(p, w, h, stride, shown: shown) }
        if follow.on { follow.see(p, w, h, stride, shown: shown) }
        if reflex.on { reflex.see(p, w, h, stride, shown: shown) }
        keep(p, w, h, stride, shown: shown)
    }
    /// The new picture, and where hidden windows are in it.
    func keep(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, shown: UInt64 = mach_absolute_time()) {
        let g = lumaGrid(p, w, h, stride), hidden = veil.look()
        watch.lock.lock(); defer { watch.lock.unlock() }
        if !over.isEmpty { return } // a late one, of before the end
        watch.veil = hidden
        if past.on { past.see(p, w, h, stride, g, (hidden.now + hidden.near).map { $0.box }, at: Past.when(shown)) }; if past.on || player.looks || movers.wanted { movers.see(p, w, h, stride, at: Past.when(shown)) }
        if diary.on { diary.see(p, w, h, stride, before: watch.width == w && watch.height == h ? watch.bgra : []) }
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
            watch.keptFrame = watch.frames; watch.keptAt = watch.lastFrameAt; watch.shownAt = Past.when(shown)
        }
    }
    var over = "" // why this stream has ended; under the lock of `watch`
    func stream(_ stream: SCStream, didStopWithError error: Error) {
        let why = endReason((error as NSError).code, allowed: CGPreflightScreenCaptureAccess(), dark: darkNow())
        watch.lock.lock(); over = why; let mine = watchOutput === self; if mine { watch.error = "\(error)"; streamOver(why) }; watch.lock.unlock()
        if mine { reflex.end("the picture of the screen ended"); follow.end("the picture of the screen ended", all: true); lookouts.clear() }
    }
}

// MARK: - When there is nothing to see
//
// macOS ends the stream by itself when the screen is locked or its display sleeps, when the person stops the sharing in the menu bar, and
// when the permission is taken away. The last picture is one of before then: it is thrown away, `watch_status` says `watching: false` and
// why, and the engine starts a new stream when there is something to see again (not after the person's own stop, nor without the permission).
/// "locked"; "asleep", which also stands for a screen that another user of this Mac has now; "" when it can be seen.
func darkNow() -> String {
    let s = CGSessionCopyCurrentDictionary() as? [String: Any]
    if (s?["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue == true { return "locked" }
    return CGDisplayIsAsleep(CGMainDisplayID()) != 0 || (s?["kCGSSessionOnConsoleKey"] as? NSNumber)?.boolValue == false ? "asleep" : ""
}
var darkAt = Date.distantPast, darkWas = ""
/// The same for the commands, asked at most five times a second. Only "locked" is certain by itself: a Mac without a display, or one used from afar, can say the other all day.
func darkLately() -> String { if Date().timeIntervalSince(darkAt) >= 0.2 { darkWas = darkNow(); darkAt = Date() }; return darkWas }
/// -3817 is the person's own stop, -3801 the missing permission (SCStreamError). On a dark screen it is always the screen, whatever macOS calls it.
func endReason(_ code: Int, allowed: Bool, dark: String) -> String {
    if !dark.isEmpty { return dark }; if code == -3817 { return "user" }; return code == -3801 || !allowed ? "permission" : "system"
}
/// Called with the lock of the pictures held: from here on there is no picture any more, until a new stream brings one.
func streamOver(_ why: String) {
    watch.ended = why; watchRuns += 1; watch.frames = 0; watch.changeFrame = 0; watch.keptFrame = 0; watch.width = 0; watch.height = 0; watch.changedCells = 0
    watch.bgra = []; watch.grid = []; watch.looks = []; watch.given = []; watch.veil = Veil.Look(); diary.clear(); past.scenes = []
    if #available(macOS 12.3, *) { (watchOutput as? WatchOutput)?.over = why }
}

// MARK: - Windows that stay hidden
//
// `hide` of `watch_start` names programs by the beginning of their bundle id: password managers. Where a window of theirs can be seen in the
// picture is added to the `mask` of whatever is told of that picture: the picture itself, its words, its shapes, and what came and went.
// It is found out when a picture comes, because by the time somebody asks for it the window can have moved or gone. The numbers of the
// windows are asked for each time (about 0.05 ms); the whole list (about 0.4 ms) only while there is a new window or one that stays hidden.
final class Veil {
    struct Piece { let box: CGRect; let name: String }
    /// `now`: as the windows stood when the picture came. `near`: also as they stood in the 0.4 s before, for one that shows a window on its way or closing.
    struct Look { var now: [Piece] = [], near: [Piece] = [] }
    enum Kind { case plain, hidden(String), outside } // outside: not in the picture at all
    let lock = NSLock()
    private var starts: [String] = [], host = "", only: pid_t = 0, kinds: [Int: Kind] = [:], last: [Piece] = [], boxes: [Int: CGRect] = [:], trail: [(piece: Piece, until: Date)] = []
    private var out: Set<Int> = [], maybeOut: Set<Int> = [] // the windows left out of the stream: for certain, and perhaps while that changes
    typealias Numbers = @convention(c) (UInt32, UInt32) -> Unmanaged<CFArray>?
    private let numbers = symbol("CGWindowListCreate", Numbers.self)

    func begin(_ req: [String: Any], out left: Set<Int>) {
        lock.lock(); defer { lock.unlock() }
        starts = ((req["hide"] as? [String]) ?? []).map { $0.lowercased() }.filter { !$0.isEmpty }; host = text(req["excludeBundle"]); only = pid_t(Int(num(req["pid"], 0)))
        kinds = [:]; last = []; boxes = [:]; trail = []; out = left; maybeOut = left
    }
    func leaving(_ next: Set<Int>) { lock.lock(); out.formIntersection(next); maybeOut.formUnion(next); lock.unlock() }
    func left(_ now: Set<Int>) { lock.lock(); out = now; maybeOut = now; lock.unlock() }
    /// "com.agilebits.onepassword" is meant with everything that goes on with a dot, a line or a number, not "com.agilebits.onepasswordless".
    static func belongs(_ id: String, _ starts: [String]) -> Bool {
        let id = id.lowercased(); return starts.contains { s in id == s || (id.hasPrefix(s) && !(id[id.index(id.startIndex, offsetBy: s.count)].isLetter)) }
    }
    private func kindOf(_ pid: pid_t) -> Kind? {
        if pid == signPid { return .outside }
        guard let ra = NSRunningApplication(processIdentifier: pid), let id = ra.bundleIdentifier else {
            var path = [CChar](repeating: 0, count: 4096); guard proc_pidpath(pid, &path, 4096) > 0 else { return kill(pid, 0) != 0 && errno == EPERM ? .plain : nil } // a process of macOS itself, as the one that draws the menu bar
            let p = String(cString: path); guard let end = p.range(of: ".app/") else { return .plain } // a process inside a program's folder is that program's: it draws a window for it, or is only just starting
            guard let b = Bundle(path: String(p[..<end.lowerBound]) + ".app"), let id = b.bundleIdentifier else { return nil }
            if Veil.belongs(id, starts) { return .hidden((b.object(forInfoDictionaryKey: "CFBundleName") as? String) ?? "a password manager") }
            return !host.isEmpty && id == host ? .outside : .plain
        }
        if Veil.belongs(id, starts) { return .hidden(ra.localizedName ?? "a password manager") }
        return !host.isEmpty && id == host ? .outside : .plain
    }
    /// What of `box` can be seen with the windows `over` it. Their round corners let through what lies behind.
    static func uncovered(_ box: CGRect, _ over: [CGRect]) -> [CGRect] {
        var left = [box]
        for o in over where o.intersects(box) {
            for (dx, dy) in [(0.0, 26.0), (26.0, 0.0), (8.0, 8.0)] {
                let cut = o.insetBy(dx: dx, dy: dy); if cut.isNull || cut.isEmpty { continue }
                left = left.flatMap { b -> [CGRect] in
                    let i = b.intersection(cut); if i.isNull || i.isEmpty { return [b] }
                    return [CGRect(x: b.minX, y: b.minY, width: b.width, height: i.minY - b.minY), CGRect(x: b.minX, y: i.maxY, width: b.width, height: b.maxY - i.maxY),
                            CGRect(x: b.minX, y: i.minY, width: i.minX - b.minX, height: i.height), CGRect(x: i.maxX, y: i.minY, width: b.maxX - i.maxX, height: i.height)].filter { $0.width >= 0.5 && $0.height >= 0.5 }
                }
            }
            if left.count > 300 { return [box] }
        }
        return left
    }
    /// The pieces in `all`, the front window first. A window lies over another only when it is certainly in the picture and not clear.
    static func pieces(_ all: [ScreenWindow], kind: (ScreenWindow) -> Kind, solid: (ScreenWindow) -> Bool, only: pid_t = 0, was: [Int: CGRect] = [:]) -> (now: [Piece], moved: [Piece], boxes: [Int: CGRect]) {
        var now: [Piece] = [], moved: [Piece] = [], boxes: [Int: CGRect] = [:]
        for (i, w) in all.enumerated() {
            guard case .hidden(let name) = kind(w), only <= 0 || only == w.pid, !(w.layer == 25 && w.box.height < 50) else { continue } // its sign in the menu bar says nothing
            let over = only > 0 ? [] : all[..<i].filter { o in if case .plain = kind(o) { return (o.layer == 0 || o.layer == 101) && o.alpha > 0.99 && solid(o) }; return false }.map { $0.box }
            boxes[w.id] = w.box; now += uncovered(w.box, over).map { Piece(box: $0, name: name) }
            if let b = was[w.id], b != w.box { moved.append(Piece(box: b.union(w.box).insetBy(dx: -40, dy: -40), name: name)) }
        }
        return (now, moved, boxes)
    }
    func look() -> Look {
        lock.lock(); defer { lock.unlock() }; if starts.isEmpty { return Look() }
        if let f = numbers, let list = f(CGWindowListOption.optionOnScreenOnly.rawValue, 0)?.takeRetainedValue() {
            var plain = true
            for i in 0..<CFArrayGetCount(list) { switch kinds[Int(bitPattern: CFArrayGetValueAtIndex(list, i)) & 0xffff_ffff] { case .plain?, .outside?: continue; default: plain = false }; if !plain { break } }
            if plain { boxes = [:]; return Look(now: [], near: near([], [])) }
        }
        let all = windowsNow(clear: true); if kinds.count > 4000 { kinds = [:] }
        for w in all where kinds[w.id] == nil { if let k = kindOf(w.pid) { kinds[w.id] = k } }
        let p = Veil.pieces(all.filter { !out.contains($0.id) }, kind: { self.kinds[$0.id] ?? .outside }, solid: { !self.maybeOut.contains($0.id) && isApp($0.pid) }, only: only, was: boxes)
        boxes = p.boxes; return Look(now: p.now, near: near(p.now, p.moved))
    }
    private func near(_ now: [Piece], _ moved: [Piece]) -> [Piece] {
        let t = Date(), gone = last.filter { l in !now.contains { $0.box == l.box } }
        trail = trail.filter { $0.until > t } + (gone + moved).map { (piece: $0, until: t + 0.4) }; last = now
        return now + trail.map { $0.piece }
    }
    /// The pieces that count for the kept picture, asked for `age` seconds after it came: when no newer one has followed for a while, nothing was on its way.
    static func counting(_ l: Look, age: Double, fps: Double) -> [Piece] { age > 0.2 + 2 / Swift.max(1, fps) ? l.now : l.near }
    /// The programs of which more is hidden than what shows at a round corner.
    static func names(_ list: [Piece]) -> [String] { var out: [String] = []; for p in list where Swift.min(p.box.width, p.box.height) >= 30 && !out.contains(p.name) { out.append(p.name) }; return out }
}
let veil = Veil()
/// Called with the lock of the pictures held.
func veiled() -> [Veil.Piece] { Veil.counting(watch.veil, age: Date().timeIntervalSince(watch.keptAt), fps: watch.fps) }
/// What is black in the picture and left out of its words: what the request wants (`mask`), and the windows that stay hidden. Called with the lock of the pictures held.
func masked(_ req: [String: Any]) -> [CGRect] { wanted(req) + veiled().map { $0.box } }
func wanted(_ req: [String: Any]) -> [CGRect] { ((req["mask"] as? [[String: Any]]) ?? []).map { CGRect(x: num($0["x"]), y: num($0["y"]), width: num($0["w"]), height: num($0["h"])) } }

// MARK: - The diary
//
// Between two looks of the AI the screen goes on: a light goes on and off, a number shows for a second, a message comes and is gone.
// The eyes see every picture of the stream. Each small cell of the screen remembers when it changed last, so when something changes it is
// known how long that which stood there had stood, and a small picture of it is kept. `diary` tells what came and went since the last
// screen that was told, oldest first. All of it is in memory only, and for a moment only.
final class Diary {
    struct Event { let x0: Int, y0: Int, x1: Int, y1: Int; let began: Date, ended: Date; let color: (Int, Int, Int); var crop: [UInt8]; let w: Int, h: Int, told: Bool }
    var on = false, cells: [UInt8] = [], last: [Date] = [], gw = 0, gh = 0, cell = 0, events: [Event] = [], since = Date(), home = CGRect.zero // home: the window it is about
    static let short = 0.12 // what stands for less than that is a movement, nothing that came and went

    func clear(_ t: Date = Date()) { events = []; since = t; last = [Date](repeating: t, count: last.count) }
    /// What most of a box looks like.
    static func ground(_ p: UnsafePointer<UInt8>, _ stride: Int, _ x0: Int, _ y0: Int, _ x1: Int, _ y1: Int) -> (Int, Int, Int) {
        var many: [Int: (n: Int, r: Int, g: Int, b: Int)] = [:]; let sx = Swift.max(1, (x1 - x0) / 24), sy = Swift.max(1, (y1 - y0) / 16)
        var y = y0; while y <= y1 { var x = x0; while x <= x1 { let i = y * stride + x * 4, r = Int(p[i + 2]), g = Int(p[i + 1]), b = Int(p[i]); let k = (r >> 5) << 6 | (g >> 5) << 3 | b >> 5; let m = many[k] ?? (0, 0, 0, 0); many[k] = (m.n + 1, m.r + r, m.g + g, m.b + b); x += sx }; y += sy }
        guard let t = many.max(by: { $0.value.n < $1.value.n })?.value else { return (0, 0, 0) }; return (t.r / t.n, t.g / t.n, t.b / t.n)
    }
    /// One picture of the stream; `before` is the one it replaces. Called with the lock of the pictures held.
    func see(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, before: [UInt8]) {
        let c = Swift.max(8, w / 120), nw = w / c, nh = h / c; if nw < 4 || nh < 4 { return }
        var now = [UInt8](repeating: 0, count: nw * nh * 3); let q = Swift.max(1, c / 4), t = Date()
        now.withUnsafeMutableBufferPointer { m in
            for gy in 0..<nh { for gx in 0..<nw {
                var r = 0, g = 0, b = 0, n = 0, y = gy * c + q / 2
                while y < (gy + 1) * c { var i = y * stride + (gx * c + q / 2) * 4; let e = y * stride + (gx + 1) * c * 4; while i < e { b += Int(p[i]); g += Int(p[i + 1]); r += Int(p[i + 2]); n += 1; i += q * 4 }; y += q }
                let k = (gy * nw + gx) * 3; m[k] = UInt8(r / n); m[k + 1] = UInt8(g / n); m[k + 2] = UInt8(b / n)
            } }
        }
        let same = gw == nw && gh == nh && cells.count == now.count && before.count == w * h * 4; let old = cells; cells = now; gw = nw; gh = nh; cell = c
        guard same else { last = [Date](repeating: t, count: nw * nh); clear(t); return }
        var mark = [Bool](repeating: false, count: nw * nh), some = 0
        for k in 0..<(nw * nh) { var d = 0; for j in (k * 3)..<(k * 3 + 3) { let a = Int(old[j]), b = Int(now[j]); d += a > b ? a - b : b - a }; if d > 24 { mark[k] = true; some += 1 } }
        if some == 0 { return }
        var there = 0, room = 0; if home.width > 0 { let gx0 = Swift.max(0, Int(home.minX) / c), gx1 = Swift.min(nw, Int(home.maxX) / c), gy0 = Swift.max(0, Int(home.minY) / c), gy1 = Swift.min(nh, Int(home.maxY) / c); if gx1 > gx0, gy1 > gy0 { for gy in gy0..<gy1 { for gx in gx0..<gx1 { room += 1; if mark[gy * nw + gx] { there += 1 } } } } }
        if some * 3 > nw * nh || (room > 0 && there * 5 > room * 2) { clear(t); return } // another page: what was before belongs to that one
        var todo: [Int] = [], found = 0
        for k in 0..<(nw * nh) where mark[k] {
            var x0 = nw, x1 = 0, y0 = nh, y1 = 0, mine: [Int] = []; mark[k] = false; todo.append(k)
            while let i = todo.popLast() {
                mine.append(i); let x = i % nw, y = i / nw; x0 = Swift.min(x0, x); x1 = Swift.max(x1, x); y0 = Swift.min(y0, y); y1 = Swift.max(y1, y)
                for dy in -1...1 { for dx in -2...2 { let a = x + dx, b = y + dy; if a >= 0, b >= 0, a < nw, b < nh, mark[b * nw + a] { mark[b * nw + a] = false; todo.append(b * nw + a) } } }
            }
            let stood = mine.map { last[$0] }.sorted()[mine.count / 2]; for i in mine { last[i] = t }; found += 1
            if found <= 60, t.timeIntervalSince(stood) >= Diary.short { before.withUnsafeBufferPointer { b in note(p, stride, b.baseAddress!, w, h, Swift.max(0, x0 * c - 2), Swift.max(0, y0 * c - 2), Swift.min(w - 1, (x1 + 1) * c + 1), Swift.min(h - 1, (y1 + 1) * c + 1), stood, t) } }
        }
    }
    private func note(_ p: UnsafePointer<UInt8>, _ stride: Int, _ old: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ a0: Int, _ b0: Int, _ a1: Int, _ b1: Int, _ began: Date, _ t: Date) {
        let told = began < since; if told, t.timeIntervalSince(began) > 5 { return } // it stood on the screen that was told: only of use where one light follows the other
        if !watch.veil.near.isEmpty { // what stood in a window that stays hidden is not kept, not even for a moment
            let kx = watch.pointsW / Double(w), ky = watch.pointsH / Double(h), r = CGRect(x: watch.originX + Double(a0) * kx, y: watch.originY + Double(b0) * ky, width: Double(a1 - a0) * kx, height: Double(b1 - b0) * ky).insetBy(dx: -10, dy: -10)
            if watch.veil.near.contains(where: { $0.box.intersects(r) }) { return }
        }
        // Exactly where it changed. The caret that blinks in a field is thinner than any sign.
        var x0 = a1, x1 = a0, y0 = b1, y1 = b0; let s = (a1 - a0) * (b1 - b0) > 60000 ? 3 : 1
        var y = b0; while y <= b1 { var x = a0; while x <= a1 { let i = y * stride + x * 4, j = (y * w + x) * 4; if abs(Int(p[i]) - Int(old[j])) + abs(Int(p[i + 1]) - Int(old[j + 1])) + abs(Int(p[i + 2]) - Int(old[j + 2])) > 60 { x0 = Swift.min(x0, x); x1 = Swift.max(x1, x); y0 = Swift.min(y0, y); y1 = Swift.max(y1, y) }; x += s }; y += s }
        if x1 - x0 < 5 || y1 - y0 < 5 { return }
        var crop: [UInt8] = [], cw = 0, ch = 0
        if x1 - x0 <= 520, y1 - y0 <= 240 { // small enough for a word: what it said can be read when it is asked for
            let l = Swift.max(0, x0 - 8), m = Swift.max(0, y0 - 8); cw = Swift.min(w - 1, x1 + 8) - l + 1; ch = Swift.min(h - 1, y1 + 8) - m + 1; crop = [UInt8](repeating: 0, count: cw * ch * 4)
            crop.withUnsafeMutableBytes { d in for r in 0..<ch { memcpy(d.baseAddress! + r * cw * 4, old + ((m + r) * w + l) * 4, cw * 4) } }
        }
        events.append(Event(x0: x0, y0: y0, x1: x1, y1: y1, began: began, ended: t, color: Diary.ground(old, w * 4, x0, y0, x1, y1), crop: crop, w: cw, h: ch, told: told))
        if events.count > 200 { events.removeFirst(events.count - 200) }; var size = 0; for i in events.indices.reversed() { size += events[i].crop.count; if size > 24_000_000 { events[i].crop = [] } }
    }
    /// The words of something that stood there, or nothing when it is only a color.
    static func words(_ g: Event) -> String {
        if g.crop.isEmpty { return "" }; var ink = 0, n = 0, i = 0
        while i < g.crop.count { if abs(Int(g.crop[i + 2]) - g.color.0) + abs(Int(g.crop[i + 1]) - g.color.1) + abs(Int(g.crop[i]) - g.color.2) > 150 { ink += 1 }; n += 1; i += 8 }
        if ink * 100 < n || ink * 2 > n { return "" }
        let k = g.h < 60 ? 2 : 1, w = Swift.max(240, g.w * k + 60), h = Swift.max(100, g.h * k + 40)
        guard let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue), let data = CGDataProvider(data: Data(g.crop) as CFData),
              let img = CGImage(width: g.w, height: g.h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: g.w * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue), provider: data, decode: nil, shouldInterpolate: true, intent: .defaultIntent) else { return "" }
        c.setFillColor(CGColor(red: Double(g.color.0) / 255, green: Double(g.color.1) / 255, blue: Double(g.color.2) / 255, alpha: 1)); c.fill(CGRect(x: 0, y: 0, width: w, height: h)); c.draw(img, in: CGRect(x: (w - g.w * k) / 2, y: (h - g.h * k) / 2, width: g.w * k, height: g.h * k))
        guard let all = c.makeImage() else { return "" }; let ask = VNRecognizeTextRequest(); ask.recognitionLevel = .accurate; ask.usesLanguageCorrection = false; try? VNImageRequestHandler(cgImage: all, options: [:]).perform([ask])
        return (ask.results ?? []).compactMap { $0.topCandidates(1).first }.filter { $0.confidence >= 0.3 }.map { $0.string }.joined(separator: " ")
    }
    /// `mark`: this screen is told now; what comes and goes from here on belongs to the next one. `ago`: so many ms ago its reading began.
    func tell(_ req: [String: Any]) -> [String: Any] {
        watch.lock.lock(); let was = events, w = watch.width, h = watch.height, pw = watch.pointsW, ph = watch.pointsH, ox = watch.originX, oy = watch.originY, now = watch.bgra, t = Date()
        let kx = w > 0 ? pw / Double(w) : 1, ky = h > 0 ? ph / Double(h) : 1, area = (req["area"] as? [String: Any]).map { CGRect(x: num($0["x"]), y: num($0["y"]), width: num($0["w"]), height: num($0["h"])) }
        if let a = area, kx > 0, ky > 0 { home = CGRect(x: (a.minX - ox) / kx, y: (a.minY - oy) / ky, width: a.width / kx, height: a.height / ky) }
        if !on { on = true; clear(t) } else if (req["mark"] as? Bool) == true { events = []; since = t.addingTimeInterval(-Swift.max(0, Swift.min(3000, num(req["ago"]))) / 1000) }
        let masks = masked(req); watch.lock.unlock(); guard w > 0, h > 0, now.count == w * h * 4 else { return ["ok": true, "events": []] }
        let some = was.filter { q in let r = CGRect(x: ox + Double(q.x0) * kx, y: oy + Double(q.y0) * ky, width: Double(q.x1 - q.x0) * kx, height: Double(q.y1 - q.y0) * ky); return !masks.contains { $0.intersects(r) } && (area == nil || area!.contains(CGPoint(x: r.midX, y: r.midY))) }.suffix(80)
        if some.isEmpty { return ["ok": true, "events": []] }; let list = Array(some); var said = [String](repeating: "", count: list.count); let lock = NSLock(), from = Swift.max(0, list.count - 48)
        if readerReady { DispatchQueue.concurrentPerform(iterations: list.count - from) { k in let n = list.count - from - 1 - k; if Date().timeIntervalSince(t) > 0.9 { return }; let v = Diary.words(list[from + n]); // the newest first; on a busy computer the oldest go without their words, nothing waits for them
            lock.lock(); said[from + n] = v; lock.unlock() } }
        let out: [[String: Any]] = list.enumerated().map { i, q in
            let c = now.withUnsafeBufferPointer { Diary.ground($0.baseAddress!, w * 4, q.x0, q.y0, Swift.min(w - 1, q.x1), Swift.min(h - 1, q.y1)) }
            var d: [String: Any] = ["x": Int(ox + Double(q.x0) * kx), "y": Int(oy + Double(q.y0) * ky), "w": Int(Double(q.x1 - q.x0) * kx), "h": Int(Double(q.y1 - q.y0) * ky), "ms": Int(q.ended.timeIntervalSince(q.began) * 1000), "ago": Int(t.timeIntervalSince(q.ended) * 1000), "color": [q.color.0, q.color.1, q.color.2], "now": [c.0, c.1, c.2]]
            if q.told { d["told"] = true }
            if !said[i].isEmpty { d["text"] = String(said[i].prefix(200)) }; return d
        }
        return ["ok": true, "events": out]
    }
}
let diary = Diary()

// MARK: - Reflexes
//
// `react_start`: SwoopDive acts by itself the moment something happens on the screen, without a question to the AI. The rule comes from
// the AI and has passed the same checks as a click: `like` clicks each thing that looks like the one at a given point as soon as it
// appears, `change` clicks a point or presses a key as soon as a place looks different (or has a given color). It ends after `times`,
// after `ms`, when another app comes to the front, or with `react_stop` (the person's hand).
final class Reflex {
    struct Blob { var x0: Int, y0: Int, x1: Int, y1: Int, n: Int; var cx: Int { (x0 + x1) / 2 }; var cy: Int { (y0 + y1) / 2 } }
    let lock = NSLock(), hand = DispatchQueue(label: "swoopdive.reflex", qos: .userInteractive)
    private(set) var on = false
    var busy = false, kind = "", until = Date(), left = 0, done = 0, why = "", pid: pid_t = 0, combo = "", color: (Int, Int, Int)? = nil, base: (Int, Int, Int)? = nil
    var like: Blob? = nil, x0 = 0, y0 = 0, x1 = 0, y1 = 0, spot = (0, 0), then: CGPoint? = nil, spent: [(b: Blob, at: Date)] = [], lags: [Double] = [], spots: [[Int]] = [], began = Date(), never: NSRegularExpression? = nil, mine: ScreenWindow? = nil
    var was: [Blob] = [], wasAt: UInt64 = 0, pace = (x: 0.0, y: 0.0), movers = false, lead = 28.0 // where the things were one picture ago, and how fast the chosen one goes (points per ms)
    /// When the clicks on things that roll went out of which nothing has been seen yet; how fast the things usually go.
    var checks: [UInt64] = [], paces: [Double] = [], opening = false, struck = 0, missed = 0, again = 0
    static let tick: Double = { var t = mach_timebase_info_data_t(); mach_timebase_info(&t); return Double(t.numer) / Double(t.denom) / 1e6 }()
    static let grain = 700 // about so many points are looked at across a picture

    var page: AXUIElement? = nil // the page it began on
    func end(_ reason: String) { lock.lock(); if on { on = false; why = reason; speed(false) }; lock.unlock() }
    /// The page at a point of an app, or nothing where there is none.
    static func pageAt(_ pid: pid_t, _ p: CGPoint) -> AXUIElement? {
        let app = AXUIElementCreateApplication(pid); AXUIElementSetMessagingTimeout(app, 0.2); var hit: AXUIElement? = nil
        guard AXUIElementCopyElementAtPosition(app, Float(p.x), Float(p.y), &hit) == .success else { return nil }
        var page: AXUIElement? = nil // the outermost: a frame in it may change by itself
        for _ in 0..<60 {
            guard let e = hit else { break }; AXUIElementSetMessagingTimeout(e, 0.05); if axString(axAttr(e, kAXRoleAttribute)) == "AXWebArea" { page = e }
            guard let up = axAttr(e, kAXParentAttribute), CFGetTypeID(up) == AXUIElementGetTypeID() else { break }; hit = (up as! AXUIElement)
        }
        return page
    }
    /// A browser that has gone on to another page no longer knows the old one. That it is busy and does not answer means nothing.
    static func isGone(_ page: AXUIElement) -> Bool { var v: AnyObject? = nil; return AXUIElementCopyAttributeValue(page, kAXRoleAttribute as CFString, &v) == .invalidUIElement }
    /// Twice as many pictures while a reflex waits.
    func speed(_ fast: Bool) {
        let fast = fast || follow.on || lookouts.on || player.looks
        guard #available(macOS 12.3, *), let s = watchStream as? SCStream, let c = watchConfig as? SCStreamConfiguration else { return }
        c.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fast ? 60 : Swift.max(1, watch.fps))); s.updateConfiguration(c) { _ in }
    }
    static func off(_ a: (Int, Int, Int), _ b: (Int, Int, Int)) -> Int { abs(a.0 - b.0) + abs(a.1 - b.1) + abs(a.2 - b.2) }
    static func mean(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, _ x: Int, _ y: Int, _ r: Int) -> (Int, Int, Int) {
        var s = (0, 0, 0), n = 0
        for yy in Swift.max(0, y - r)...Swift.max(0, Swift.min(h - 1, y + r)) { for xx in Swift.max(0, x - r)...Swift.max(0, Swift.min(w - 1, x + r)) { let i = yy * stride + xx * 4; s.0 += Int(p[i + 2]); s.1 += Int(p[i + 1]); s.2 += Int(p[i]); n += 1 } }
        return (s.0 / Swift.max(1, n), s.1 / Swift.max(1, n), s.2 / Swift.max(1, n))
    }
    /// The things of one color between two corners, as boxes; `n`: how many looked-at points they have.
    static func things(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, _ c: (Int, Int, Int), _ x0: Int, _ y0: Int, _ x1: Int, _ y1: Int, near: Int = 66) -> [Blob] {
        let s = Swift.max(1, w / grain), gw = (x1 - x0) / s, gh = (y1 - y0) / s
        if gw < 1 || gh < 1 { return [] }
        var mask = [UInt8](repeating: 0, count: gw * gh)
        mask.withUnsafeMutableBufferPointer { m in
            for gy in 0..<gh { var i = (y0 + gy * s) * stride + x0 * 4; let row = gy * gw
                for gx in 0..<gw { let d = abs(Int(p[i + 2]) - c.0) + abs(Int(p[i + 1]) - c.1) + abs(Int(p[i]) - c.2); if d <= near { m[row + gx] = 1 }; i += s * 4 } }
        }
        var out: [Blob] = [], todo: [Int] = []
        for k in 0..<(gw * gh) where mask[k] == 1 {
            var b = Blob(x0: k % gw, y0: k / gw, x1: k % gw, y1: k / gw, n: 0); mask[k] = 2; todo.append(k)
            while let q = todo.popLast() {
                let x = q % gw, y = q / gw; b.n += 1; b.x0 = Swift.min(b.x0, x); b.x1 = Swift.max(b.x1, x); b.y0 = Swift.min(b.y0, y); b.y1 = Swift.max(b.y1, y)
                if x > 0, mask[q - 1] == 1 { mask[q - 1] = 2; todo.append(q - 1) }; if x + 1 < gw, mask[q + 1] == 1 { mask[q + 1] = 2; todo.append(q + 1) }
                if y > 0, mask[q - gw] == 1 { mask[q - gw] = 2; todo.append(q - gw) }; if y + 1 < gh, mask[q + gw] == 1 { mask[q + gw] = 2; todo.append(q + gw) }
            }
            if b.n >= 4 { out.append(Blob(x0: x0 + b.x0 * s, y0: y0 + b.y0 * s, x1: x0 + b.x1 * s, y1: y0 + b.y1 * s, n: b.n)) }
        }
        return out
    }
    /// One picture of the stream, on its way in.
    func see(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, shown: UInt64) {
        guard lock.try() else { return }; defer { lock.unlock() }
        if !on || busy { return }
        if Date() > until { on = false; why = "time"; speed(false); return }
        var at: CGPoint? = nil
        let toScreen = { (x: Int, y: Int) in CGPoint(x: watch.originX + Double(x) * watch.pointsW / Double(w), y: watch.originY + Double(y) * watch.pointsH / Double(h)) }
        if kind == "change" {
            let c = Reflex.mean(p, w, h, stride, spot.0, spot.1, 4)
            guard let b = base else { base = c; return }
            if let want = color { if Reflex.off(c, want) > 130 || Reflex.off(b, want) <= 130 { base = c; return } } else if Reflex.off(c, b) <= 60 { return }
            base = c; at = then ?? toScreen(spot.0, spot.1)
        } else {
            guard let c = color else { return }
            let all = Reflex.things(p, w, h, stride, c, x0, y0, x1, y1), now = Date()
            let clicked = spent
            spent.removeAll { s in !all.contains { $0.cx >= s.b.x0 && $0.cx <= s.b.x1 && $0.cy >= s.b.y0 && $0.cy <= s.b.y1 } || now.timeIntervalSince(s.at) > 0.9 }
            let s = Swift.max(1, w / Reflex.grain), pt = Double(w) / Swift.max(1, watch.pointsW)
            let fits = { (b: Blob) -> Bool in
                if let l = self.like { let bw = Double(b.x1 - b.x0 + s), bh = Double(b.y1 - b.y0 + s), lw = Double(l.x1 - l.x0 + s), lh = Double(l.y1 - l.y0 + s); return Double(b.n) > Double(l.n) * 0.3 && Double(b.n) < Double(l.n) * 3.2 && bw > lw * 0.45 && bw < lw * 2.2 && bh > lh * 0.45 && bh < lh * 2.2 }
                let bw = Double(b.x1 - b.x0) / pt, bh = Double(b.y1 - b.y0) / pt; return bw >= 8 && bh >= 8 && bw < 400 && bh < 400
            }
            let mine = all.filter(fits), before = was, dt = shown > wasAt ? Double(shown - wasAt) * Reflex.tick : 0; was = mine; wasAt = shown
            // Whoever hits a rolling ball sees it leave its way: it goes, or stands somewhere else. One that just rolls on was missed. That does not count,
            // and it is clicked once more: as long as others showed that a hit is seen here.
            if dt > 0 {
                let usual = paces.isEmpty ? 0.6 : paces.sorted()[paces.count / 2], reach = Swift.max(10, usual * dt * 1.6 + 6) * pt
                let gap = { (a: Blob, l: [Blob]) -> Double in l.map { hypot(Double($0.cx - a.cx), Double($0.cy - a.cy)) }.min() ?? .infinity }
                for b in mine { let far = gap(b, before) / pt / dt; if far < 2.5 { paces.append(far); if paces.count > 25 { paces.removeFirst() } } }
                var left = Swift.max(mine.filter { gap($0, before) > reach }.count, before.filter { gap($0, mine) > reach }.count)
                checks.removeAll { k in
                    let age = shown > k ? Double(shown - k) * Reflex.tick : 0
                    if left > 0, age > 5, age < 220 { left -= 1; struck += 1; return true }
                    if age >= 220 { if movers { missed += 1 }; return true }
                    return false
                }
            }
            if missed > again, struck > again { let n = Swift.min(missed, struck) - again; again += n; left += n; done -= n }
            if left <= 0 { if checks.isEmpty || !movers { on = false; why = "done"; speed(false) }; return }
            guard let b = mine.first(where: { b in !spent.contains { b.cx >= $0.b.x0 && b.cx <= $0.b.x1 && b.cy >= $0.b.y0 && b.cy <= $0.b.y1 } }) else { return }
            // A thing that moves is clicked where it will be: its way since the last picture says how fast it goes.
            pace = (0, 0); var known = false
            if dt >= 4, dt <= 80, then == nil, let o = before.min(by: { hypot(Double($0.cx - b.cx), Double($0.cy - b.cy)) < hypot(Double($1.cx - b.cx), Double($1.cy - b.cy)) }) {
                let dx = Double(b.cx - o.cx), dy = Double(b.cy - o.cy), far = hypot(dx, dy)
                // What was just clicked and stands close by now has jumped, it does not roll; and nothing rolls faster than 2500 points in a second.
                let hit = clicked.contains { o.cx >= $0.b.x0 && o.cx <= $0.b.x1 && o.cy >= $0.b.y0 && o.cy <= $0.b.y1 }
                if !hit, far < Swift.max(40 * pt, Double(b.x1 - b.x0) * 2.5), far / pt / dt < 2.5, Swift.abs(o.n - b.n) * 3 < b.n { known = true; if far > Double(s) { pace = (dx / pt / dt, dy / pt / dt); movers = true } }
            }
            if movers || opening, !known, then == nil {
                opening = false
                // The things here move, or nobody knows yet whether they do: one picture more tells where this one is going. When none comes, it stands still.
                let p = toScreen(b.cx, b.cy)
                hand.asyncAfter(deadline: .now() + 0.055) { [self] in lock.lock(); let still = on && !busy && wasAt == shown; if still { spent.append((b, Date())) }; lock.unlock(); if still { go(p, shown) } }
                return
            }
            spent.append((b, now)); at = combo.isEmpty ? then ?? toScreen(b.cx, b.cy) : toScreen(b.cx, b.cy)
        }
        guard let point = at else { return }
        busy = true
        hand.async { [self] in go(point, shown) }
    }
    func go(_ point: CGPoint, _ shown: UInt64) {
        lock.lock(); busy = true; let v = pace; lock.unlock()
        acting.lock(); let stop = act(point, shown, v); acting.unlock()
        lock.lock(); busy = false; if on, !stop.isEmpty || (left <= 0 && (checks.isEmpty || !movers)) { on = false; why = stop.isEmpty ? "done" : stop; speed(false) }; let look = on && left <= 0; lock.unlock()
        // The last one is looked after for a moment. No new picture means that nothing rolls any more.
        if look { hand.asyncAfter(deadline: .now() + 0.28) { [self] in lock.lock(); if on, left <= 0 { on = false; why = "done"; speed(false) }; lock.unlock() } }
    }
    /// The click or the key; what stood in the way, or nothing.
    func act(_ seen: CGPoint, _ shown: UInt64, _ v: (x: Double, y: Double)) -> String {
        lock.lock(); let home = page; lock.unlock(); if let p = home, Reflex.isGone(p) { return "another page came up" }
        let since = { () -> Double in let now = mach_absolute_time(); return now > shown ? Double(now - shown) * Reflex.tick : 0 }
        let ahead = { () -> CGPoint in v.x == 0 && v.y == 0 ? seen : CGPoint(x: seen.x + v.x * (since() + self.lead), y: seen.y + v.y * (since() + self.lead)) } // lead: until the app has the click, and what it has drawn by then
        let point = ahead(), asks = Asker.stops(combo.isEmpty ? point : nil); if !asks.isEmpty { return asks }
        if beside, combo.isEmpty {
            // Beside the person: to the window that lies there, as long as it is still the one it began with.
            guard let w = windowAt(point) else { return "there is no window at that point" }
            if let m = mine, m.id == w.id || m.pid == w.pid { aimed = m.id == w.id ? m : w } else if mine != nil { return "another window lies over that place" } else { do { try aim(point) } catch { return (error as? HelperError)?.message ?? "there is no way to click there" } }
            mine = aimed
        } else if beside { let w = keyWindow(); targetPid = keyPid(w); wake(ownApp, w) }
        else { aimed = nil; targetPid = nil; if pid > 0, let f = frontApp(), f.processIdentifier != pid { return "another app came to the front" } }
        if combo.isEmpty, let n = never { let t = nameAt(point); if !t.isEmpty, n.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)) != nil { return "there is \"\(t.prefix(60))\" at that place now" } }
        lock.lock(); if !on { lock.unlock(); return "" }; done += 1; left -= 1; lock.unlock()
        let lag = since() // 0: a picture can be handed over a moment before it is shown
        if combo.isEmpty { quickClick(ahead()) } else { _ = try? pressCombo(combo, holdMs: 0) }
        if combo.isEmpty, then == nil { lock.lock(); checks.append(mach_absolute_time()); lock.unlock() }
        lock.lock(); lags.append(lag); spots.append([Int(point.x), Int(point.y), Int(Date().timeIntervalSince(began) * 1000)]); lock.unlock()
        return ""
    }
    func start(_ req: [String: Any]) throws -> [String: Any] {
        watch.lock.lock(); let w = watch.width, h = watch.height, pw = watch.pointsW, ph = watch.pointsH, ox = watch.originX, oy = watch.originY, now = watch.bgra; let asked = Int(num(req["frame"], -1)); let old = watch.given.last { $0.id == asked }; watch.lock.unlock()
        guard w > 0, h > 0, pw > 0, now.count == w * h * 4 else { throw bad("no_frame", "no frame yet") }
        lock.lock(); defer { lock.unlock() }
        let px = { (v: Any?, o: Double, k: Double, most: Int) in Swift.max(0, Swift.min(most - 1, Int((num(v) - o) * k))) }, kx = Double(w) / pw, ky = Double(h) / ph
        kind = text(req["to"]) == "change" ? "change" : "like"; combo = text(req["combo"]); pid = pid_t(Int(num(req["pid"], 0)))
        spot = (px(req["x"], ox, kx, w), px(req["y"], oy, ky, h)); then = req["x2"] != nil && req["y2"] != nil ? CGPoint(x: num(req["x2"]), y: num(req["y2"])) : nil
        let given = (req["color"] as? [Any]).flatMap { $0.count >= 3 ? (Int(num($0[0])), Int(num($0[1])), Int(num($0[2]))) : nil }
        x0 = 0; y0 = 0; x1 = w; y1 = h
        if let r = req["area"] as? [String: Any], num(r["w"]) >= 20, num(r["h"]) >= 20 { x0 = px(r["x"], ox, kx, w); y0 = px(r["y"], oy, ky, h); x1 = Swift.min(w, Int((num(r["x"]) + num(r["w"]) - ox) * kx)); y1 = Swift.min(h, Int((num(r["y"]) + num(r["h"]) - oy) * ky)) }
        color = given; like = nil; base = nil
        if kind == "like", given == nil || req["x"] != nil {
            // How the thing looks: as in the picture the AI saw, or as it is now.
            let from = old != nil && old!.w == w && old!.h == h ? old!.bgra : now
            try from.withUnsafeBufferPointer { b in
                let p = b.baseAddress!, c = given ?? Reflex.mean(p, w, h, w * 4, spot.0, spot.1, 2)
                let all = Reflex.things(p, w, h, w * 4, c, x0, y0, x1, y1), s = Swift.max(1, w / Reflex.grain)
                guard let b = all.first(where: { spot.0 >= $0.x0 - s && spot.0 <= $0.x1 + s && spot.1 >= $0.y0 - s && spot.1 <= $0.y1 + s }) else { throw bad("no_thing", "nothing of one color stands at that point") }
                if (b.x1 - b.x0) * (b.y1 - b.y0) > (x1 - x0) * (y1 - y0) / 6 { throw bad("no_thing", "at that point is the background, not a thing of its own") }
                color = c; like = b
            }
        }
        do { never = text(req["never"]).isEmpty ? nil : try NSRegularExpression(pattern: text(req["never"]), options: [.caseInsensitive]) } catch { throw bad("bad_never", "the words to stay away from could not be read") }
        left = Swift.max(1, Swift.min(500, Int(num(req["times"], 1)))); done = 0; why = ""; busy = false; spent = []; was = []; wasAt = 0; movers = false; lead = num(req["lead"], 28); lags = []; spots = []; mine = nil; checks = []; paces = []; opening = kind == "like"; struck = 0; missed = 0; again = 0; began = Date()
        until = Date().addingTimeInterval(Swift.max(0.2, Swift.min(120, num(req["ms"], 10000) / 1000))); on = true; speed(true)
        page = nil
        if let q = req["page"] as? [String: Any], num(q["pid"]) > 0 { let who = pid_t(Int(num(q["pid"]))), mid = CGPoint(x: num(q["x"]), y: num(q["y"])); let mine = began; hand.async { [self] in let p = Reflex.pageAt(who, mid); lock.lock(); if began == mine { page = p }; lock.unlock() } } // `hand`: known before the first click
        // A still screen sends no new picture: what stands there now counts as the first one. But where something moves, the kept picture can be old: the next one tells.
        let kept = began, first = { [self] in now.withUnsafeBufferPointer { b in see(b.baseAddress!, w, h, w * 4, shown: mach_absolute_time()) } }
        if kind == "change" { lock.unlock(); first(); lock.lock() }
        else { hand.asyncAfter(deadline: .now() + 0.055) { [self] in lock.lock(); let none = on && wasAt == 0 && began == kept; if none { opening = false }; lock.unlock(); if none { first() } } }
        return ["ok": true, "kind": kind, "color": [color?.0 ?? 0, color?.1 ?? 0, color?.2 ?? 0]]
    }
    var asked = Date.distantPast // when the page was asked last whether it is still there
    func status() -> [String: Any] {
        // Also while nothing is clicked: whoever waits for a light does not wait on when its page has gone.
        lock.lock(); let known = on ? page : nil; lock.unlock()
        if let p = known, Date().timeIntervalSince(asked) > 0.1 { asked = Date(); if Reflex.isGone(p) { lock.lock(); if on, page === p { on = false; why = "another page came up"; speed(false) }; lock.unlock() } }
        lock.lock(); defer { lock.unlock() }
        if on && Date() > until { on = false; why = "time"; speed(false) }
        let l = lags.sorted(); let from = Swift.max(0, spots.count - 40)
        return ["ok": true, "on": on, "done": done, "why": why, "page": page != nil, "missed": missed, "lagMs": l.isEmpty ? 0 : Int(l[l.count / 2].rounded()), "lagMax": Int((l.last ?? 0).rounded()), "spots": Array(spots[from...])]
    }
}
let reflex = Reflex()

// MARK: - Following
//
// `react_start` with `to: "follow"`: the pointer stays on a thing that moves, picture by picture, with the button held down if it is wanted, or it
// clicks the thing when it has come to rest. The thing is known by how it looks around the given point in the picture the AI saw, and by its way:
// where several look alike, or one is hidden for a moment, it is the one that is where this one was going. It ends after `ms`, when the thing is
// lost for long, when another app comes to the front, or with `react_stop`; the button is let go of in any case.
// `keep: id` only keeps an eye on a thing, without the pointer: a later one with `use: id` goes to where that thing is by then.
final class Track {
    var look: [Int32], reach: Double, at: (x: Double, y: Double), pace = (x: 0.0, y: 0.0), seenAt = Date(), movedAt = Date(), moved = false, first = true, pick: [Double], lately: [Double], wasAt: UInt64 = 0, until: Date, age = 0.0 // so many seconds old was the picture it was seen in
    let box: (x0: Int, y0: Int, x1: Int, y1: Int), hold: Bool, click: Bool, pid: pid_t
    init(look: [Int32], reach: Double, at: (x: Double, y: Double), box: (x0: Int, y0: Int, x1: Int, y1: Int), hold: Bool, click: Bool, pid: pid_t, until: Date) { self.look = look; pick = look.map(Double.init); lately = pick; self.reach = reach; self.at = at; self.box = box; self.hold = hold; self.click = click; self.pid = pid; self.until = until }
    static let side = 13 // so many points across are compared
    /// The middle counts more than the edge, and the corners of the square not at all.
    static let weight: [Int32] = { let m = Double(side - 1) / 2; return (0..<(side * side)).map { let d = hypot(Double($0 % side) - m, Double($0 / side) - m) / m; return d <= 0.72 ? 3 : d <= 1.05 ? 1 : 0 } }(), total = weight.reduce(0, +)
    /// How the picture looks around a point: `side` times `side` places within `reach`.
    static func sample(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, _ x: Double, _ y: Double, _ r: Double) -> [Int32] {
        var out = [Int32](); out.reserveCapacity(side * side * 3); let k = 2 * r / Double(side - 1), steps = (0..<side).map { Int((-r + Double($0) * k).rounded()) }, ax = Int(x.rounded()), ay = Int(y.rounded()) // the same places as in `off`, or it creeps away
        for j in 0..<side { for i in 0..<side {
            let xx = Swift.max(0, Swift.min(w - 1, ax + steps[i])), yy = Swift.max(0, Swift.min(h - 1, ay + steps[j])), q = yy * stride + xx * 4
            out.append(Int32(p[q])); out.append(Int32(p[q + 1])); out.append(Int32(p[q + 2]))
        } }
        return out
    }
    /// The thing at a point, as it looks. One of one color is taken with its edge and from its middle; anything else as it looks around the point. `kx`: pixels in a point.
    static func picked(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ x: Double, _ y: Double, _ box: (x0: Int, y0: Int, x1: Int, y1: Int), _ kx: Double) -> ([Int32], Double, (x: Double, y: Double)) {
        var at = (x: x, y: y), reach = 20 * kx; let c = Reflex.mean(p, w, h, w * 4, Int(x), Int(y), 1), s = Swift.max(1, w / Reflex.grain)
        if let f = Reflex.things(p, w, h, w * 4, c, box.x0, box.y0, box.x1, box.y1, near: 50).first(where: { Int(x) >= $0.x0 - s && Int(x) <= $0.x1 + s && Int(y) >= $0.y0 - s && Int(y) <= $0.y1 + s }) {
            let tw = Double(f.x1 - f.x0 + s), th = Double(f.y1 - f.y0 + s); if Swift.min(tw, th) >= 7 * kx, Swift.max(tw, th) <= 170 * kx, Double(f.n * s * s) > tw * th * 0.4 { at = (Double(f.x0 + f.x1) / 2, Double(f.y0 + f.y1) / 2); reach = Swift.max(tw, th) / 2 * 1.2 }
        }
        return (Track.sample(p, w, h, w * 4, at.x, at.y, reach), reach, at)
    }
    /// How far a place is from how the thing looks: the mean difference of a color, 0 to 255. It stops as soon as it is worse than `most`.
    static func off(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, _ look: UnsafePointer<Int32>, _ weight: UnsafePointer<Int32>, _ steps: UnsafePointer<Int>, _ x: Int, _ y: Int, most: Double) -> Double {
        var s: Int32 = 0, n = 0; let cap = most >= 999 ? Int32.max : Int32(Swift.max(0, most) * Double(total) * 3)
        for j in 0..<side { let yy = y + steps[j]; if yy < 0 || yy >= h { s += 270 * Int32(side); n += side; continue }; let row = yy * stride
            for i in 0..<side { let g = weight[n], xx = x + steps[i]; if g > 0 { if xx < 0 || xx >= w { s += 270 * g } else { let q = row + xx * 4, m = n * 3; s += g * (abs(Int32(p[q]) - look[m]) + abs(Int32(p[q + 1]) - look[m + 1]) + abs(Int32(p[q + 2]) - look[m + 2])) } }; n += 1 }
            if s > cap { return 999 }
        }
        return Double(s) / Double(total * 3)
    }
    /// The best place within `far` of (x, y); what lies further from there has to look better, by `pull` for each pixel. The place itself and the best few of a coarse look are looked at closely.
    func best(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, _ atX: Double, _ atY: Double, far reach1: Double, pull: Double) -> (x: Double, y: Double, off: Double, cost: Double) {
        let x = atX.rounded(), y = atY.rounded(), far = reach1.rounded(.up)
        let k = 2 * reach / Double(Track.side - 1), steps = (0..<Track.side).map { Int((-reach + Double($0) * k).rounded()) }, coarse = Swift.max(1, Int(Swift.min(reach / 2.5, Swift.max(2, far / 5)).rounded())); var b = (x: x, y: y, off: 999.0, cost: 9999.0)
        look.withUnsafeBufferPointer { l in Track.weight.withUnsafeBufferPointer { g in steps.withUnsafeBufferPointer { st in
            /// Every `step` pixels within `r` of a place; what is found goes to `each`, which says how good the next one has to be.
            func scan(_ cx: Double, _ cy: Double, _ r: Double, _ step: Int, _ start: Double, _ each: (Double, Double, Double, Double) -> Double) {
                var most = start; let x0 = Swift.max(Double(box.x0), cx - r), x1 = Swift.min(Double(box.x1), cx + r), y0 = Swift.max(Double(box.y0), cy - r), y1 = Swift.min(Double(box.y1), cy + r)
                var yy = y0; while yy <= y1 { var xx = x0; while xx <= x1 { let d = hypot(xx - x, yy - y) * pull; if d < most { let o = Track.off(p, w, h, stride, l.baseAddress!, g.baseAddress!, st.baseAddress!, Int(xx), Int(yy), most: most >= 999 ? 999 : most - d); if o < 999, o + d < most { most = each(xx, yy, o, o + d) } }; xx += Double(step) }; yy += Double(step) }
            }
            var few: [(x: Double, y: Double, cost: Double)] = [(x, y, 9999)]; let apart = Double(coarse) * 1.5
            scan(x, y, far, coarse, 9999) { xx, yy, _, c in
                if let n = few.indices.dropFirst().first(where: { abs(few[$0].x - xx) <= apart && abs(few[$0].y - yy) <= apart }) { if c < few[n].cost { few[n] = (xx, yy, c) } } else if few.count < 6 { few.append((xx, yy, c)) } else if let n = few.indices.dropFirst().max(by: { few[$0].cost < few[$1].cost }), c < few[n].cost { few[n] = (xx, yy, c) }
                return few.count < 6 ? 9999 : few.dropFirst().map { $0.cost }.max()!
            }
            for f in few {
                var c = f, r = Double(coarse), step = Swift.max(1, coarse / 3); c.cost = 9999
                while true { scan(c.x, c.y, r, step, c.cost) { xx, yy, o, z in c = (xx, yy, z); if z < b.cost { b = (xx, yy, o, z) }; return z }; if step == 1 || c.cost >= 9999 { break }; r = Double(step); step = Swift.max(1, step / 3) }
            }
        } } }
        return b
    }
    /// How much the thing stands out from what is around it: what a place beside it differs by, 12 to 110.
    var stands = 60.0
    func measure(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int) {
        let k = 2 * reach / Double(Track.side - 1), steps = (0..<Track.side).map { Int((-reach + Double($0) * k).rounded()) }
        stands = Swift.max(12, Swift.min(110, [(1.6, 0.0), (-1.6, 0.0), (0.0, 1.6), (0.0, -1.6)].map { d in Track.off(p, w, h, stride, look, Track.weight, steps, Int(at.x + d.0 * reach), Int(at.y + d.1 * reach), most: 999) }.sorted()[2]))
    }
    /// Everything within `far` that looks like the thing, at most twelve of them, each at its middle. `known`: places that are looked at in any case.
    func alike(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, _ x: Double, _ y: Double, far: Double, worst: Double, known: [(x: Double, y: Double)]) -> [(x: Double, y: Double, off: Double)] {
        let k = 2 * reach / Double(Track.side - 1), steps = (0..<Track.side).map { Int((-reach + Double($0) * k).rounded()) }, coarse = Swift.max(3, Int((reach / 2.5).rounded())); var out: [(x: Double, y: Double, off: Double)] = []
        look.withUnsafeBufferPointer { l in Track.weight.withUnsafeBufferPointer { g in steps.withUnsafeBufferPointer { st in
            let at = { (xx: Int, yy: Int, most: Double) in xx < self.box.x0 || xx > self.box.x1 || yy < self.box.y0 || yy > self.box.y1 ? 999 : Track.off(p, w, h, stride, l.baseAddress!, g.baseAddress!, st.baseAddress!, xx, yy, most: most) }
            var list: [(x: Int, y: Int, off: Double)] = []; let x0 = Swift.max(box.x0, Int(x - far)), x1 = Swift.min(box.x1, Int(x + far)), y0 = Swift.max(box.y0, Int(y - far)), y1 = Swift.min(box.y1, Int(y + far)), rough = stands * 0.92
            var yy = y0; while yy <= y1 { var xx = x0; while xx <= x1 { let o = at(xx, yy, rough); if o < rough { list.append((xx, yy, o)) }; xx += coarse }; yy += coarse }
            list.sort { $0.off < $1.off }; list = known.map { (Int($0.x.rounded()), Int($0.y.rounded()), at(Int($0.x.rounded()), Int($0.y.rounded()), 999)) } + list.prefix(60)
            for f in list {
                if out.contains(where: { hypot($0.x - Double(f.x), $0.y - Double(f.y)) < Double(coarse) }) { continue }; var c = f, step = Swift.max(1, coarse / 2)
                while true { let m = c; for a in -1...1 { for b in -1...1 where a != 0 || b != 0 { let o = at(m.x + a * step, m.y + b * step, c.off); if o < c.off { c = (m.x + a * step, m.y + b * step, o) } } }; if c.x == m.x && c.y == m.y { if step == 1 { break }; step /= 2 } }
                if c.off > worst { continue }
                // Only so many points are compared: a thing of one color looks the same a few pixels further. Its place is the middle of these.
                let most = c.off * 1.02 + 0.8, wide = Int(k.rounded(.up)); for _ in 0..<2 { var a = 0, b = 0; while a < wide, at(c.x - a - 1, c.y, most) <= most { a += 1 }; while b < wide, at(c.x + b + 1, c.y, most) <= most { b += 1 }; c.x += (b - a) / 2; a = 0; b = 0; while a < wide, at(c.x, c.y - a - 1, most) <= most { a += 1 }; while b < wide, at(c.x, c.y + b + 1, most) <= most { b += 1 }; c.y += (b - a) / 2 }
                if !out.contains(where: { hypot($0.x - Double(c.x), $0.y - Double(c.y)) < reach * 0.5 }) { out.append((Double(c.x), Double(c.y), c.off)); if out.count >= 12 { break } }
            }
        } } }
        return out
    }
    /// The others that look like it: where they are and where they go, so that none of them is taken for it.
    struct Like { var at: (x: Double, y: Double), pace = (x: 0.0, y: 0.0), missed = 0.0, seen = 1, odd = 0.0 } // `odd`: how much its middle differs from that of the thing
    var trail: [(at: Date, x: Double, y: Double)] = [] // where it was in the last seconds
    /// Is this the thing that was at that place at that time?
    /// What went evenly until something came over it goes on under that: where it must be by now. Its last moments before that do not count, for then it was half covered already.
    func under(_ now: Date) -> (x: Double, y: Double, vx: Double, vy: Double)? {
        guard now.timeIntervalSince(seenAt) < 6, let l = trail.last(where: { seenAt.timeIntervalSince($0.at) >= 0.25 }), let f = trail.first(where: { l.at.timeIntervalSince($0.at) <= 1.2 }) else { return nil }
        let s = l.at.timeIntervalSince(f.at); if s < 0.45 { return nil }; let vx = (l.x - f.x) / s, vy = (l.y - f.y) / s; if hypot(vx, vy) < 3 { return nil }
        for q in trail where q.at > f.at && q.at < l.at { let d = q.at.timeIntervalSince(f.at); if hypot(q.x - f.x - vx * d, q.y - f.y - vy * d) > 2 + 0.06 * hypot(vx, vy) * s { return nil } }
        let d = now.timeIntervalSince(l.at); return (l.x + vx * d, l.y + vy * d, vx / 1000, vy / 1000)
    }
    func was(_ x: Double, _ y: Double, _ then: Date) -> Bool { trail.min { abs($0.at.timeIntervalSince(then)) < abs($1.at.timeIntervalSince(then)) }.map { abs($0.at.timeIntervalSince(then)) < 0.25 && hypot($0.x - x, $0.y - y) <= reach * 1.3 } ?? false }
    var others: [Like] = [], wrong = 0.0, odder = 0.0, own = 0.0, hidAt = Date.distantPast // `own`: how much the thing itself mostly differs from how its middle looked at first
    /// The middle of the thing, looked at closely: a letter, a number, a face on things that are the same otherwise.
    var fine: [Int32] = [], fineReach = 0.0, contrast = 0.0, grain = 1.0
    func learn(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, _ pt: Double) {
        fineReach = Swift.min(reach, 20 * pt); grain = Swift.max(1, 2 * pt); fine = Track.sample(p, w, h, stride, at.x, at.y, fineReach); let n = Swift.max(1, fine.count / 3); var m = [0.0, 0.0, 0.0], c = 0.0
        for (i, v) in fine.enumerated() { m[i % 3] += Double(v) / Double(n) }; for (i, v) in fine.enumerated() { c += abs(Double(v) - m[i % 3]) }; contrast = c / Double(Swift.max(1, fine.count))
    }
    /// 0: its middle looks like that of the thing, 1: altogether different. Looked at a little beside the place too, since that is not exact.
    func odd(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, _ x: Double, _ y: Double) -> Double {
        if contrast < 5 { return 0 }; let k = 2 * fineReach / Double(Track.side - 1), steps = (0..<Track.side).map { Int((-fineReach + Double($0) * k).rounded()) }; var b = 999.0
        for j in -2...2 { for i in -2...2 { b = Swift.min(b, Track.off(p, w, h, stride, fine, Track.weight, steps, Int((x + Double(i) * grain).rounded()), Int((y + Double(j) * grain).rounded()), most: b)) } }
        return Swift.min(1, b / (contrast * 1.2))
    }
    /// A thing as a whole, with its edge: a card with a caption, a field in a box. What is held with the button down often gets something drawn over it by the
    /// program itself; so every point counts only up to a limit, and what is left of the thing around the cover says where it is.
    struct Whole {
        var name = "", dx = 0.0, dy = 0.0, wide = 0.0, high = 0.0 // its middle, seen from the place that is followed; half its size
        var ox: [Int] = [], oy: [Int] = [], c: [Int32] = [], stand = 0.9
        static let cap: Int32 = 96
        init(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, _ box: (x0: Double, y0: Double, x1: Double, y1: Double), at: (x: Double, y: Double), _ pt: Double) {
            let mx = (box.x0 + box.x1) / 2, my = (box.y0 + box.y1) / 2; dx = mx - at.x; dy = my - at.y; wide = (box.x1 - box.x0) / 2 + 5 * pt; high = (box.y1 - box.y0) / 2 + 5 * pt
            let nx = Swift.max(8, Swift.min(64, Int(wide * 2 / (3 * pt)))), ny = Swift.max(8, Swift.min(40, Int(high * 2 / (3 * pt))))
            for j in 0..<ny { for i in 0..<nx { let a = Int((-wide + 2 * wide * Double(i) / Double(nx - 1)).rounded()), b = Int((-high + 2 * high * Double(j) / Double(ny - 1)).rounded()), xx = Swift.max(0, Swift.min(w - 1, Int(mx.rounded()) + a)), yy = Swift.max(0, Swift.min(h - 1, Int(my.rounded()) + b)), q = yy * stride + xx * 4; ox.append(a); oy.append(b); c.append(Int32(p[q])); c.append(Int32(p[q + 1])); c.append(Int32(p[q + 2])) } }
            // In small steps: as one line it took the compiler 3 s here, and a slower Mac gave up on it.
            let beside: [(Double, Double)] = [(1.1, 0.0), (-1.1, 0.0), (0.0, 1.3), (0.0, -1.3)]
            var costs: [Double] = []
            for d in beside { let x: Double = mx + d.0 * wide * 2, y: Double = my + d.1 * high * 2; costs.append(cost(p, w, h, stride, Int(x), Int(y), 1)) }
            stand = costs.sorted()[1]
        }
        /// 0: just as it looked, 1: nothing of it. `every`: only each so-manieth point is looked at.
        func cost(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, _ x: Int, _ y: Int, _ every: Int) -> Double {
            var s: Int32 = 0, n: Int32 = 0; let cap = Whole.cap
            ox.withUnsafeBufferPointer { ox in oy.withUnsafeBufferPointer { oy in c.withUnsafeBufferPointer { c in
                var i = 0; while i < ox.count { let xx = x + ox[i], yy = y + oy[i]; n += 1; if xx < 0 || yy < 0 || xx >= w || yy >= h { s += cap } else { let q = yy * stride + xx * 4, m = i * 3; s += Swift.min(cap, abs(Int32(p[q]) - c[m]) + abs(Int32(p[q + 1]) - c[m + 1]) + abs(Int32(p[q + 2]) - c[m + 2])) }; i += every }
            } } }
            return Double(s) / Double(Swift.max(1, n) * cap)
        }
        /// The best place of its middle within `far` of a point, and how well it fits there.
        func best(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, _ x: Double, _ y: Double, far: Double, _ pt: Double) -> (x: Double, y: Double, cost: Double) {
            let step = Swift.max(1, Int((far > 60 * pt ? 5 : 3) * pt)), every = far > 60 * pt ? 7 : 3, n = Int((far / Double(step)).rounded(.up)); var few: [(x: Int, y: Int, cost: Double)] = []
            for j in -n...n { for i in -n...n { let xx = Int(x.rounded()) + i * step, yy = Int(y.rounded()) + j * step, d = hypot(Double(i), Double(j)) / Double(n + 1); if d > 1 { continue }; let o = cost(p, w, h, stride, xx, yy, every) + d * 0.03; if few.count < 5 { few.append((xx, yy, o)) } else if let m = few.indices.max(by: { few[$0].cost < few[$1].cost }), o < few[m].cost { few[m] = (xx, yy, o) } } }
            var b = (x: x, y: y, cost: 9.0)
            for f in few { var c = (x: f.x, y: f.y, cost: cost(p, w, h, stride, f.x, f.y, 1)), s = Swift.max(1, step / 2); while true { let m = c; for a in -1...1 { for e in -1...1 where a != 0 || e != 0 { let o = cost(p, w, h, stride, m.x + a * s, m.y + e * s, 1); if o < c.cost { c = (m.x + a * s, m.y + e * s, o) } } }; if c.x == m.x && c.y == m.y { if s == 1 { break }; s /= 2 } }; if c.cost < b.cost { b = (Double(c.x), Double(c.y), c.cost) } }
            return b
        }
    }
    var whole: Whole? = nil
    /// The box of what a place belongs to: from the thing at it outwards, as long as something of one color lies around it that is itself no ground.
    static func holder(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ from: (x0: Double, y0: Double, x1: Double, y1: Double), _ box: (x0: Int, y0: Int, x1: Int, y1: Int), _ kx: Double) -> (x0: Double, y0: Double, x1: Double, y1: Double)? {
        var b = from, found = false; let s = Double(Swift.max(1, w / Reflex.grain)), most: Double = Double((box.x1 - box.x0) * (box.y1 - box.y0)) * 0.3
        func far(_ a: (Int, Int, Int), _ c: (Int, Int, Int)) -> Int { abs(a.0 - c.0) + abs(a.1 - c.1) + abs(a.2 - c.2) }
        for _ in 0..<3 {
            let g: Double = 4 * kx, mx: Double = (b.x0 + b.x1) / 2, my: Double = (b.y0 + b.y1) / 2, l: Double = b.x0 - g, r: Double = b.x1 + g, o: Double = b.y0 - g, u: Double = b.y1 + g
            let at: [(Double, Double)] = [(l, my), (r, my), (mx, o), (mx, u), (l, o), (r, u)]; var round: [(Int, Int, Int)] = []
            for q in at where q.0 > 2 && q.1 > 2 && q.0 < Double(w - 3) && q.1 < Double(h - 3) { round.append(Reflex.mean(p, w, h, w * 4, Int(q.0), Int(q.1), 1)) }
            var c: (Int, Int, Int)? = nil, many = 2; for q in round { let n = round.filter { far($0, q) <= 40 }.count; if n > many { many = n; c = q } }; guard let ground = c else { break }
            var least: (x0: Double, y0: Double, x1: Double, y1: Double)? = nil, size = Double.infinity
            for f in Reflex.things(p, w, h, w * 4, ground, box.x0, box.y0, box.x1, box.y1, near: 44) { let x0 = Double(f.x0), y0 = Double(f.y0), x1 = Double(f.x1) + s, y1 = Double(f.y1) + s; if x0 <= b.x0, x1 >= b.x1, y0 <= b.y0, y1 >= b.y1 { let k: Double = (x1 - x0) * (y1 - y0); if k < size { size = k; least = (x0, y0, x1, y1) } } }
            guard let n = least, size <= most, n.x1 - n.x0 <= 460 * kx, n.y1 - n.y0 <= 340 * kx else { break }
            b = n; found = true
        }
        return found ? b : nil
    }
    /// What is held at a place that lies in something larger of its own: that thing, seen as a whole. Nil for one that stands by itself.
    static func card(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ at: (x: Double, y: Double), _ box: (x0: Int, y0: Int, x1: Int, y1: Int), _ kx: Double) -> (Whole, (x: Double, y: Double))? {
        // The point may lie on a letter: the ground of the thing is the color that most of what is near it has.
        var near: [(Int, Int, Int)] = []; for j in -2...2 { for i in -2...2 { let x = Int(at.x + Double(i) * 6 * kx), y = Int(at.y + Double(j) * 4 * kx); if x > 1, y > 1, x < w - 2, y < h - 2 { near.append(Reflex.mean(p, w, h, w * 4, x, y, 0)) } } }
        func far(_ a: (Int, Int, Int), _ c: (Int, Int, Int)) -> Int { abs(a.0 - c.0) + abs(a.1 - c.1) + abs(a.2 - c.2) }
        var c: (Int, Int, Int)? = nil, many = 0; for q in near { let n = near.filter { far($0, q) <= 40 }.count; if n > many { many = n; c = q } }; guard let ground = c else { return nil }
        let s = Double(Swift.max(1, w / Reflex.grain)), r: Double = 12 * kx
        for o in Reflex.things(p, w, h, w * 4, ground, box.x0, box.y0, box.x1, box.y1, near: 50) {
            let x0 = Double(o.x0), y0 = Double(o.y0), x1 = Double(o.x1) + s, y1 = Double(o.y1) + s; if x0 > at.x + r || x1 < at.x - r || y0 > at.y + r || y1 < at.y - r || x1 - x0 < 14 * kx || y1 - y0 < 10 * kx || x1 - x0 > 460 * kx || y1 - y0 > 340 * kx { continue }
            guard let b = holder(p, w, h, (x0, y0, x1, y1), box, kx) else { continue }
            let mid = (x: (x0 + x1) / 2, y: (y0 + y1) / 2); return (Whole(p, w, h, w * 4, b, at: mid, kx), mid)
        }
        return nil
    }
    private func more(_ g: Whole, _ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, _ dt: Double, _ gone: Double, _ pt: Double, _ now: Date) -> Bool {
        var to: (x: Double, y: Double) = at; if !first { to.x += pace.x * dt; to.y += pace.y * dt }
        var far: Double = 230 * pt * Swift.max(1, Swift.min(2.5, age * 2)); if !first { let more: Double = gone > 0.1 ? Swift.min(220, gone * 420) : 0; far = (16 + more) * pt + hypot(pace.x, pace.y) * dt * 0.7 }
        let b = g.best(p, w, h, stride, to.x + g.dx, to.y + g.dy, far: far, pt), here = b.cost < g.stand - (first ? 0.3 : 0.1)
        if !here { if !first, gone < 0.7 { at = (Swift.max(Double(box.x0), Swift.min(Double(box.x1), to.x)), Swift.max(Double(box.y0), Swift.min(Double(box.y1), to.y))); let k = gone * 1000 < 200 ? 1.0 : exp(-dt / 200); pace = (pace.x * k, pace.y * k); return gone < 0.25 }; return false }
        let nx: Double = b.x - g.dx, ny: Double = b.y - g.dy; if !first, dt >= 4 { let vx: Double = (nx - at.x) / dt, vy: Double = (ny - at.y) / dt; pace.x += (vx - pace.x) * 0.5; pace.y += (vy - pace.y) * 0.5 }
        if hypot(nx - at.x, ny - at.y) > 1.5 * pt { movedAt = now; moved = true }; at = (nx, ny); seenAt = now; first = false; return true
    }
    /// One picture more: where the thing is now. False: it is not to be seen; for a moment it is taken to go on as it went.
    func next(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, _ shown: UInt64, _ pt: Double, _ now: Date) -> Bool {
        let dt = wasAt > 0 && shown > wasAt ? Swift.max(8, Swift.min(200, Double(shown - wasAt) * Reflex.tick)) : 0; /* no screen is faster than 8 ms */ wasAt = shown; let gone = now.timeIntervalSince(seenAt)
        if let g = whole { return more(g, p, w, h, stride, dt, gone, pt, now) }
        // The first look may be for a thing that has gone on since the picture the AI saw.
        if first {
            let far = 260 * pt * Swift.max(1, Swift.min(2.5, age)), b = best(p, w, h, stride, at.x, at.y, far: far, pull: stands * 0.12 / far); if b.off > Swift.max(20, stands * 0.75) { return false }
            // Among several that look alike it is the one whose middle is the same; of those the nearest.
            let mine = alike(p, w, h, stride, b.x, b.y, far: 1, worst: 999, known: [(b.x, b.y)]).first ?? (b.x, b.y, b.off), more = contrast < 5 ? [] : alike(p, w, h, stride, at.x, at.y, far: far, worst: Swift.max(b.off * 1.5, stands * 0.35), known: [])
            let c = ([mine] + more).map { q in (q, odd(p, w, h, stride, q.x, q.y) + 0.15 * hypot(q.x - at.x, q.y - at.y) / far) }.min { $0.1 < $1.1 }!.0; if hypot(c.x - at.x, c.y - at.y) > 1.5 * pt { movedAt = now; moved = true }; at = (c.x, c.y); seenAt = now; measure(p, w, h, stride); first = false
            others = alike(p, w, h, stride, at.x, at.y, far: 900 * pt, worst: stands * 0.35, known: []).filter { hypot($0.x - at.x, $0.y - at.y) > reach * 0.5 }.map { Like(at: ($0.x, $0.y), odd: odd(p, w, h, stride, $0.x, $0.y)) }; own = odd(p, w, h, stride, c.x, c.y); return true
        }
        let slow = { (missed: Double) in missed < 200 ? 1.0 : exp(-dt / 200) }, on = { (l: Like) in (x: l.at.x + l.pace.x * dt, y: l.at.y + l.pace.y * dt) }, worst = Swift.max(12, stands * 0.6), all = [Like(at: at, pace: pace, missed: gone * 1000, seen: 99, odd: own)] + others, to = all.map(on)
        let near = best(p, w, h, stride, to[0].x, to[0].y, far: 26 * pt + hypot(pace.x, pace.y) * dt, pull: stands * 0.35 / (26 * pt + hypot(pace.x, pace.y) * dt))
        let seen = alike(p, w, h, stride, to[0].x, to[0].y, far: Swift.max(300, Swift.min(900, reach / pt * 20)) * pt, worst: worst, known: near.off <= worst ? [(near.x, near.y)] : [])
        // Who is who: together they go as little out of their ways as can be. One that is nowhere is covered by another, or has gone.
        let far = all.map { 70 * pt + (hypot($0.pace.x, $0.pace.y) + 2.2 * pt) * dt + Swift.min(500, $0.missed * 0.8) * pt }, miss = all.map { l in l.seen < 3 ? 0 : l.missed > 120 ? 40 * pt : 40 * pt + 2.4 * pt * dt }, hid = to.indices.map { i in to.indices.contains { $0 != i && miss[$0] > 0 && hypot(to[$0].x - to[i].x, to[$0].y - to[i].y) < reach * 1.7 } }, odds = seen.map { odd(p, w, h, stride, $0.x, $0.y) }, who = Track.whose(to, far, miss, seen, hid, odds, all.map { $0.odd }, 130 * pt); if seen.contains(where: { let d = hypot($0.x - to[0].x, $0.y - to[0].y); return d > reach * 1.2 && d < Swift.max(reach * 1.7, 110 * pt) }) { hidAt = now }; /* near enough to cover it, also when only its middle is looked at */ let lately1 = now.timeIntervalSince(hidAt) < 2.5
        var mine: (x: Double, y: Double, off: Double)? = nil
        for (i, c) in who.enumerated() {
            if i == 0 { if c >= 0 { mine = seen[c] }; continue }; var o = others[i - 1]
            if c >= 0 { let q = seen[c], clear = Swift.max(0.03, 1 - q.off / (stands * 0.35)) * (hid[i] && q.off > stands * 0.05 ? 0.4 : 1), nx = to[i].x + (q.x - to[i].x) * (0.3 + 0.7 * clear), ny = to[i].y + (q.y - to[i].y) * (0.3 + 0.7 * clear); if dt >= 4 { let k = 0.9 * clear; o.pace = (o.pace.x * (1 - k) + (nx - o.at.x) / dt * k, o.pace.y * (1 - k) + (ny - o.at.y) / dt * k) }; o.at = (nx, ny); o.missed = 0; o.seen += 1; if !hid[i] { o.odd += (odds[c] - o.odd) * 0.15 } } else { o.at = to[i]; let k = slow(o.missed); o.pace = (o.pace.x * k, o.pace.y * k); o.missed += Swift.max(dt, 1) }
            others[i - 1] = o
        }
        others.removeAll { $0.missed > ($0.seen < 3 ? 60 : 600) }; for (c, q) in seen.enumerated() where !who.contains(c) && q.off <= stands * 0.35 && others.count < 11 && (mine != nil || gone < 0.1) && !others.contains(where: { hypot($0.at.x - q.x, $0.at.y - q.y) < reach * 0.5 }) { others.append(Like(at: (q.x, q.y), odd: odds[c])) }
        let covered = mine == nil && gone < 0.7 && seen.contains { hypot($0.x - to[0].x, $0.y - to[0].y) < reach * 0.8 }
        guard let b = mine else { if gone < 0.7 { at = (Swift.max(Double(box.x0), Swift.min(Double(box.x1), to[0].x)), Swift.max(Double(box.y0), Swift.min(Double(box.y1), to[0].y))); let k = slow(gone * 1000); pace = (pace.x * k, pace.y * k) }; return covered }
        // Half covered, or among its like: the look says less about the place, so the way it went counts more.
        let clear = Swift.max(0.0, 1 - b.off / (stands * 0.35)) * (hid[0] && b.off > stands * 0.05 ? 0.4 : 1), t = gone > 0.1 ? 1.0 : 0.3 + 0.7 * clear, nx = to[0].x + (b.x - to[0].x) * t, ny = to[0].y + (b.y - to[0].y) * t, dx = nx - at.x, dy = ny - at.y
        if dt >= 4 { let k = gone > 0.25 ? 0.5 : 0.9 * Swift.max(0.03, clear); pace = (pace.x * (1 - k) + dx / dt * k, pace.y * (1 - k) + dy / dt * k) }
        if hypot(dx, dy) > 1.5 * pt { movedAt = now; moved = true }; at = (nx, ny); seenAt = now; let strange = odds[who[0]]; if strange - own < 0.12 { if !hid[0] { own += (strange - own) * 0.15 }; odder = 0 } else { odder += dt; if odder > 2500 { own = strange; odder = 0 } } // it turns, little by little; a leap is another one, or it is changed for good
        // Another one has been taken for it, while it was covered: as soon as one is to be seen again that looks as this one did all the time, it is that one.
        if lately1, strange - own > 0.25, let n = odds.indices.filter({ odds[$0] - own < 0.12 }).min(by: { odds[$0] < odds[$1] }) { let q = seen[n]; wrong += dt; if wrong > 120 { if let i = others.firstIndex(where: { hypot($0.at.x - q.x, $0.at.y - q.y) < reach * 0.8 }) { let was = pace; pace = others[i].pace; others[i] = Like(at: at, pace: was, seen: 9, odd: strange) } else { pace = (0, 0) }; at = (q.x, q.y); wrong = 0; return true } } else { wrong = 0 }
        if b.off < stands * 0.2 { let s = Track.sample(p, w, h, stride, b.x, b.y, reach); for i in 0..<look.count { lately[i] += (Double(s[i]) - lately[i]) / 8; look[i] = Int32((lately[i] + 2 * pick[i]) / 3) } } // it turns, or gets another light
        return true
    }
    /// Which of the places seen belongs to whom, or -1. Everybody has one place, nobody goes further than `far` from where they were going; the squares of the ways are added, so that two that pass each other are not swapped. One that has only just come up (`miss` 0) gets what the others leave. Things that differ a little (a letter, a number on them) are told apart by that too: `odd` is how much the middle of each has differed from that of the thing, `odds` how much each place does, `weight` makes a way of it. The first one, the thing itself, is the last to go without; whoever goes by another one (`hid`) is most likely behind it.
    static func whose(_ to: [(x: Double, y: Double)], _ far: [Double], _ miss: [Double], _ seen: [(x: Double, y: Double, off: Double)], _ hid: [Bool], _ odds: [Double], _ odd: [Double], _ weight: Double) -> [Int] {
        var best = [Int](repeating: -1, count: to.count), cost = Double.infinity, taken = [Bool](repeating: false, count: seen.count), now = best, left = 20000
        // Written out step by step: older compilers give up on it as one expression.
        typealias Way = (c: Int, d: Double)
        func near(_ i: Int) -> [Way] {
            var all: [Way] = []; let reach: Double = far[i] * far[i]
            for c in seen.indices { let dx: Double = seen[c].x - to[i].x, dy: Double = seen[c].y - to[i].y; let d: Double = dx * dx + dy * dy, look: Double = (odds[c] - odd[i]) * weight; if d <= reach { all.append((c: c, d: d + look * look)) } }
            all.sort { (a: Way, b: Way) -> Bool in a.d < b.d }; return Array(all.prefix(4))
        }
        let ways: [[Way]] = to.indices.map(near)
        func go(_ i: Int, _ sum: Double) {
            left -= 1; if sum >= cost || left < 0 { return }; if i == to.count { cost = sum; best = now; return }; if miss[i] == 0 { go(i + 1, sum); return }
            for w in ways[i] where !taken[w.c] { taken[w.c] = true; now[i] = w.c; go(i + 1, sum + w.d); taken[w.c] = false; now[i] = -1 }
            go(i + 1, sum + miss[i] * miss[i] * (i == 0 ? 2 : 1) * (hid[i] ? 0.2 : 1))
        }
        go(0, 0); for i in to.indices where miss[i] == 0 { if let w = ways[i].first(where: { w in !best.contains(w.c) }) { best[i] = w.c } }; return best
    }
    var aim: Aim? = nil // the window its moves go to, beside the person
    /// So many points the pointer may be ahead of what was seen: as far as the thing reaches, so that a speed or a delay that is wrong for one picture does not take it off the thing.
    var lead: Double { reach * watch.pointsW / Double(Swift.max(1, watch.width)) }
    func again(hold: Bool, click: Bool, pid: pid_t, until: Date) -> Track { let t = Track(look: look, reach: reach, at: at, box: box, hold: hold, click: click, pid: pid, until: until); t.pace = pace; t.seenAt = seenAt; t.pick = pick; t.lately = lately; t.first = first; t.wasAt = wasAt; t.stands = stands; t.others = others; t.own = own; t.fine = fine; t.fineReach = fineReach; t.contrast = contrast; t.grain = grain; t.hidAt = hidAt; return t }
}
/// The whole screen as it was a moment ago, when that was the picture the AI was last asked with.
var pastGiven: (bgra: [UInt8], w: Int, h: Int, at: Date)? = nil
final class Follow {
    let lock = NSLock(), hand = DispatchQueue(label: "swoopdive.follow", qos: .userInteractive)
    private var now1: Track? = nil, kept: [String: Track] = [:]
    private(set) var on = false; private func count() { on = now1 != nil || !kept.isEmpty } // under the lock
    var mine = false // the last rule that was begun is this one
    var began = Date(), down = false, why = "", done = 0, spots: [[Int]] = [], posted = CGPoint.zero, lags: [Double] = []
    private var glances: [(id: Int, small: [UInt8], w: Int, h: Int)] = [], rest: (x: Double, y: Double, small: [UInt8], since: Date)? = nil
    /// Every third point of a picture, as grey: enough to tell whether something else stands at a place.
    static func small(_ p: [UInt8], _ w: Int, _ h: Int) -> ([UInt8], Int, Int) {
        let a = w / 3, b = h / 3; var out = [UInt8](repeating: 0, count: a * b)
        p.withUnsafeBufferPointer { s in for y in 0..<b { for x in 0..<a { let i = (y * 3 * w + x * 3) * 4; out[y * a + x] = UInt8((Int(s[i]) + 2 * Int(s[i + 1]) + Int(s[i + 2])) / 4) } } }
        return (out, a, b)
    }
    func glanced(_ id: Int, _ p: [UInt8], _ w: Int, _ h: Int) { if glances.last?.id == id { return }; let s = Follow.small(p, w, h); lock.lock(); glances.append((id, s.0, s.1, s.2)); if glances.count > 14 { glances.removeFirst() }; lock.unlock() }
    /// How much the surroundings of a place differ between two such pictures: 0 to 255.
    static func unlike(_ a: [UInt8], _ b: [UInt8], _ w: Int, _ h: Int, _ x: Double, _ y: Double, _ r: Int) -> Double {
        if a.count != b.count || a.count != w * h { return 255 }; var s = 0, n = 0; let cx = Int(x / 3), cy = Int(y / 3)
        for j in Swift.max(0, cy - r)...Swift.max(0, Swift.min(h - 1, cy + r)) { for i in Swift.max(0, cx - r)...Swift.max(0, Swift.min(w - 1, cx + r)) { s += abs(Int(a[j * w + i]) - Int(b[j * w + i])); n += 1 } }
        return n > 0 ? Double(s) / Double(n) : 255
    }
    /// Something was seen at a place in the picture `was`, and what closes over it is to be followed: has it closed, and has it come to rest?
    func closed(_ was: Int, _ p: [UInt8], _ w: Int, _ h: Int, _ x: Double, _ y: Double, _ kx: Double) -> Bool {
        let s = Follow.small(p, w, h), r = Swift.max(4, Int(16 * kx / 3)), now = Date(); lock.lock(); defer { lock.unlock() }
        let same = rest != nil && abs(rest!.x - x) < 1 && abs(rest!.y - y) < 1 && Follow.unlike(rest!.small, s.0, s.1, s.2, x, y, r) < 3; if !same { rest = (x, y, s.0, now) }
        let then = glances.last { $0.id == was }; let other = then == nil || Follow.unlike(then!.small, s.0, s.1, s.2, x, y, r) > 7; if same, other, now.timeIntervalSince(rest!.since) >= 0.1 { rest = nil; return true }; return false
    }
    private var grip: Grip? = nil // begun and put away on the main thread

    /// The pointer lets go. `all`: nothing is watched any more either.
    func end(_ reason: String, all: Bool = false) { lock.lock(); let was1 = now1, was = was1 != nil, d = down; now1 = nil; down = false; if all { kept = [:] }; count(); if was { why = reason }; let idle = kept.isEmpty, p = posted; lock.unlock(); if d { lift(was1, p) }; if (was || all) && idle && !reflex.on { reflex.speed(false) } }
    /// The button comes up where it is held: beside the person in the window it went down in, and nowhere when that is not known.
    private func lift(_ t: Track?, _ p: CGPoint) { acting.lock(); let a = aimed, k = targetPid; targetPid = nil; aimed = beside ? t?.aim?.to : nil; grip?.before(); if !beside || aimed != nil { postMouse(.leftMouseUp, p, .left, clicks: 1) }; pressedAt = nil; aimed = a; targetPid = k; acting.unlock() }
    private func tidy() { if let g = grip { if g.taken { g.letGo() }; if !g.on { g.open(); lock.lock(); let over = now1 == nil; lock.unlock(); if over { grip = nil } } } }
    /// One picture of the stream, on its way in.
    func see(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, shown: UInt64) {
        guard lock.try() else { return }; defer { lock.unlock() }; let pt = Double(w) / Swift.max(1, watch.pointsW), now = Date()
        for (id, t) in kept { if now > t.until { kept[id] = nil; count() } else { _ = t.next(p, w, h, stride, shown, pt, now) } }
        guard let t = now1 else { if kept.isEmpty { hand.async { if !reflex.on, !self.on { reflex.speed(false) } } }; return }
        if now > t.until { finish("time"); return }
        let there = t.next(p, w, h, stride, shown, pt, now); if there { t.trail.append((at: now, x: t.at.x, y: t.at.y)); if t.trail.count > 400 { t.trail.removeFirst(100) } }
        if !there {
            guard let u = t.under(now), u.x >= Double(t.box.x0), u.x <= Double(t.box.x1), u.y >= Double(t.box.y0), u.y <= Double(t.box.y1) else { if now.timeIntervalSince(t.seenAt) > 3 { finish("it was lost") }; return }
            t.at = (u.x, u.y); t.pace = (u.vx, u.vy) // covered: the pointer goes on with it
        }
        let v = (x: t.pace.x / pt, y: t.pace.y / pt), seen = CGPoint(x: watch.originX + t.at.x / pt, y: watch.originY + t.at.y / pt)
        hand.async { [self] in go(t, seen, v, shown) }
    }
    private func finish(_ reason: String) { hand.async { [self] in end(reason) } }
    func go(_ t: Track, _ seen: CGPoint, _ v: (x: Double, y: Double), _ shown: UInt64) {
        lock.lock(); let still = now1 === t, isDown = down; lock.unlock(); if !still { return }
        if elsewhere(t.pid) { end("another app came to the front"); return }
        let now = mach_absolute_time(), since = now > shown ? Double(now - shown) * Reflex.tick : 0, fast = hypot(v.x, v.y), ahead = fast > 0.02 ? Swift.min(since + 18, t.lead / fast) : 0; var to = CGPoint(x: (seen.x + v.x * ahead).rounded(), y: (seen.y + v.y * ahead).rounded())
        acting.lock(); defer { aimed = nil; acting.unlock() }; targetPid = nil; aimed = nil; if !beside, t.hold { let asks = Asker.stops(to); if !asks.isEmpty { end(asks); return } }; if beside { var no = aimOwn(to, t.pid, &t.aim, keep: 0.1); if !no.isEmpty { to = CGPoint(x: seen.x.rounded(), y: seen.y.rounded()); no = aimOwn(to, t.pid, &t.aim) }; if !no.isEmpty { end(no); return }; if let g = grip, g.taken { g.letGo() } }
        if t.hold && !isDown { postMouse(.mouseMoved, to, .left); sleepMs(3); postMouse(.leftMouseDown, to, .left, clicks: 1); lock.lock(); down = true; done = 1; lock.unlock() } else if hypot(to.x - posted.x, to.y - posted.y) >= 1 { postMouse(isDown ? .leftMouseDragged : .mouseMoved, to, .left) }
        lock.lock(); posted = to; lags.append(since); if lags.count > 200 { lags.removeFirst() }; spots.append([Int(to.x), Int(to.y), Int(Date().timeIntervalSince(began) * 1000)]); if spots.count > 60 { spots.removeFirst(20) }; let over = now1 !== t && now1 == nil, d = down; if over { down = false }; lock.unlock(); if over && d { lift(t, to) }
    }
    func start(_ req: [String: Any]) throws -> [String: Any] {
        let wants = Date().addingTimeInterval(Swift.max(0.2, Swift.min(120, num(req["ms"], 10000) / 1000))), hold = (req["hold"] as? Bool) == true, click = (req["click"] as? Bool) == true, pid = pid_t(Int(num(req["pid"], 0)))
        watch.lock.lock(); let w = watch.width, h = watch.height, pw = watch.pointsW, ph = watch.pointsH, ox = watch.originX, oy = watch.originY, now = watch.bgra; let asked = Int(num(req["frame"], -1)); let old = watch.given.last { $0.id == asked }, late = Swift.max(0, Swift.min(0.06, -watch.keptAt.timeIntervalSinceNow)); watch.lock.unlock()
        guard w > 0, h > 0, pw > 0, now.count == w * h * 4 else { throw bad("no_frame", "no frame yet") }
        var t: Track; let use = text(req["use"]), keep = text(req["keep"])
        lock.lock(); let known = use.isEmpty ? nil : kept[use]?.again(hold: hold, click: click, pid: pid, until: wants); lock.unlock()
        if let k = known { t = k } else {
            if !use.isEmpty { throw bad("no_thing", "that thing is not watched any more") }
            // Asked for once more while it goes on: nothing is begun anew when it is the same thing, held the same way.
            if let g = req["same"] as? Bool, g { lock.lock(); defer { lock.unlock() }; if !text(req["name"]).isEmpty { guard let t = now1, t.whole?.name == text(req["name"]), t.hold == hold, t.click == click else { return ["ok": true, "same": false] }; t.until = wants; return ["ok": true, "same": true] }; guard let t = now1, let o = old, t.hold == hold, t.click == click, t.was((num(req["x"]) - ox) * Double(w) / pw, (num(req["y"]) - oy) * Double(h) / ph, o.at) else { return ["ok": true, "same": false] }; t.until = wants; return ["ok": true, "same": true] }
            let kx = Double(w) / pw, ky = Double(h) / ph; let named = text(req["name"]), byWords = named.isEmpty ? nil : try bearer(named, now, w, h, req, ox, oy, kx, ky); let x = byWords?.0 ?? (num(req["x"]) - ox) * kx, y = byWords?.1 ?? (num(req["y"]) - oy) * ky; guard x >= 0, y >= 0, x < Double(w), y < Double(h) else { throw bad("no_thing", "that point is not in the picture") }
            if req["was"] != nil, !closed(Int(num(req["was"])), now, w, h, x, y, kx) { throw bad("moves", "it has not come to rest yet") }
            var box = (x0: 0, y0: 0, x1: w - 1, y1: h - 1); if let r = req["area"] as? [String: Any], num(r["w"]) >= 20, num(r["h"]) >= 20 { box = (Swift.max(0, Int((num(r["x"]) - ox) * kx)), Swift.max(0, Int((num(r["y"]) - oy) * ky)), Swift.min(w - 1, Int((num(r["x"]) + num(r["w"]) - ox) * kx)), Swift.min(h - 1, Int((num(r["y"]) + num(r["h"]) - oy) * ky))) }
            var from = byWords == nil && old != nil && old!.w == w && old!.h == h ? old!.bgra : now, since = byWords == nil ? old?.at : Date()
            // The AI may have aimed at the picture of a moment before, when nothing is at that place in the one that it was asked with.
            if byWords == nil, let then = pastGiven, then.w == w, then.h == h, Date().timeIntervalSince(then.at) < 20, from.withUnsafeBufferPointer({ Follow.plain($0.baseAddress!, w, h, x, y, kx) }), !then.bgra.withUnsafeBufferPointer({ Follow.plain($0.baseAddress!, w, h, x, y, kx) }) { from = then.bgra; since = then.at }
            var (look, reach, at) = from.withUnsafeBufferPointer { Track.picked($0.baseAddress!, w, h, x, y, box, kx) }; if byWords != nil { at = (x, y) }
            t = Track(look: look, reach: reach, at: at, box: box, hold: hold, click: click, pid: pid, until: wants); if let o = since { t.age = -o.timeIntervalSinceNow }
            if let b = byWords { var g = from.withUnsafeBufferPointer { Track.Whole($0.baseAddress!, w, h, w * 4, b.2, at: (b.0, b.1), kx) }; g.name = named; t.whole = g; t.reach = Swift.max(20 * kx, Swift.min(g.wide, g.high)); t.age = 0.2 }
            else if hold { from.withUnsafeBufferPointer { if let c = Track.card($0.baseAddress!, w, h, (x, y), box, kx) { t.whole = c.0; t.at = c.1; t.reach = Swift.max(20 * kx, Swift.min(c.0.wide, c.0.high)) } } }
            from.withUnsafeBufferPointer { t.learn($0.baseAddress!, w, h, w * 4, kx) }; if t.whole == nil, t.contrast < 2, reach <= 20 * kx { throw bad("no_thing", "there is nothing at that place in the picture but one plain color: give the place of the thing itself, as the last screen has it") }
        }
        if !keep.isEmpty { lock.lock(); if kept.count < 12 || kept[keep] != nil { kept[keep] = t }; count(); lock.unlock() } else {
            end("another one began"); if let g = grip { g.open(); grip = nil }
            if beside { let p = CGPoint(x: ox + t.at.x * pw / Double(w), y: oy + t.at.y * ph / Double(h)), no = aimOwn(p, pid, &t.aim); if !no.isEmpty { throw bad("beside", no) }; if hold { grip = Grip(!arrow.asks(t.aim!.pid) && showsPages(t.aim!.pid)) } }
            lock.lock(); began = Date(); why = ""; done = 0; spots = []; posted = .zero; lags = []; mine = true; now1 = t; count(); lock.unlock()
        }
        reflex.speed(true); if known == nil || keep.isEmpty { now.withUnsafeBufferPointer { b in see(b.baseAddress!, w, h, w * 4, shown: mach_absolute_time() - UInt64(late * 1000 / Reflex.tick)) } } // a still screen sends no new picture
        return ["ok": true, "kind": "follow", "reach": Int(t.reach * pw / Double(w))]
    }
    /// Does this part of the picture look other in the later one?
    static func other(_ a: [UInt8], _ b: [UInt8], _ w: Int, _ h: Int, _ r: CGRect) -> Bool {
        var n = 0, d = 0; let x0 = Swift.max(0, Int(r.minX)), x1 = Swift.min(w, Int(r.maxX)), y0 = Swift.max(0, Int(r.minY)), y1 = Swift.min(h, Int(r.maxY)); var y = y0
        while y < y1 { var x = x0; while x < x1 { let q = (y * w + x) * 4; n += 1; if abs(Int(a[q]) - Int(b[q])) + abs(Int(a[q + 1]) - Int(b[q + 1])) + abs(Int(a[q + 2]) - Int(b[q + 2])) > 90 { d += 1 }; x += 2 }; y += 2 }
        return n > 0 && d * 100 >= n * 4
    }
    static func plain(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ x: Double, _ y: Double, _ kx: Double) -> Bool { let s = Track.sample(p, w, h, w * 4, x, y, 20 * kx); var lo = [Int32](repeating: 255, count: 3), hi = [Int32](repeating: 0, count: 3); for (i, v) in s.enumerated() { lo[i % 3] = Swift.min(lo[i % 3], v); hi[i % 3] = Swift.max(hi[i % 3], v) }; return (0..<3).allSatisfy { hi[$0] - lo[$0] < 40 } }
    /// The thing that these words stand on: the middle of it, and its box. The words alone are preferred to a sentence that has them in it.
    private func bearer(_ name: String, _ px: [UInt8], _ w: Int, _ h: Int, _ req: [String: Any], _ ox: Double, _ oy: Double, _ kx: Double, _ ky: Double) throws -> (Double, Double, (x0: Double, y0: Double, x1: Double, y1: Double)) {
        guard let data = CGDataProvider(data: Data(px) as CFData), let img = CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue), provider: data, decode: nil, shouldInterpolate: false, intent: .defaultIntent) else { throw bad("no_frame", "no frame yet") }
        var part = CGRect(x: 0, y: 0, width: w, height: h); if let r = req["area"] as? [String: Any], num(r["w"]) >= 20, num(r["h"]) >= 20 { part = part.intersection(CGRect(x: (num(r["x"]) - ox) * kx, y: (num(r["y"]) - oy) * ky, width: num(r["w"]) * kx, height: num(r["h"]) * ky).integral) }
        let letters = { (s: String) in s.filter { $0.isLetter || $0.isNumber }.count }; var own: [(r: CGRect, whole: Bool)] = []
        for quick in readerReady ? [false] : [true] {
            own = try readPart(img, part, find: name, quick: quick).compactMap { l in guard let at = wordsRange(l.word.string, name) else { return nil }; let b = (try? l.word.boundingBox(for: at))??.boundingBox; return (b.map { CGRect(x: l.part.minX + $0.minX * l.part.width, y: l.part.minY + (1 - $0.maxY) * l.part.height, width: $0.width * l.part.width, height: $0.height * l.part.height) } ?? l.box, letters(l.word.string) == letters(name)) }
            if !own.isEmpty { break }
        }
        if !readerReady { loadReader() }; let alone = own.filter { $0.whole }; var all = alone.isEmpty ? own : alone
        // The same words in several places, a heading and the thing itself: meant is the one that moves, for only that has to be followed.
        if all.count > 1 { watch.lock.lock(); let later = watch.width == w && watch.height == h ? watch.bgra : []; watch.lock.unlock(); if later.count == px.count { let moves = all.filter { Follow.other(px, later, w, h, $0.r) }; if moves.count == 1 { all = moves } } }
        guard let one = all.first else { throw bad("no_name", "these words are not on the screen now") }; if all.count > 1 { throw bad("many", "these words stand on the screen \(all.count) times") }
        let words = (x0: Double(one.r.minX), y0: Double(one.r.minY), x1: Double(one.r.maxX), y1: Double(one.r.maxY)), box = (x0: Int(part.minX), y0: Int(part.minY), x1: Int(part.maxX) - 1, y1: Int(part.maxY) - 1)
        let b = px.withUnsafeBufferPointer { Track.holder($0.baseAddress!, w, h, words, box, kx) } ?? (words.x0 - 6 * kx, words.y0 - 6 * kx, words.x1 + 6 * kx, words.y1 + 6 * kx); if num(req["dx"]) != 0 || num(req["dy"]) != 0 { return ((words.x0 + words.x1) / 2 + num(req["dx"]) * kx, (words.y0 + words.y1) / 2 + num(req["dy"]) * ky, (b.0, b.1, b.2, b.3)) }; return ((b.0 + b.2) / 2, (b.1 + b.3) / 2, (b.0, b.1, b.2, b.3))
    }
    func later(_ s: Double) { lock.lock(); now1?.movedAt.addTimeInterval(-s); lock.unlock(); watch.lock.lock(); watch.lastChangeAt.addTimeInterval(-s); watch.lock.unlock() }
    /// The thing has come to rest, and so has everything else: also when no new picture comes, because nothing moves.
    private func rests(_ t: Track) -> Bool { t.click && !t.first && Date().timeIntervalSince(t.movedAt) > (t.moved ? 0.6 : 2.5) && Date().timeIntervalSince(watch.lastChangeAt) > 0.35 }
    func status() -> [String: Any] {
        lock.lock(); let t = now1; let still = t != nil && rests(t!); if still { now1 = nil; count(); why = "done" }; lock.unlock()
        if let t = t, still { let to = CGPoint(x: (watch.originX + t.at.x * watch.pointsW / Double(Swift.max(1, watch.width))).rounded(), y: (watch.originY + t.at.y * watch.pointsH / Double(Swift.max(1, watch.height))).rounded())
            acting.lock(); targetPid = nil; aimed = nil; var no = elsewhere(t.pid) ? "another app came to the front" : ""; if no.isEmpty { no = beside ? aimOwn(to, t.pid, &t.aim) : Asker.stops(to) }; if no.isEmpty { quickClick(to); arrow.back() }; aimed = nil; acting.unlock(); lock.lock(); if no.isEmpty { done = 1 } else { why = no }; posted = to; spots.append([Int(to.x), Int(to.y), Int(Date().timeIntervalSince(began) * 1000)]); let idle = kept.isEmpty; lock.unlock(); if idle { reflex.speed(false) } }
        else if let t = t, Date() > t.until { end("time") }
        tidy()
        lock.lock(); defer { lock.unlock() }; let l = lags.sorted(); return ["ok": true, "on": now1 != nil, "done": done, "why": why, "follows": true, "lagMs": l.isEmpty ? 0 : Int(l[l.count / 2].rounded()), "lagMax": Int((l.last ?? 0).rounded()), "spots": Array(spots.suffix(8)), "lostMs": now1 == nil ? 0 : Int(Date().timeIntervalSince(now1!.seenAt) * 1000)]
    }
}
let follow = Follow()

// MARK: - Several places at once
//
// `spots_set`: a place is watched for as long as the job goes on, and each time something else comes to stand there (or a wanted color), one plain
// key or one click is done at once, within the next picture. Many places can be watched at the same time, beside everything else. The place is ready
// again when it looks as before, or when the new look has stayed for a while.
//
// `again`: the place itself is clicked over and over, as fast as it can be done: once now, and each time it has its ready look again (a button that is
// grey for a moment after each press). A look in which a click changes nothing is not the ready one. `name`: only while the same thing stands there.
// `spots_hold`: no such click for so many ms, or (`until: "back"`) until the place has been another one for a moment and is back.
final class Spots {
    final class Rule { let x: Int, y: Int, want: (Int, Int, Int)?; var combo: String, wide = 0.0, line = false, part: (x0: Int, y0: Int, x1: Int, y1: Int)? = nil, amounts: [(n: Int, at: Date)] = [], leap: (from: Int, to: Int, at: Date, twice: Bool)? = nil, calm = 0, struck = "", streaks: [[Streak]] = [[], []]; let click: CGPoint?, pid: pid_t, never: NSRegularExpression?; var base: (Int, Int, Int)? = nil, out = false, since = Date(), left: Int, aim: Aim? = nil
        var again = false, name = "", looks: [(c: (Int, Int, Int), yes: Int, no: Int)] = [], hit = -1, judged = true, at = -1, came = Date(), gone: Date? = nil, usual = 0.0, till = Date.distantPast, rests = false, turn: [String] = [], went = 0, note = false, noted = false, last = Date.distantPast
        init(x: Int, y: Int, want: (Int, Int, Int)?, combo: String, click: CGPoint?, pid: pid_t, never: NSRegularExpression?, left: Int) { self.x = x; self.y = y; self.want = want; self.combo = combo; self.click = click; self.pid = pid; self.never = never; self.left = left } }
    let lock = NSLock(), hand = DispatchQueue(label: "swoopdive.spots", qos: .userInteractive)
    private(set) var on = false
    private var rules: [String: Rule] = [:], done: [[String: Any]] = [], count = 0, lags: [Double] = []
    func clear(_ id: String = "") { lock.lock(); if id.isEmpty { rules = [:] } else { rules[id] = nil }; on = !rules.isEmpty; let idle = !on; lock.unlock(); if idle, !reflex.on { reflex.speed(false) } }
    /// Does this look call for the deed? Changes what the rule remembers.
    static func calls(_ r: Rule, _ c: (Int, Int, Int), _ now: Date) -> Bool {
        if r.again { return ready(r, c, now) }
        if let w = r.want { let there = Reflex.off(c, w) <= 130 || (r.wide > 0 && shade(c, w, r.wide)); if !there { r.out = false; r.base = c; return false }; if r.out { return false }; r.out = true; return r.base != nil && !flicker(r, now) }
        guard let b = r.base else { r.base = c; return false }; let d = Reflex.off(c, b)
        if d <= 40 { r.out = false; return false }; if d <= 60 { return false }
        if r.out { if now.timeIntervalSince(r.since) > 1.5 { r.base = c; r.out = false }; return false }
        r.out = true; r.since = now; return !flicker(r, now)
    }
    /// The same color, only lighter: its hue lies near the one that was named, and it is not darker than that.
    static func shade(_ c: (Int, Int, Int), _ w: (Int, Int, Int), _ wide: Double) -> Bool {
        func hue(_ p: (Int, Int, Int)) -> (Double, Int, Int) {
            let most = Swift.max(p.0, p.1, p.2), d = most - Swift.min(p.0, p.1, p.2); if d == 0 { return (0, 0, most) }; let k = Double(d)
            let h = most == p.0 ? Double(p.1 - p.2) / k : most == p.1 ? Double(p.2 - p.0) / k + 2 : Double(p.0 - p.1) / k + 4
            return ((h < 0 ? h + 6 : h) * 60, d, most)
        }
        let a = hue(c), b = hue(w), off = abs(a.0 - b.0); return a.1 >= 40 && a.2 >= b.2 - 40 && Swift.min(off, 360 - off) <= wide
    }
    /// How much of a part of the picture has the color: every second point, so that also a line two points thin is found.
    static func amount(_ r: Rule, _ p: UnsafePointer<UInt8>, _ stride: Int) -> Int {
        guard let b = r.part, let w = r.want else { return 0 }; var n = 0, y = b.y0
        while y < b.y1 { var i = y * stride + b.x0 * 4; for _ in Swift.stride(from: b.x0, to: b.x1, by: 2) { let c = (Int(p[i + 2]), Int(p[i + 1]), Int(p[i])); if Reflex.off(c, w) <= 90 || (r.wide > 0 && shade(c, w, r.wide)) { n += 1 }; i += 8 }; y += 2 }
        return n
    }
    /// Has something in that part turned to the color? Then much of it is there from one picture to the next (or the one after), and in the next few hundredths of a second hardly more comes. What moves in, or grows,
    /// comes little by little: that is something else.
    static func turned(_ r: Rule, _ p: UnsafePointer<UInt8>, _ stride: Int, _ now: Date) -> Bool {
        guard let b = r.part else { return false }; let n = amount(r, p, stride), least = Swift.max(10, Swift.min(60, (b.x1 - b.x0) * (b.y1 - b.y0) / 4 / 500))
        let old = r.amounts.last?.n; r.amounts.append((n, now)); while r.amounts.count > 40 || (r.amounts.count > 2 && now.timeIntervalSince(r.amounts[1].at) > 0.14) { r.amounts.removeFirst() }
        guard let was = old else { return false }
        if r.out { if n < r.calm + (r.hit - r.calm) / 2 { r.out = false; r.amounts = [(n, now)] }; return false }
        if let c = r.leap {
            let rise = c.to - c.from; if n < c.from + rise / 2 { r.leap = nil; return false }
            if !c.twice, now.timeIntervalSince(c.at) < 0.045, (n - c.to) * 5 > rise * 2 { r.leap = (c.from, n, now, true); return false }
            if now.timeIntervalSince(c.at) < 0.055 { return false }; r.leap = nil; if abs(n - c.to) * 5 > rise * 2 { return false }
            r.out = true; r.calm = c.from; r.hit = c.to; return !flicker(r, now)
        }
        var before = 0; for k in r.amounts.indices.dropFirst().dropLast() { before = Swift.max(before, abs(r.amounts[k].n - r.amounts[k - 1].n)) }
        if n - was >= least, before * 3 <= n - was { r.leap = (was, n, now, false) }; return false
    }
    struct Streak { var from: Double, last: Double, at: Date, fired = false }
    /// Does a thin line go over the place? It is far too thin to change what the place looks like as a whole. It is told from a line that always stands there, or that
    /// only glows, by its going on: each picture finds it a little further, and the deed is due as it gets to the place, also behind a line that stands there.
    static func crossed(_ r: Rule, _ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, _ now: Date) -> Bool {
        let half = 20; var hit = false
        for (d, down) in [true, false].enumerated() {
            let rows: [(Int, Int, Int)?] = (-half...half).map { o in
                var s = (0, 0, 0), n = 0
                for k in Swift.stride(from: -9, through: 9, by: 3) {
                    let x = r.x + (down ? k : o), y = r.y + (down ? o : k); if x < 0 || y < 0 || x >= w || y >= h { continue }
                    let q = y * stride + x * 4; s = (s.0 + Int(p[q + 2]), s.1 + Int(p[q + 1]), s.2 + Int(p[q])); n += 1
                }
                return n > 3 ? (s.0 / n, s.1 / n, s.2 / n) : nil
            }
            func thin(_ i: Int) -> Bool { guard i >= 4, i + 4 < rows.count, let c = rows[i], let a = rows[i - 4], let b = rows[i + 4] else { return false }; return Reflex.off(c, a) > 45 && Reflex.off(c, b) > 45 && Reflex.off(a, b) < 60 }
            var lines: [Double] = [], i = 0; while i < rows.count { if !thin(i) { i += 1; continue }; var j = i; while j + 1 < rows.count, thin(j + 1) { j += 1 }; lines.append(Double(i + j) / 2 - Double(half)); i = j + 1 }
            var old = r.streaks[d].filter { now.timeIntervalSince($0.at) < 0.13 }, new: [Streak] = []
            var pairs = [(Double, Int, Int)](); for (n, c) in lines.enumerated() { for (m, s) in old.enumerated() where abs(c - s.last) <= 21 { pairs.append((abs(c - s.last), n, m)) } }
            var left = Set(lines.indices), free = Set(old.indices)
            for (_, n, m) in pairs.sorted(by: { $0.0 < $1.0 }) where left.contains(n) && free.contains(m) {
                left.remove(n); free.remove(m); var s = old[m]; let c = lines[n]
                if !s.fired, abs(c - s.from) >= 3, (s.from < 0 && c >= 0) || (s.from > 0 && c <= 0) { s.fired = true; hit = true }
                s.last = c; s.at = now; new.append(s)
            }
            for n in left { new.append(Streak(from: lines[n], last: lines[n], at: now)) }; old = free.map { old[$0] }; r.streaks[d] = new + old
        }
        return hit && !flicker(r, now)
    }
    /// What goes out for a picture or two and is there again is still the same thing: a note that lights up as it is hit, a light that trembles.
    static func flicker(_ r: Rule, _ now: Date) -> Bool { now.timeIntervalSince(r.last) < 0.15 }
    /// What was noted, one after the other. After a longer pause, and once something of it has been pressed, a new row begins with the next one.
    static func noting(_ row: inout [String], _ read: inout Int, _ last: inout Date, _ key: String, _ now: Date) { if read > 0 || now.timeIntervalSince(last) > 2.5 { row = []; read = 0 }; if row.count < 400 { row.append(key) }; last = now }
    static func next(_ row: [String], _ read: inout Int) -> String { if read >= row.count { return "" }; read += 1; return row[read - 1] }
    func later(_ s: Double) { lock.lock(); for r in rules.values { r.last.addTimeInterval(-s) }; lock.unlock() }
    private var row: [String] = [], read = 0, noteAt = Date.distantPast
    /// Is the place that is clicked over and over ready for the next click? It learns that from what a click does: a look that is another one right after a
    /// click was the ready one; where nothing comes of the click it was not (a button that is grey for a while). Until one is proven every new look is tried once;
    /// a place without a name is tried less, for something else may have come up there.
    static func ready(_ r: Rule, _ c: (Int, Int, Int), _ now: Date) -> Bool {
        let past = r.hit < 0 ? 1e9 : now.timeIntervalSince(r.since); var i = r.looks.firstIndex { Reflex.off($0.c, c) <= 40 } ?? -1
        if i < 0 { if r.looks.count >= 12, let k = r.looks.indices.first(where: { $0 != r.hit && r.looks[$0].yes <= r.looks[$0].no }) { r.looks[k] = (c, 0, 0); i = k; r.at = -1 } else { r.looks.append((c, 0, 0)); i = r.looks.count - 1 } }
        if i != r.at { r.at = i; r.came = now }
        if r.hit >= 0, !r.judged { if i != r.hit { if past <= 0.4 { r.looks[r.hit].yes += 1 } else { r.looks[r.hit].no += 1 }; r.judged = true } else if past >= 0.5 { r.looks[r.hit].no += 1; r.judged = true } }
        var back = false
        if r.hit >= 0 { if i != r.hit { if r.gone == nil { r.gone = now } } else if let g = r.gone { let off = now.timeIntervalSince(g); r.gone = nil; back = true; if !r.rests { r.usual = Swift.max(r.usual, Swift.min(off, 10)) } else if off >= Swift.max(0.8, 2 * r.usual) { r.rests = false } } }
        if r.rests || now < r.till || past < 0.2 { return false }
        let l = r.looks[i], good = l.yes > l.no, best = r.looks.map { $0.yes - $0.no }.max() ?? 0, proven = best >= (r.name.isEmpty ? 1 : 2)
        let yes = good ? back || i != r.hit || past >= 0.7 : !proven ? (l.no == 0 && i != r.hit) || past >= 0.7 : l.yes + l.no == 0 && (best < 2 || !r.name.isEmpty) && now.timeIntervalSince(r.came) >= 2.5
        if !yes { return false }; r.hit = i; r.judged = false; r.since = now; r.gone = nil; return true
    }
    /// No click at the places that are clicked over and over: for so many ms (0: go on), or until such a place has been another one and is back.
    func hold(_ ms: Double, back: Bool) -> [String: Any] {
        lock.lock(); defer { lock.unlock() }; var n = 0
        for r in rules.values where r.again { n += 1; if back { r.rests = true } else { if ms <= 0 { r.rests = false }; r.till = ms > 0 ? Date().addingTimeInterval(ms / 1000) : .distantPast } }
        return ["ok": true, "held": n]
    }
    func see(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, shown: UInt64) {
        guard lock.try() else { return }; defer { lock.unlock() }; let now = Date()
        let ids = rules.filter { $0.value.left > 0 && $0.value.x < w && $0.value.y < h }.map { ($0.key, $0.value) }
        let (due, all) = Spots.due(ids.map { $0.1 }, p, w, h, stride, now); if all { flashes += 1 }
        for i in due { let (id, r) = ids[i]; r.left -= 1; if r.note { Spots.noting(&row, &read, &noteAt, r.combo, now) }; let key = r.noted ? Spots.next(row, &read) : ""; if r.noted { r.struck = key }; hand.async { [self] in go(id, r, shown, key) } }
    }
    /// Which of the places call for their deed in this picture, and whether the light of the whole was the reason that some do not.
    static func due(_ list: [Rule], _ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, _ now: Date) -> ([Int], Bool) {
        func any(_ i: Int) -> Bool { list[i].want == nil && !list[i].again }; let calm = list.indices.filter { any($0) && !list[$0].out }.count // where something stands already, no light can come
        // A key that was just pressed lights up what it has struck, often at the very place that is watched for it: that is its own light, and no new call.
        func own(_ i: Int) -> Bool { let r = list[i]; return r.click == nil && !r.note && !r.combo.isEmpty && list.contains { $0 !== r && $0.click == nil && !$0.note && ($0.noted ? $0.struck : $0.combo) == r.combo && now.timeIntervalSince($0.last) < 0.15 } }
        let called = list.indices.filter { i in (list[i].part != nil ? Spots.turned(list[i], p, stride, now) : list[i].line ? Spots.crossed(list[i], p, w, h, stride, now) : Spots.calls(list[i], Reflex.mean(p, w, h, stride, list[i].x, list[i].y, 4), now)) && !own(i) }
        let all = Spots.whole(called.filter(any).count, of: calm); let due = called.filter { !(all && any($0)) }; for i in due { list[i].last = now }; return (due, all)
    }
    /// Places all over that become others in one and the same picture: that is the light of the whole (a beat, a flash, another page), not something that has come to each of them.
    static func whole(_ lit: Int, of calm: Int) -> Bool { lit >= 5 || (lit >= 3 && lit * 4 >= calm * 3) }
    private var flashes = 0
    func go(_ id: String, _ r: Rule, _ shown: UInt64, _ key: String = "") {
        lock.lock(); let still = rules[id] === r && !(r.again && (r.rests || Date() < r.till)); lock.unlock(); if !still { return }; var why = ""
        acting.lock(); targetPid = nil; aimed = nil
        if elsewhere(r.pid) { why = "another app came to the front" }
        else { why = Asker.stops(r.click) }
        if why.isEmpty, beside { if let c = r.click { why = aimOwn(c, r.pid, &r.aim) } else { keysOwn() } }
        if why.isEmpty, r.again, !r.name.isEmpty, let c = r.click { let t = nameAt(c); lock.lock(); let sure = r.hit >= 0 && r.hit < r.looks.count && r.looks[r.hit].yes > r.looks[r.hit].no; if t.isEmpty ? !sure : !t.contains(r.name) { r.judged = true; lock.unlock(); targetPid = nil; aimed = nil; acting.unlock(); return }; lock.unlock() } // something else stands there for now: it is waited for
        if why.isEmpty, let c = r.click, let n = r.never { let t = nameAt(c); if !t.isEmpty, n.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)) != nil { why = "there is \"\(t.prefix(60))\" at that place now" } }
        let at = mach_absolute_time(), lag = at > shown ? Double(at - shown) * Reflex.tick : 0
        if why.isEmpty, !r.note, !(r.noted && key.isEmpty) { if let c = r.click { quickClick(c); arrow.back() } else { _ = try? pressCombo(r.noted ? key : r.turn.isEmpty ? r.combo : r.turn[r.went % r.turn.count], holdMs: 0); r.went += 1 } }; targetPid = nil; aimed = nil; acting.unlock()
        lock.lock(); count += 1; done.append(["id": id, "key": key, "ok": why.isEmpty, "why": why, "lagMs": Int(lag.rounded()), "at": Int(Date().timeIntervalSince1970 * 1000), "n": count]); if done.count > 60 { done.removeFirst(20) }; if r.left <= 0 || !why.isEmpty { rules[id] = nil; on = !rules.isEmpty }; let idle = !on; lock.unlock(); if idle, !reflex.on { reflex.speed(false) }
    }
    func set(_ req: [String: Any]) throws -> [String: Any] {
        let id = text(req["rule"]), combo = text(req["combo"]); if id.isEmpty { throw bad("bad_rule", "rule required") } // `id` is the number of the request, never the name of a rule
        watch.lock.lock(); let w = watch.width, h = watch.height, pw = watch.pointsW, ph = watch.pointsH, ox = watch.originX, oy = watch.originY, now = watch.bgra; let asked = Int(num(req["frame"], -1)); let old = watch.given.last { $0.id == asked }; watch.lock.unlock()
        guard w > 0, h > 0, pw > 0, now.count == w * h * 4 else { throw bad("no_frame", "no frame yet") }
        let x = Int((num(req["x"]) - ox) * Double(w) / pw), y = Int((num(req["y"]) - oy) * Double(h) / ph); guard x >= 0, y >= 0, x < w, y < h else { throw bad("no_thing", "that point is not in the picture") }
        let click = combo.isEmpty ? CGPoint(x: num(req["x2"]), y: num(req["y2"])) : nil; if combo.isEmpty, req["x2"] == nil || req["y2"] == nil { throw bad("bad_deed", "a key or a place to click is missing") }
        let want = (req["color"] as? [Any]).flatMap { $0.count >= 3 ? (Int(num($0[0])), Int(num($0[1])), Int(num($0[2]))) : nil }, never = text(req["never"]).isEmpty ? nil : try? NSRegularExpression(pattern: text(req["never"]), options: [.caseInsensitive])
        let r = Rule(x: x, y: y, want: want, combo: combo, click: click, pid: pid_t(Int(num(req["pid"], 0))), never: never, left: req["again"] as? Bool == true ? 1_000_000 : Swift.max(1, Swift.min(1000, Int(num(req["times"], 1)))))
        r.wide = num(req["wide"], 0); r.line = req["line"] as? Bool == true
        if let g = req["within"] as? [String: Any], want != nil {
            let kx = Double(w) / pw, ky = Double(h) / ph, x0 = Swift.max(0, Int((num(g["x"]) - ox) * kx)), y0 = Swift.max(0, Int((num(g["y"]) - oy) * ky)), x1 = Swift.min(w, Int((num(g["x"]) + num(g["w"]) - ox) * kx)), y1 = Swift.min(h, Int((num(g["y"]) + num(g["h"]) - oy) * ky))
            if x1 - x0 < 4 || y1 - y0 < 4 { throw bad("no_thing", "that part is not in the picture") }; r.part = (x0, y0, x1, y1)
        }
        r.again = req["again"] as? Bool == true; r.name = r.again ? text(req["name"]) : ""; r.turn = (req["turn"] as? [Any] ?? []).prefix(200).map { text($0) }.filter { !$0.isEmpty }; r.note = req["note"] as? Bool == true; r.noted = req["noted"] as? Bool == true
        // The calm look is the one in the picture the AI saw; what has come there since then counts already.
        if !r.again, let o = old, o.w == w, o.h == h { r.base = o.bgra.withUnsafeBufferPointer { Reflex.mean($0.baseAddress!, w, h, w * 4, x, y, 4) } }
        if let c = click { let asks = Asker.stops(c); if !asks.isEmpty { throw bad("system_asks", asks) } }
        if beside, let c = click { let no = aimOwn(c, r.pid, &r.aim); if !no.isEmpty { throw bad("beside", no) } }
        lock.lock(); if rules.count >= 80, rules[id] == nil { lock.unlock(); throw bad("too_many", "80 places at most are watched at once") }; rules[id] = r; on = true; let first = (r.again || r.part != nil) && !beating; if first { beating = true }; lock.unlock(); reflex.speed(true); if first { beat() }
        now.withUnsafeBufferPointer { see($0.baseAddress!, w, h, w * 4, shown: mach_absolute_time()) }; return ["ok": true, "kind": "spots"]
    }
    /// A picture comes only when something moves; a place that is clicked over and over is looked at without one as well, and so is a part in which something may just have changed for good.
    private var beating = false
    private func beat() {
        let soon = rules.values.contains { $0.part != nil }; hand.asyncAfter(deadline: .now() + (soon ? 0.03 : 0.1)) { [self] in
            lock.lock(); let more = rules.values.contains { $0.again || $0.part != nil }; if !more { beating = false }; lock.unlock(); if !more { return }
            watch.lock.lock(); let w = watch.width, h = watch.height, now = watch.bgra; watch.lock.unlock()
            if w > 0, h > 0, now.count == w * h * 4 { now.withUnsafeBufferPointer { see($0.baseAddress!, w, h, w * 4, shown: mach_absolute_time()) } }; beat()
        }
    }
    func status(_ after: Int) -> [String: Any] { lock.lock(); defer { lock.unlock() }; return ["ok": true, "on": rules.count, "flashes": flashes, "done": done.filter { (($0["n"] as? Int) ?? 0) > after }] }
}
let lookouts = Spots()

// MARK: - What was on the screen a moment ago
//
// While a job listens to the sound of the computer, words like "this one" mean what was on the screen when they were spoken, not what is there when they
// have been written down. The last different pictures are kept for that, small, in memory only, for a few seconds. `moment` gives the one that was there
// `ago` ms ago, on request with the ones before it, as one picture.
final class Past {
    struct Scene { var at: Date, bgra: [UInt8], w: Int, h: Int, grid: [UInt8], hidden: [CGRect] }
    var on = false, scenes: [Scene] = [] // under the lock of `watch`
    static func differ(_ a: [UInt8], _ b: [UInt8]) -> Int { if a.count != b.count { return a.count }; var n = 0; for i in 0..<a.count where abs(Int(a[i]) - Int(b[i])) > 10 { n += 1 }; return n }
    static func half(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int) -> [UInt8] {
        let sw = w / 2, sh = h / 2; var out = [UInt8](repeating: 255, count: sw * sh * 4)
        out.withUnsafeMutableBufferPointer { o in for y in 0..<sh { let a = p + y * 2 * stride, b = a + stride; var i = y * sw * 4, j = 0; for _ in 0..<sw { for c in 0..<3 { o[i + c] = UInt8((Int(a[j + c]) + Int(a[j + 4 + c]) + Int(b[j + c]) + Int(b[j + 4 + c])) >> 2) }; i += 4; j += 8 } } }
        return out
    }
    /// When a picture stood on the screen, which on a busy computer is a good while before it is looked at here.
    static func when(_ shown: UInt64) -> Date { let t = mach_absolute_time(); return Date().addingTimeInterval(shown < t ? -Swift.min(3000, Double(t - shown) * Reflex.tick) / 1000 : 0) }
    func see(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, _ grid: [UInt8], _ hidden: [CGRect], at now: Date = Date()) {
        if let l = scenes.last { let young = now.timeIntervalSince(l.at) < 0.15; if Past.differ(l.grid, grid) < 3 { return }; if young, scenes.count > 1 || now.timeIntervalSince(l.at) < 0.05 { scenes[scenes.count - 1] = Scene(at: l.at, bgra: Past.half(p, w, h, stride), w: w / 2, h: h / 2, grid: grid, hidden: hidden); return } } // still on its way to the next look
        scenes.append(Scene(at: now, bgra: Past.half(p, w, h, stride), w: w / 2, h: h / 2, grid: grid, hidden: hidden)); while scenes.count > 24 || (scenes.count > 2 && now.timeIntervalSince(scenes[1].at) > 20) { scenes.removeFirst() }
    }
    func moment(_ req: [String: Any], at time: Date = Date()) throws -> [String: Any] {
        let then = time.addingTimeInterval(-Swift.max(0, num(req["ago"])) / 1000), many = Swift.max(1, Swift.min(6, Int(num(req["n"], 1)))), extra = wanted(req)
        watch.lock.lock(); let all = scenes, pw = watch.pointsW, ph = watch.pointsH, ox = watch.originX, oy = watch.originY, now = watch.grid; watch.lock.unlock()
        guard let k = all.lastIndex(where: { $0.at <= then }) ?? all.indices.first, pw > 0 else { throw bad("no_frame", "nothing was kept of that moment") }
        // Before it, only what stood there for a while: a picture on its way to the next one is none.
        // `since`: only what came up after that, for so many ms at least (`stood`), and is gone again; each look once.
        let from = req["since"] == nil ? nil : time.addingTimeInterval(-num(req["since"]) / 1000), stood = Swift.max(0.3, num(req["stood"]) / 1000)
        var picks = [k]; for i in stride(from: k - 1, through: 0, by: -1) { if picks.count >= many { break }; if let f = from, all[i].at < f { break }; if all[i + 1].at.timeIntervalSince(all[i].at) >= stood, from == nil ? Past.differ(all[i].grid, all[picks[0]].grid) >= 3 : picks.allSatisfy({ Past.differ(all[i].grid, all[$0].grid) >= 3 }) { picks.insert(i, at: 0) } }
        // And after it, when what was said is only done now: “the next one”.
        let first = picks.count - 1, later = Swift.max(0, Swift.min(4, Int(num(req["after"])))); var last = k
        for i in (k + 1)..<Swift.max(k + 1, all.count) { if picks.count - 1 - first >= later { break }; let till = i + 1 < all.count ? all[i + 1].at : time; if till.timeIntervalSince(all[i].at) >= 0.3, Past.differ(all[i].grid, all[last].grid) >= 3 { picks.append(i); last = i } }
        // `strip`: each with its number, and only the part of the screen that was another one before or after.
        let one = all[k]; pastGiven = picks.count == 1 ? (bgra: one.bgra, w: one.w, h: one.h, at: one.at) : nil; let strip = (req["strip"] as? Bool ?? false) && picks.count > 1, GW = 32, GH = 18; var cx = 0, cy = 0, cw = one.w, ch = one.h
        if strip, one.grid.count == GW * GH {
            var a = GW, e = -1, t = GH, u = -1; for i in picks where all[i].grid.count == GW * GH { for c in 0..<GW * GH where abs(Int(all[i].grid[c]) - Int(one.grid[c])) > 10 { a = Swift.min(a, c % GW); e = Swift.max(e, c % GW); t = Swift.min(t, c / GW); u = Swift.max(u, c / GW) } }
            if e >= a { cx = Swift.max(0, a - 1) * one.w / GW; cw = Swift.min(GW, e + 2) * one.w / GW - cx; cy = Swift.max(0, t - 1) * one.h / GH; ch = Swift.min(GH, u + 2) * one.h / GH - cy }
        }
        let cols = picks.count > 1 ? (picks.count > 4 || (strip && picks.count == 3) ? 3 : 2) : 1, rows = (picks.count + cols - 1) / cols, gap = strip ? 12 : 6, head = strip ? 30 : 0
        guard let out = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: cols * cw + (cols - 1) * gap, pixelsHigh: rows * (ch + head) + (rows - 1) * gap, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0), let dst = out.bitmapData else { throw bad("encode", "could not make a bitmap") }
        let W = out.pixelsWide, H = out.pixelsHigh, row = out.bytesPerRow; memset(dst, 255, row * H)
        for (n, i) in picks.enumerated() { let c = all[i]; if c.w != one.w || c.h != one.h { continue }; let x0 = (n % cols) * (cw + gap), y0 = (n / cols) * (ch + head + gap) + head, sx = Double(c.w) / pw, sy = Double(c.h) / ph
            c.bgra.withUnsafeBufferPointer { b in for y in 0..<ch { var d = (y0 + y) * row + x0 * 4, q = ((y + cy) * c.w + cx) * 4; for _ in 0..<cw { dst[d] = b[q + 2]; dst[d + 1] = b[q + 1]; dst[d + 2] = b[q]; dst[d + 3] = 255; d += 4; q += 4 } } }
            for r in c.hidden + extra { let a = Swift.max(0, Int((r.minX - ox) * sx) - 1 - cx), e = Swift.min(cw, Int((r.maxX - ox) * sx) + 1 - cx), t = Swift.max(0, Int((r.minY - oy) * sy) - 1 - cy), u = Swift.min(ch, Int((r.maxY - oy) * sy) + 1 - cy); if a < e, t < u { for y in t..<u { for x in a..<e { let d = (y0 + y) * row + (x0 + x) * 4; dst[d] = 0; dst[d + 1] = 0; dst[d + 2] = 0 } } } }
        }
        if strip, let g = NSGraphicsContext(bitmapImageRep: out) {
            NSGraphicsContext.saveGraphicsState(); NSGraphicsContext.current = g
            for n in picks.indices { let x0 = (n % cols) * (cw + gap), y0 = (n / cols) * (ch + head + gap) + head, box = NSRect(x: x0, y: H - y0, width: cw, height: head), it = n == first; if it { NSColor(red: 0, green: 0.3, blue: 0.9, alpha: 1).setFill(); box.fill() }
                NSAttributedString(string: " \(n + 1)" + (it ? "  " + (req["label"] as? String ?? "") : n < first ? "  before" : "  after"), attributes: [.font: NSFont.boldSystemFont(ofSize: 22), .foregroundColor: it ? NSColor.white : NSColor.black]).draw(in: box) }
            g.flushGraphics(); NSGraphicsContext.restoreGraphicsState()
        }
        guard let jpeg = out.representation(using: .jpeg, properties: [.compressionFactor: 0.7]) else { throw bad("encode", "could not encode JPEG") }
        return ["ok": true, "jpeg": jpeg.base64EncodedString(), "width": W, "height": H, "other": Past.differ(one.grid, now) >= 3, "at": first, "tiles": picks.map { Int(time.timeIntervalSince(all[$0].at) * 1000) }]
    }
}
let past = Past()

// MARK: - What moves
//
// The eyes see every picture; the AI gets one now and then, and in one picture nothing moves. So a few pictures of the last second are kept, small, and when it is asked
// the areas of one color in them are compared: the same thing, a little further in each of them, moves. Its place and its speed are told in numbers, which any AI can use,
// also one that cannot see. In memory only; under the lock of `watch`.
final class Movers {
    struct Blob { let x: Double, y: Double, w: Int, h: Int, n: Int, c: (Int, Int, Int), edge: Bool }
    var kept: [(at: Date, bgra: [UInt8], w: Int, h: Int)] = []
    /// Whoever asks what moves gets it from the next pictures on: they are kept for as long as somebody goes on asking.
    var askedAt = Date.distantPast; var wanted: Bool { Date().timeIntervalSince(askedAt) < 3 }
    func see(_ p: UnsafePointer<UInt8>, _ w: Int, _ h: Int, _ stride: Int, at now: Date) {
        if let l = kept.last, l.w != w / 2 || l.h != h / 2 { kept = [] }; if let l = kept.last, now.timeIntervalSince(l.at) < 0.19 { return }
        kept.append((now, Past.half(p, w, h, stride), w / 2, h / 2)); while kept.count > 7 || (kept.count > 1 && now.timeIntervalSince(kept[0].at) > 1.4) { kept.removeFirst() }
    }
    /// The areas of about one color, but for the large ones that things stand on.
    static func blobs(_ s: [UInt8], _ w: Int, _ h: Int) -> [Blob] {
        var m = [Int32](repeating: 0, count: w * h), out: [Blob] = [], todo: [Int] = []; for k in 0..<(w * h) { m[k] = Int32(s[k * 4 + 2]) << 16 | Int32(s[k * 4 + 1]) << 8 | Int32(s[k * 4]) }
        m.withUnsafeMutableBufferPointer { m in for k in 0..<(w * h) where m[k] >= 0 {
            let c = m[k], r = c >> 16, g = (c >> 8) & 255, b = c & 255; var n = 0, sx = 0, sy = 0, x0 = w, x1 = 0, y0 = h, y1 = 0; m[k] = -1; todo.append(k)
            while let q = todo.popLast() {
                let x = q % w, y = q / w; n += 1; sx += x; sy += y; x0 = Swift.min(x0, x); x1 = Swift.max(x1, x); y0 = Swift.min(y0, y); y1 = Swift.max(y1, y)
                for (o, fits) in [(q - 1, x > 0), (q + 1, x + 1 < w), (q - w, y > 0), (q + w, y + 1 < h)] where fits { let v = m[o]; if v >= 0 && abs((v >> 16) - r) + abs(((v >> 8) & 255) - g) + abs((v & 255) - b) <= 60 { m[o] = -1; todo.append(o) } }
            }
            let bw = x1 - x0 + 1, bh = y1 - y0 + 1; if n < 20 || bw < 4 || bh < 4 || bw > w / 3 || bh > h / 2 || Double(n) < 0.35 * Double(bw * bh) { continue }
            out.append(Blob(x: Double(sx) / Double(n), y: Double(sy) / Double(n), w: bw, h: bh, n: n, c: (Int(r), Int(g), Int(b)), edge: x0 == 0 || y0 == 0 || x1 == w - 1 || y1 == h - 1))
        } }
        return out
    }
    static func same(_ a: Blob, _ b: Blob) -> Bool { abs(a.c.0 - b.c.0) + abs(a.c.1 - b.c.1) + abs(a.c.2 - b.c.2) <= 70 && abs(a.w - b.w) <= Swift.max(2, b.w / 4) && abs(a.h - b.h) <= Swift.max(2, b.h / 4) && a.n * 10 <= b.n * 14 && b.n * 10 <= a.n * 14 }
    /// What was a little further back in each of the last pictures, in points of the screen and points a second; the largest first.
    func tell(_ req: [String: Any]) -> [String: Any] {
        watch.lock.lock(); askedAt = Date(); let all = kept, pw = watch.pointsW, ph = watch.pointsH, ox = watch.originX, oy = watch.originY, now = watch.bgra, w = watch.width, h = watch.height, hidden = masked(req); watch.lock.unlock()
        guard pw > 0, w > 0, now.count == w * h * 4, all.count > 1 else { return ["ok": true, "moves": [] as [Any]] }; let t = Date()
        let sw = w / 2, sh = h / 2
        guard let first = all.first(where: { t.timeIntervalSince($0.at) >= 0.35 && t.timeIntervalSince($0.at) <= 1.4 && $0.w == sw && $0.h == sh }) else { return ["ok": true, "moves": [] as [Any]] }
        let last = now.withUnsafeBufferPointer { Past.half($0.baseAddress!, w, h, w * 4) } // on a screen that rests it does not come to this
        let span = t.timeIntervalSince(first.at), mid = all.filter { $0.at > first.at && $0.w == sw && t.timeIntervalSince($0.at) >= span * 0.25 }.min { abs(t.timeIntervalSince($0.at) - span / 2) < abs(t.timeIntervalSince($1.at) - span / 2) }
        let a = Movers.blobs(first.bgra, sw, sh), b = Movers.blobs(last, sw, sh), c = mid.map { Movers.blobs($0.bgra, sw, sh) }; let kx = pw / Double(sw), ky = ph / Double(sh); var out: [(Int, [String: Any])] = []
        for q in b where !q.edge {
            if a.contains(where: { Movers.same($0, q) && hypot($0.x - q.x, $0.y - q.y) < 1.2 }) { continue } // it stands there as before
            // Of several of one kind each is the one that was halfway there in between.
            let from = a.filter { p in Movers.same(p, q) && hypot(p.x - q.x, p.y - q.y) <= Double(sw) * 0.5 && !b.contains { Movers.same($0, p) && hypot($0.x - p.x, $0.y - p.y) < 1.2 } }.sorted { hypot($0.x - q.x, $0.y - q.y) < hypot($1.x - q.x, $1.y - q.y) }
            guard let p = from.first(where: { p in guard let c = c, let m = mid else { return hypot(p.x - q.x, p.y - q.y) < Double(q.w + q.h) }; let f = m.at.timeIntervalSince(first.at) / span, x = p.x + (q.x - p.x) * f, y = p.y + (q.y - p.y) * f; return c.contains { Movers.same($0, q) && hypot($0.x - x, $0.y - y) < 2 + 0.2 * hypot(p.x - q.x, p.y - q.y) } }) else { continue }
            let x = ox + (q.x + 0.5) * kx, y = oy + (q.y + 0.5) * ky; if hidden.contains(where: { $0.contains(CGPoint(x: x, y: y)) }) { continue }
            out.append((q.n, ["x": x.rounded(), "y": y.rounded(), "w": Int(Double(q.w) * kx), "h": Int(Double(q.h) * ky), "vx": ((q.x - p.x) * kx / span).rounded(), "vy": ((q.y - p.y) * ky / span).rounded(), "color": [q.c.0, q.c.1, q.c.2]]))
        }
        return ["ok": true, "moves": out.sorted { $0.0 > $1.0 }.prefix(16).map { $0.1 }, "span": Int(span * 1000)]
    }
}
let movers = Movers()
/// The eyes and hands of a small program (plays.js): one that the AI has written for a stretch in which everything goes by the hundredth of a second. It looks at each new picture, works out what comes next, and does it.
/// `eyes` tells where the areas of a color are in the newest picture, what color stands at a point, and when that picture was shown; `hand` presses, moves and lets go, at a moment of the clock when one is given.
final class Player {
    private(set) var down = false
    private var aim: Aim?, at = CGPoint.zero, grip: Grip?, keys: [(name: String, code: CGKeyCode, flags: CGEventFlags, unicode: String?)] = [], till = Date.distantPast
    /// While a program looks, the pictures come as fast as the screen shows them.
    var looks: Bool { Date() < till }
    private func awake() { let was = looks; till = Date().addingTimeInterval(2); if !was { reflex.speed(true) } }
    /// `after`: only a newer picture than this one is wanted, and it is waited for, `wait` ms at most.
    func eyes(_ req: [String: Any]) throws -> [String: Any] {
        awake(); let after = Int(num(req["after"], -1)), end = Date().addingTimeInterval(Swift.min(100, num(req["wait"], 0)) / 1000)
        while watch.keptFrame <= after, Date() < end, !calledOff() { usleep(800) }
        watch.lock.lock(); let w = watch.width, h = watch.height, pw = watch.pointsW, ph = watch.pointsH, ox = watch.originX, oy = watch.originY, id = watch.keptFrame, shown = watch.shownAt, px = watch.bgra, hidden = masked(req); watch.lock.unlock()
        guard w > 0, h > 0, pw > 0, px.count == w * h * 4 else { throw bad("no_frame", "no frame yet") }
        let kx = Double(w) / pw, ky = Double(h) / ph; var out: [Any] = []
        px.withUnsafeBufferPointer { b in let p = b.baseAddress!
            for q in ((req["ask"] as? [[String: Any]]) ?? []).prefix(12) {
                if let g = q["part"] as? [String: Any] { // every point of a small part at once, three bytes each: whoever follows an edge asks for hundreds of them
                    let gx = num(g["x"]).rounded(.down), gy = num(g["y"]).rounded(.down), gw = Int(num(g["w"])), gh = Int(num(g["h"])), whole = CGRect(x: gx, y: gy, width: Double(gw), height: Double(gh))
                    if gw < 1 || gh < 1 || gw * gh > 20_000 || hidden.contains(where: { $0.intersects(whole) }) { out.append(NSNull()); continue }
                    var d = Data(capacity: gw * gh * 3); for j in 0..<gh { for i in 0..<gw { let c = Reflex.mean(p, w, h, w * 4, Swift.min(w - 1, Swift.max(0, Int((gx + Double(i) + 0.5 - ox) * kx))), Swift.min(h - 1, Swift.max(0, Int((gy + Double(j) + 0.5 - oy) * ky))), 1); d.append(UInt8(Swift.min(255, Swift.max(0, c.0)))); d.append(UInt8(Swift.min(255, Swift.max(0, c.1)))); d.append(UInt8(Swift.min(255, Swift.max(0, c.2)))) } }
                    out.append(["x": gx, "y": gy, "w": gw, "h": gh, "rgb": d.base64EncodedString()]); continue
                }
                if q["color"] == nil { // what stands at this point
                    let x = Int((num(q["x"]) - ox) * kx), y = Int((num(q["y"]) - oy) * ky); if x < 0 || y < 0 || x >= w || y >= h || hidden.contains(where: { $0.contains(CGPoint(x: num(q["x"]), y: num(q["y"]))) }) { out.append(NSNull()); continue }
                    let c = Reflex.mean(p, w, h, w * 4, x, y, 2); out.append([c.0, c.1, c.2]); continue
                }
                let c = (q["color"] as? [Any]) ?? [], want = c.count >= 3 ? (Int(num(c[0])), Int(num(c[1])), Int(num(c[2]))) : (0, 0, 0), g = q["within"] as? [String: Any]
                let x0 = g == nil ? 0 : Swift.max(0, Int((num(g!["x"]) - ox) * kx)), y0 = g == nil ? 0 : Swift.max(0, Int((num(g!["y"]) - oy) * ky)), x1 = g == nil ? w : Swift.min(w, Int((num(g!["x"]) + num(g!["w"]) - ox) * kx)), y1 = g == nil ? h : Swift.min(h, Int((num(g!["y"]) + num(g!["h"]) - oy) * ky))
                out.append(Player.areas(p, w * 4, want, num(q["wide"], 0), (x0, y0, x1, y1)).compactMap { a -> [Double]? in
                    let x = ox + a.x / kx, y = oy + a.y / ky; if hidden.contains(where: { $0.contains(CGPoint(x: x, y: y)) }) { return nil }
                    return [x, y, ox + Double(a.x0) / kx, oy + Double(a.y0) / ky, ox + Double(a.x1) / kx, oy + Double(a.y1) / ky, a.n / kx / ky].map { ($0 * 10).rounded() / 10 }
                })
            }
        }
        return ["ok": true, "frame": id, "at": Int(shown.timeIntervalSince1970 * 1000), "now": Int(Date().timeIntervalSince1970 * 1000), "saw": out]
    }
    struct Area { var x = 0.0, y = 0.0, x0 = 0, y0 = 0, x1 = 0, y1 = 0, n = 0.0 }
    /// The areas of a color in a part of the picture, the largest first. Every second point where the part is large.
    static func areas(_ p: UnsafePointer<UInt8>, _ stride: Int, _ want: (Int, Int, Int), _ wide: Double, _ b: (x0: Int, y0: Int, x1: Int, y1: Int)) -> [Area] {
        let s = (b.x1 - b.x0) * (b.y1 - b.y0) > 90_000 ? 2 : 1, gw = (b.x1 - b.x0) / s, gh = (b.y1 - b.y0) / s; if gw < 1 || gh < 1 { return [] }
        var m = [UInt8](repeating: 0, count: gw * gh), todo: [Int] = [], out: [Area] = []
        m.withUnsafeMutableBufferPointer { m in
            for y in 0..<gh { var i = (b.y0 + y * s) * stride + b.x0 * 4, k = y * gw; for _ in 0..<gw { let c = (Int(p[i + 2]), Int(p[i + 1]), Int(p[i])); if Reflex.off(c, want) <= 90 || (wide > 0 && Spots.shade(c, want, wide)) { m[k] = 1 }; i += 4 * s; k += 1 } }
            for k in 0..<(gw * gh) where m[k] == 1 {
                var n = 0, sx = 0, sy = 0, x0 = gw, x1 = 0, y0 = gh, y1 = 0; m[k] = 2; todo.append(k)
                while let q = todo.popLast() {
                    let x = q % gw, y = q / gw; n += 1; sx += x; sy += y; x0 = Swift.min(x0, x); x1 = Swift.max(x1, x); y0 = Swift.min(y0, y); y1 = Swift.max(y1, y)
                    for dy in -1...1 { for dx in -1...1 { let u = x + dx, v = y + dy; if u < 0 || v < 0 || u >= gw || v >= gh { continue }; let o = v * gw + u; if m[o] == 1 { m[o] = 2; todo.append(o) } } }
                }
                if n < 3 { continue }; let d = Double(s)
                out.append(Area(x: Double(b.x0) + (Double(sx) / Double(n) + 0.5) * d, y: Double(b.y0) + (Double(sy) / Double(n) + 0.5) * d, x0: b.x0 + x0 * s, y0: b.y0 + y0 * s, x1: b.x0 + (x1 + 1) * s, y1: b.y0 + (y1 + 1) * s, n: Double(n) * d * d))
            }
        }
        return Array(out.sorted { $0.n > $1.n }.prefix(40))
    }
    /// Has that moment come? Waited for before the hand is taken, so that what else is made ready goes on; when something comes in meanwhile, it is asked for again.
    static func waits(_ req: [String: Any]) -> Bool {
        guard let t = req["when"] as? NSNumber else { return false }; let left = { t.doubleValue - Date().timeIntervalSince1970 * 1000 }; if left() > 1 { holdOn(Swift.min(left(), 4000)) }; return left() > 2
    }
    /// One deed. `when`: at this moment of the clock (ms), not before. Another program in front, a question of the computer, or something with a name that is never pressed unasked stands in the way of it, and is said.
    func hand(_ req: [String: Any]) throws -> [String: Any] {
        let what = text(req["do"]), pid = pid_t(Int(num(req["pid"], 0))), p = point(req); defer { targetPid = nil; if !down { aimed = nil } }
        if what == "off" { letGo(); return ["ok": true] }; try requireTrust()
        targetPid = nil; aimed = nil; if elsewhere(pid) { letGo(); throw bad("elsewhere", "another app came to the front") }
        if what == "keydown" || what == "keyup" {
            let name = text(req["key"]).lowercased(); let held = keys.firstIndex { $0.name == name }
            if what == "keyup" { if let i = held { let k = keys.remove(at: i); if beside { keysOwn() }; postKey(k.code, down: false, flags: k.flags, unicode: k.unicode) }; return ["ok": true] }
            if held != nil { return ["ok": true] }; let asks = Asker.stops(nil); if !asks.isEmpty { throw bad("system_asks", asks) }
            guard let k = Player.stroke(name) else { throw bad("bad_request", "unknown key: \(name)") }; if beside { keysOwn() }
            postKey(k.0, down: true, flags: k.1, unicode: k.2); keys.append((name, k.0, k.1, k.2)); return ["ok": true, "did": Int(Date().timeIntervalSince1970 * 1000)]
        }
        let no = beside ? aimOwn(p, pid, &aim, keep: what == "move" ? 0.1 : 0) : Asker.stops(p); if !no.isEmpty { if down { letGo() }; throw bad("in_the_way", no) }
        if ["click", "down"].contains(what), !text(req["never"]).isEmpty, let n = try? NSRegularExpression(pattern: text(req["never"]), options: [.caseInsensitive]) { let t = nameAt(p); if !t.isEmpty, n.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)) != nil { throw bad("never", "there is \"\(t.prefix(60))\" at that place") } }
        if let g = grip, g.taken { g.letGo() }
        switch what {
        case "click": if down { lift() }; quickClick(p)
        case "down":
            if down { break }; if beside, let to = aim?.to, !arrow.asks(to.pid), showsPages(to.pid) { grip = Grip(true) }
            postMouse(.mouseMoved, p, .left); sleepMs(3); postMouse(.leftMouseDown, p, .left, clicks: 1); down = true
        case "move": // over: as evenly as a hand, in so many ms
            let from = at, ms = Swift.min(3000, num(req["ms"], 0)), n = Swift.max(1, Int(ms / 8)); for i in 1...n { if i > 1, calledOff() { break }; let k = Double(i) / Double(n), q = n == 1 ? p : CGPoint(x: (from.x + (p.x - from.x) * k).rounded(), y: (from.y + (p.y - from.y) * k).rounded()); postMouse(down ? .leftMouseDragged : .mouseMoved, q, .left); if n > 1 { sleepMs(8) }; at = q }
        case "up": at = p; if down { postMouse(.leftMouseDragged, p, .left); sleepMs(4); lift() }
        default: throw bad("bad_request", "this is no deed of the hand: \(what)")
        }
        if what != "move" { at = p }; return ["ok": true, "did": Int(Date().timeIntervalSince1970 * 1000)]
    }
    private func lift() { if !down { return }; let was = aimed; if beside { aimed = aim?.to }; grip?.before(); if !beside || aimed != nil { postMouse(.leftMouseUp, at, .left, clicks: 1) }; down = false; grip?.open(); grip = nil; aimed = was; arrow.back() }
    /// Nothing stays pressed: at the end of a program, and when whoever started it is gone.
    func letGo() { acting.lock(); defer { acting.unlock() }; lift(); for k in keys { if beside { keysOwn() }; postKey(k.code, down: false, flags: k.flags, unicode: k.unicode) }; keys = []; targetPid = nil; aimed = nil; aim = nil }
    static func stroke(_ name: String) -> (CGKeyCode, CGEventFlags, String?)? {
        refreshLayout(); let main = SIGN_NAMES[name] ?? name; if let c = NAMED[main] { return (c, [], nil) }; if main.count != 1 { return nil }
        if let k = layoutMap[main] ?? layoutMap[main.uppercased()] { return (k.code, k.flags, nil) }; if let k = asciiMap()[main] { return (k.code, k.flags, main) }; return (0, [], main)
    }
}
let player = Player()
let acting = NSRecursiveLock() // one hand: a reflex and a command of the loop never act at the same time
/// `shapes`: what stands on the picture as an area of one color, for a model that cannot see: a ball, a tile, a piece on a board.
/// Each with its box in screen points, its color and how much of the box it fills. Nothing leaves this process but these numbers.
var steeredPage: AXUIElement? = nil // the page on which something is being steered
func shapesNow(_ all: Bool = false, marks: Bool = false) throws -> [String: Any] {
    watch.lock.lock(); let w = watch.width, h = watch.height, bytes = watch.bgra, pw = watch.pointsW, ph = watch.pointsH, ox = watch.originX, oy = watch.originY, id = watch.keptFrame, masks = veiled(); watch.lock.unlock()
    guard w > 0, h > 0, pw > 0, bytes.count == w * h * 4 else { throw bad("no_frame", "no frame yet") }
    let secret = { (d: [String: Any]) -> Bool in // most of it lies in a window that stays hidden
        if masks.isEmpty { return false }; let r = CGRect(x: num(d["x"]), y: num(d["y"]), width: num(d["w"]), height: num(d["h"])); var a = 0.0
        for m in masks { let i = m.box.intersection(r); if !i.isNull { a += Double(i.width * i.height) } }; return a * 2 > Double(r.width * r.height)
    }
    let s = Swift.max(1, w / 1100), gw = w / s, gh = h / s, kx = pw / Double(w), ky = ph / Double(h)
    var c = [Int32](repeating: 0, count: gw * gh), out: [(n: Int, line: [String: Any])] = []
    let unit = 1 / (Double(s) * kx) // how many points of this grid make one point of the screen
    var sizes: [Int32] = [], alone: [[String: Any]] = [], bent: [(area: Int32, n: Int, x0: Int, y0: Int, x1: Int, y1: Int, color: [Int])] = [], bands: [[String: Any]] = [] // how large each area is; what was seen carries the number of its area, below zero
    bytes.withUnsafeBufferPointer { b in for y in 0..<gh { for x in 0..<gw { let i = (y * s * w + x * s) * 4; c[y * gw + x] = Int32(b[i + 2]) << 16 | Int32(b[i + 1]) << 8 | Int32(b[i]) } } }
    c.withUnsafeMutableBufferPointer { m in
        var todo: [Int] = []; todo.reserveCapacity(4096)
        for k in 0..<(gw * gh) where m[k] >= 0 {
            let seed = m[k], r = seed >> 16, g = (seed >> 8) & 255, bl = seed & 255
            let area = -1 - Int32(sizes.count); var x0 = k % gw, x1 = x0, y0 = k / gw, y1 = y0, n = 0; m[k] = area; todo.append(k)
            while let q = todo.popLast() {
                let x = q % gw, y = q / gw; n += 1; if x < x0 { x0 = x }; if x > x1 { x1 = x }; if y < y0 { y0 = y }; if y > y1 { y1 = y }
                for (o, fits) in [(q - 1, x > 0), (q + 1, x + 1 < gw), (q - gw, y > 0), (q + gw, y + 1 < gh)] where fits { let v = m[o]; if v >= 0 && abs((v >> 16) - r) + abs(((v >> 8) & 255) - g) + abs((v & 255) - bl) <= 48 { m[o] = area; todo.append(o) } }
            }
            sizes.append(Int32(n))
            let bw = Double((x1 - x0 + 1) * s) * kx, bh = Double((y1 - y0 + 1) * s) * ky, fill = Double(n) / Double((x1 - x0 + 1) * (y1 - y0 + 1))
            if marks, fill < 0.72, Double(n) >= 1200 * unit * unit, n <= gw * gh / 5, Double(Swift.max(x1 - x0, y1 - y0)) >= 90 * unit { bent.append((area, n, x0, y0, x1, y1, [Int(r), Int(g), Int(bl)])) }
            if n < 24 || bw < 9 || bh < 9 || fill < 0.4 || (!all && n > gw * gh / 5) { continue } // all: also the ground that things stand on
            out.append((n, ["x": Int(ox + Double(x0 * s) * kx), "y": Int(oy + Double(y0 * s) * ky), "w": Int(bw), "h": Int(bh), "fill": (fill * 100).rounded() / 100, "color": [Int(r), Int(g), Int(bl)]]))
        }
        // A long area that bends says nothing with its box, so it comes as rows, one for every few points: from, to, from, to. What it is, a way
        // between walls or only the frame of a window, is worked out in ways.js, the same for every computer.
        for a in bent.sorted(by: { $0.n > $1.n }).prefix(6) {
            let step = Swift.max(1, Int((3 * unit).rounded())); var rows: [[Int]] = [], cuts = 0
            for y in stride(from: a.y0, through: a.y1, by: step) { var row: [Int] = [], on = false; for x in a.x0...(a.x1 + 1) { let here = x <= a.x1 && m[y * gw + x] == a.area; if here != on { row.append(Int(ox + Double(x * s) * kx)); on = here } }; cuts += row.count; rows.append(row) }
            if cuts <= rows.count * 12 { bands.append(["x": Int(ox + Double(a.x0 * s) * kx), "y": Int(oy + Double(a.y0 * s) * ky), "w": Int(Double((a.x1 - a.x0 + 1) * s) * kx), "h": Int(Double((a.y1 - a.y0 + 1) * s) * ky), "color": a.color, "step": Double(step * s) * ky, "rows": rows]) }
        }
        if marks { alone = marksOn(m, sizes, gw, gh, unit).map { ["x": Int(ox + Double($0.x0 * s) * kx), "y": Int(oy + Double($0.y0 * s) * ky), "w": Int((Double($0.w * s) * kx).rounded(.up)), "h": Int((Double($0.h * s) * ky).rounded(.up))] } }
    }
    var res: [String: Any] = ["ok": true, "frameId": id, "shapes": out.filter { !secret($0.line) }.sorted { $0.n > $1.n }.prefix(700).map { $0.line }]; if marks { res["marks"] = alone.filter { !secret($0) }; let open = bands.filter { !secret($0) }; if !open.isEmpty { res["bands"] = open } }; return res
}
/// `marks` of `shapes`: small drawings that stand alone, an icon of thin lines for example. Whatever is no large even ground is drawn
/// on it, and what lies close together is one drawing. A word is none: its letters follow each other closely.
/// `m`: for each point the number of its area, below zero. `unit`: how many points of this grid make one point of the screen.
struct Mark { var x0: Int, y0: Int, x1: Int, y1: Int, n: Int; var w: Int { x1 - x0 + 1 }; var h: Int { y1 - y0 + 1 } }
func marksOn(_ m: UnsafeMutableBufferPointer<Int32>, _ sizes: [Int32], _ gw: Int, _ gh: Int, _ unit: Double) -> [Mark] {
    let ground = Int32(500 * unit * unit), r = Swift.max(1, Int((1.6 * unit).rounded())); var all: [Mark] = [], todo: [Int] = []; todo.reserveCapacity(4096)
    for k in 0..<(gw * gh) { m[k] = m[k] < 0 && sizes[Int(-1 - m[k])] < ground ? 1 : 0 }
    for k in 0..<(gw * gh) where m[k] == 1 {
        var b = Mark(x0: k % gw, y0: k / gw, x1: k % gw, y1: k / gw, n: 0); m[k] = 2; todo.append(k)
        while let q = todo.popLast() {
            let x = q % gw, y = q / gw; b.n += 1; if x < b.x0 { b.x0 = x }; if x > b.x1 { b.x1 = x }; if y < b.y0 { b.y0 = y }; if y > b.y1 { b.y1 = y }
            for yy in Swift.max(0, y - r)...Swift.min(gh - 1, y + r) { for xx in Swift.max(0, x - r)...Swift.min(gw - 1, x + r) where m[yy * gw + xx] == 1 { m[yy * gw + xx] = 2; todo.append(yy * gw + xx) } }
        }
        if b.n >= 3 { all.append(b) }
    }
    // Sorted from left to right, so that each one is compared only with what can be near it.
    all.sort { ($0.x0, $0.y0) < ($1.x0, $1.y0) }; let most = 48 * unit, wide = all.filter { Double($0.w) > most }, part = all.filter { Double($0.w) <= most }
    let near = { (_ list: [Mark], _ from: Double, _ to: Double) -> Range<Int> in
        var a = 0, b = list.count; while a < b { let c = (a + b) / 2; if Double(list[c].x0) < from { a = c + 1 } else { b = c } }; var e = a; while e < list.count && Double(list[e].x0) <= to { e += 1 }; return a..<e }
    // What lies one above the other, or one in the other, is no word but one drawing: an arrow over a tray.
    let letters = { (b: Mark, o: Mark) -> Bool in
        if o.x0 == b.x0 && o.y0 == b.y0 || Double(o.h) < Double(b.h) * 0.35 || o.h > b.h * 2 || Double(Swift.max(o.h, b.h)) < 5 * unit { return false } // a dot before a line is the picture of a list, no word
        let level = Swift.min(o.y1, b.y1) - Swift.max(o.y0, b.y0) + 1, over = Swift.min(o.x1, b.x1) - Swift.max(o.x0, b.x0) + 1
        return Double(level) > Double(Swift.min(o.h, b.h)) * 0.5 && Double(-over) < 4.5 * unit && Double(over) <= Double(Swift.min(o.w, b.w)) * 0.3
    }
    let fits = { (b: Mark) -> Bool in let long = Double(Swift.max(b.w, b.h)); return long >= 9 * unit && long <= most && Double(Swift.min(b.w, b.h)) >= long * 0.42 }
    let free = part.filter { b in Double(b.h) <= most && !wide.contains { letters(b, $0) } && !part[near(part, Double(b.x0) - most - 5 * unit, Double(b.x1) + 5 * unit)].contains { letters(b, $0) } }
    var out: [Mark] = [], used = [Bool](repeating: false, count: free.count)
    for a in free.indices where !used[a] {
        var u = free[a], mine = [a], more = true
        while more { more = false; for o in near(free, Double(u.x0) - most - 4 * unit, Double(u.x1) + 4 * unit) where !used[o] && !mine.contains(o) {
            let q = free[o]; if Double(Swift.max(q.x0 - u.x1, u.x0 - q.x1) - 1) >= 3.5 * unit || Double(Swift.max(q.y0 - u.y1, u.y0 - q.y1) - 1) >= 3.5 * unit { continue }
            let v = Mark(x0: Swift.min(u.x0, q.x0), y0: Swift.min(u.y0, q.y0), x1: Swift.max(u.x1, q.x1), y1: Swift.max(u.y1, q.y1), n: u.n + q.n); if Double(Swift.max(v.w, v.h)) > 32 * unit { continue }; u = v; mine.append(o); more = true
        } }
        if fits(u) { out.append(u); for o in mine { used[o] = true } } else { for o in mine where fits(free[o]) { out.append(free[o]); used[o] = true } }
    }
    // Three small dots of one size in a row are one drawing as well.
    let taken = Set(free.indices.filter { used[$0] }.map { free[$0].y0 * gw + free[$0].x0 }), tiny = all.filter { Double(Swift.max($0.w, $0.h)) <= 6 * unit && abs($0.w - $0.h) <= 2 && !taken.contains($0.y0 * gw + $0.x0) }
    for down in [false, true] {
        let along = { (b: Mark) in down ? b.y0 : b.x0 }, across = { (b: Mark) in down ? b.x0 : b.y0 }
        let next = { (a: Mark, way: Int) -> Mark? in tiny.filter { let d = (along($0) - along(a)) * way; return d > 0 && Double(d) <= 9 * unit && abs(across($0) - across(a)) <= 1 && abs($0.w - a.w) <= 1 && abs($0.h - a.h) <= 1 }.min { abs(along($0) - along(a)) < abs(along($1) - along(a)) } }
        let beside = { (a: Mark) -> Bool in tiny.contains { let d = abs(across($0) - across(a)); return d > 1 && Double(d) <= 9 * unit && abs(along($0) - along(a)) <= 1 && abs($0.w - a.w) <= 1 && abs($0.h - a.h) <= 1 } } // two rows of dots are a handle to drag by, not "more"
        for a in tiny { if next(a, -1) == nil, let b = next(a, 1), let c = next(b, 1), next(c, 1) == nil, abs(along(c) - 2 * along(b) + along(a)) <= 1, !beside(b) { out.append(Mark(x0: Swift.min(a.x0, c.x0), y0: Swift.min(a.y0, c.y0), x1: Swift.max(a.x1, c.x1), y1: Swift.max(a.y1, c.y1), n: 3)) } }
    }
    return Array(out.prefix(200))
}
/// `cuts` of `shapes`: small parts of the picture, each at most 64 pixels on a side, for the recogniser of icons in SwoopDive's own
/// process on this computer. Red, green, blue; with the place that was really cut out.
func cutsNow(_ boxes: [Any]) throws -> [String: Any] {
    watch.lock.lock(); let w = watch.width, h = watch.height, bytes = watch.bgra, pw = watch.pointsW, ph = watch.pointsH, ox = watch.originX, oy = watch.originY, id = watch.keptFrame, masks = veiled(); watch.lock.unlock()
    guard w > 0, h > 0, pw > 0, bytes.count == w * h * 4 else { throw bad("no_frame", "no frame yet") }
    let kx = Double(w) / pw, ky = Double(h) / ph; var out: [Any] = []
    for q in boxes.prefix(64) {
        guard let b = q as? [String: Any], !masks.contains(where: { $0.box.intersects(CGRect(x: num(b["x"]), y: num(b["y"]), width: num(b["w"]), height: num(b["h"])).insetBy(dx: -2, dy: -2)) }) else { out.append(NSNull()); continue }
        let at = { (v: Double, most: Int) in Int(Swift.max(0, Swift.min(Double(most), v.rounded()))) }
        let x0 = at((num(b["x"]) - ox) * kx, w), y0 = at((num(b["y"]) - oy) * ky, h), x1 = at((num(b["x"]) + num(b["w"]) - ox) * kx, w), y1 = at((num(b["y"]) + num(b["h"]) - oy) * ky, h)
        guard x1 - x0 >= 8, y1 - y0 >= 8 else { out.append(NSNull()); continue }
        let s = (Swift.max(x1 - x0, y1 - y0) + 63) / 64, cw = (x1 - x0) / s, ch = (y1 - y0) / s; guard cw >= 4, ch >= 4 else { out.append(NSNull()); continue }
        var px = [UInt8](repeating: 0, count: cw * ch * 3)
        bytes.withUnsafeBufferPointer { p in for y in 0..<ch { for x in 0..<cw {
            var r = 0, g = 0, l = 0; for yy in 0..<s { for xx in 0..<s { let i = ((y0 + y * s + yy) * w + x0 + x * s + xx) * 4; r += Int(p[i + 2]); g += Int(p[i + 1]); l += Int(p[i]) } }
            let i = (y * cw + x) * 3, n = s * s; px[i] = UInt8((r + n / 2) / n); px[i + 1] = UInt8((g + n / 2) / n); px[i + 2] = UInt8((l + n / 2) / n)
        } } }
        out.append(["x": ox + Double(x0) / kx, "y": oy + Double(y0) / ky, "w": Double(cw * s) / kx, "h": Double(ch * s) / ky, "pw": cw, "ph": ch, "px": Data(px).base64EncodedString()])
    }
    return ["ok": true, "frameId": id, "cuts": out]
}
/// The name of the control at a point, quickly or not at all.
func nameAt(_ p: CGPoint) -> String {
    if let w = windowAt(p), isBrittle(w.pid) { return "" }
    let sys = beside && ownApp > 0 ? AXUIElementCreateApplication(ownApp) : AXUIElementCreateSystemWide(); AXUIElementSetMessagingTimeout(sys, 0.04)
    var e: AXUIElement? = nil
    guard AXUIElementCopyElementAtPosition(sys, Float(p.x), Float(p.y), &e) == .success, let el = e else { return "" }
    AXUIElementSetMessagingTimeout(el, 0.04)
    return [kAXTitleAttribute, kAXDescriptionAttribute].compactMap { axAttr(el, $0) as? String }.filter { !$0.isEmpty }.joined(separator: " ")
}
/// A click as short as a page that draws 60 pictures a second still sees.
func quickClick(_ p: CGPoint) {
    postMouse(.mouseMoved, p, .left); sleepMs(3)
    postMouse(.leftMouseDown, p, .left, clicks: 1); sleepMs(17)
    postMouse(.leftMouseUp, p, .left, clicks: 1)
}
/// `turn` {dx, dy, ms}: the mouse moves without a place, as a 3D game wants it that holds the pointer.
func turnMouse(_ req: [String: Any]) {
    let dx = num(req["dx"]), dy = num(req["dy"]), ms = Swift.max(0, Swift.min(5000, num(req["ms"], 0)))
    let n = Swift.max(1, Swift.min(400, Int(Swift.max(ms / 8, Swift.max(abs(dx), abs(dy)) / 30).rounded(.up)))), at = CGEvent(source: nil)?.location ?? .zero
    var was = (0, 0)
    for i in 1...n {
        let to = (Int((dx * Double(i) / Double(n)).rounded()), Int((dy * Double(i) / Double(n)).rounded()))
        if let e = CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: at, mouseButton: .left) {
            e.flags = held; e.setIntegerValueField(.mouseEventDeltaX, value: Int64(to.0 - was.0)); e.setIntegerValueField(.mouseEventDeltaY, value: Int64(to.1 - was.1)); postEvent(e)
        }
        was = to; if i < n { if calledOff() { break }; sleepMs(8) }
    }
    if targetPid == nil { lastPostedPoint = CGEvent(source: nil)?.location ?? at }
}
/// The display to show: the one with the crop or the window in front in it, else the main one.
@available(macOS 12.3, *)
func displayNow(_ c: SCShareableContent, _ req: [String: Any]) -> SCDisplay? {
    let main = c.displays.first { $0.displayID == CGMainDisplayID() } ?? c.displays.first
    if c.displays.count < 2 { return main }
    if kept != nil || req["display"] != nil, let d = askedDisplay(c, req) { return d }
    var at: CGPoint? = nil
    if let r = req["crop"] as? [String: Any], num(r["w"]) >= 40 { at = CGPoint(x: num(r["x"]) + num(r["w"]) / 2, y: num(r["y"]) + num(r["h"]) / 2) }
    else if let r = req["near"] as? [String: Any], num(r["w"]) >= 40 { at = CGPoint(x: num(r["x"]) + num(r["w"]) / 2, y: num(r["y"]) + num(r["h"]) / 2) }
    guard let p = at else { return main }
    return c.displays.first { $0.frame.contains(p) } ?? main
}
/// Beside the person their windows move while SwoopDive works: what lies over its own is taken out of the picture again and again.
var coveredBy: Set<Int> = []
var watchDisplay: CGDirectDisplayID = 0
var watchBundle = ""
let coverLock = NSLock()
var following = false
func recover() {
    guard #available(macOS 12.3, *) else { return }
    coverLock.lock(); defer { coverLock.unlock() }
    watch.lock.lock(); let gone = !watch.ended.isEmpty; watch.lock.unlock(); if gone { return }
    guard beside, let stream = watchStream as? SCStream else { return }
    let over = kept == nil ? covering(windowsNow()) : Set(windowsNow().map { $0.id }); if over == coveredBy { return }
    let sem = DispatchSemaphore(value: 0); var content: SCShareableContent? = nil
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { c, _ in content = c; sem.signal() }
    guard sem.wait(timeout: .now() + 1.5) == .success, let c = content, let d = c.displays.first(where: { $0.displayID == watchDisplay }) else { return }
    let out = c.windows.filter { w in over.contains(Int(w.windowID)) || (!watchBundle.isEmpty && w.owningApplication?.bundleIdentifier == watchBundle) || (signPid > 0 && w.owningApplication?.processID == signPid) }
    let done = DispatchSemaphore(value: 0); if kept == nil { veil.leaving(over) }
    stream.updateContentFilter(kept == nil ? SCContentFilter(display: d, excludingWindows: out) : keptFilter(c, d)) { _ in done.signal() }
    _ = done.wait(timeout: .now() + 1)
    coveredBy = over; if kept == nil { veil.left(over) }
}
func followWindows() {
    if following { return }
    following = true
    Thread.detachNewThread { while watchStream != nil { usleep(150000); recover() }; following = false }
}
var watchConfig: AnyObject? = nil
var watchRetries = 0 // how often a second start was needed
func watchStart(_ req: [String: Any]) throws -> [String: Any] {
    if darkNow() == "locked" { throw bad("locked", "the screen is locked") }
    do { return try beginWatch(req) } catch { switch darkNow() { case "locked": throw bad("locked", "the screen is locked"); case "asleep": throw bad("locked", "the display is asleep"); default: throw error } }
}
func beginWatch(_ req: [String: Any]) throws -> [String: Any] {
    guard #available(macOS 12.3, *) else { throw bad("unsupported", "ScreenCaptureKit needs macOS 12.3") }
    if watchStream != nil { watch.lock.lock(); let gone = !watch.ended.isEmpty; watch.lock.unlock(); if !gone { return ["ok": true, "already": true] }; watchStream = nil }
    let fps = Swift.max(1, Swift.min(30, num(req["fps"], 4)))
    let scale = Swift.max(0.1, Swift.min(1, num(req["scale"], 0.25)))
    let pid = Int(num(req["pid"], 0))
    let excludeBundle = text(req["excludeBundle"])
    let sem = DispatchSemaphore(value: 0)
    var content: SCShareableContent? = nil
    var err: Error? = nil
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { c, e in content = c; err = e; sem.signal() }
    let patient = req["patient"] as? Bool == true // the second try, in a fresh process: this Mac is slow, not stuck
    if sem.wait(timeout: .now() + (patient ? 6 : 2.5)) == .timedOut { throw bad("timeout", "ScreenCaptureKit did not answer (Screen Recording permission?)") }
    if let e = err { throw bad("sck", "\(e)") }
    guard let c = content, let display = displayNow(c, req) else { throw bad("no_display", "no display to capture") }
    let filter: SCContentFilter; veil.begin(req, out: [])
    if kept != nil {
        signPid = pid_t(Int(num(req["excludePid"], 0))); coveredBy = Set(windowsNow().map { $0.id }); filter = keptFilter(c, display)
    } else if pid > 0, let app = c.applications.first(where: { Int($0.processID) == pid }) {
        filter = SCContentFilter(display: display, including: [app], exceptingWindows: [])
    } else {
        // Never capture Akron's own overlay (the HUD) into the frame the model sees.
        // `excludePid`: the same for SwoopDive's own badge (`--badge`), a process without a bundle.
        let excludePid = Int(num(req["excludePid"], 0))
        signPid = pid_t(excludePid)
        let over = covering(windowsNow()); coveredBy = over; veil.begin(req, out: over)
        let excluded = c.windows.filter { w in
            over.contains(Int(w.windowID)) || (!excludeBundle.isEmpty && w.owningApplication?.bundleIdentifier == excludeBundle) || (excludePid > 0 && Int(w.owningApplication?.processID ?? 0) == excludePid)
        }
        filter = SCContentFilter(display: display, excludingWindows: excluded)
    }
    let cfg = SCStreamConfiguration()
    // 1.5.0: `crop` {x,y,w,h} in screen points scopes the frames to one rectangle (the target's front window), so
    // the model sees only that app and nothing beside it; frames then carry the crop's origin.
    // A display's place among the others: points on the second one start where that one starts.
    let dx = Double(display.frame.origin.x), dy = Double(display.frame.origin.y)
    let crop = (req["crop"] as? [String: Any]).map { CGRect(x: num($0["x"]), y: num($0["y"]), width: num($0["w"]), height: num($0["h"])) }.flatMap { $0.width >= 40 && $0.height >= 40 ? $0 : nil }
    let part = cropOn(CGRect(x: dx, y: dy, width: Double(display.width), height: Double(display.height)), crop)
    let ox = Double(part.at.x), oy = Double(part.at.y), cw = Double(part.cut.width), ch = Double(part.cut.height)
    if crop != nil { cfg.sourceRect = part.cut }
    // `maxSide`: the picture's long side in pixels (up to the Retina 2x), so a small window stays readable.
    let maxSide = num(req["maxSide"])
    let outScale = maxSide > 0 ? Swift.max(0.1, Swift.min(2, maxSide / Swift.max(cw, ch))) : scale
    cfg.width = Int(cw * outScale); cfg.height = Int(ch * outScale)
    cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
    cfg.pixelFormat = kCVPixelFormatType_32BGRA
    cfg.showsCursor = false
    cfg.queueDepth = 3
    // A stream that is started right after another one ended sometimes never answers and sends nothing: then a fresh one, soon.
    for patience in patient ? [3.0, 4.5] : [1.5, 2.0] {
        let out = WatchOutput()
        let stream = SCStream(filter: filter, configuration: cfg, delegate: out)
        try stream.addStreamOutput(out, type: .screen, sampleHandlerQueue: DispatchQueue(label: "akron.watch"))
        // Cleared before the stream starts: a still screen sends one frame only, and it must not be thrown away.
        watch.lock.lock(); watchRuns += 1
        watch.frames = 0; watch.changeFrame = 0; watch.keptFrame = 0; watch.width = 0; watch.height = 0; watch.grid = []; watch.changedCells = 0; watch.lastChangeAt = Date(); watch.bgra = []; watch.error = ""; watch.ended = ""; watch.veil = Veil.Look(); watch.looks = []; watch.given = []; past.scenes = []; movers.kept = []
        watch.pointsW = cw; watch.pointsH = ch; watch.originX = ox; watch.originY = oy; watch.fps = fps
        watch.lock.unlock()
        let answered = DispatchSemaphore(value: 0)
        var startErr: Error? = nil
        stream.startCapture { e in startErr = e; answered.signal() }
        // On a loaded Mac the "started" callback can come late or never while the frames already flow: a frame counts too.
        let giveUp = Date().addingTimeInterval(patience)
        var started = false
        while !started && Date() < giveUp {
            if answered.wait(timeout: .now() + 0.02) == .success { started = true; break }
            watch.lock.lock(); started = watch.frames > 0; watch.lock.unlock()
        }
        if !started { stream.stopCapture { _ in }; watchRetries += 1; continue }
        if let e = startErr { throw bad("sck", "\(e)") }
        watch.lock.lock(); watchStream = stream; watchOutput = out; watchConfig = cfg; if !out.over.isEmpty { streamOver(out.over) }; watch.lock.unlock()
        watchDisplay = display.displayID; watchBundle = excludeBundle
        if beside && pid <= 0 { followWindows() }
        loadReader()
        return ["ok": true, "display": keyOf(display.displayID), "retries": watchRetries, "fps": fps, "width": cfg.width, "height": cfg.height, "pointsWidth": cw, "pointsHeight": ch, "originX": ox, "originY": oy, "scope": ox != dx || oy != dy || cw < Double(display.width) || ch < Double(display.height) ? "window" : pid > 0 ? "app" : "display"]
    }
    throw bad("timeout", "the screen stream did not start")
}
func watchStop() -> [String: Any] {
    guard #available(macOS 12.3, *) else { return ["ok": true, "stopped": false] }
    guard let s = watchStream as? SCStream else { return ["ok": true, "stopped": false] }
    if let a = awake { sleepAgain(a.pid, a.win); awake = nil } // this process ends with its stream; the next one knows nothing of that window
    watch.lock.lock(); let gone = !watch.ended.isEmpty; watch.lock.unlock()
    if !gone { let sem = DispatchSemaphore(value: 0); s.stopCapture { _ in sem.signal() }; _ = sem.wait(timeout: .now() + 3) }
    watchStream = nil; watchOutput = nil; reflex.end("the job ended"); follow.end("the job ended", all: true); lookouts.clear(); reading.lock.lock(); reading.liveUntil = .distantPast; reading.lock.unlock()
    watch.lock.lock(); watchRuns += 1; watch.bgra = []; watch.grid = []; watch.looks = []; watch.given = []; past.on = false; past.scenes = []; watch.lock.unlock()
    return ["ok": true, "stopped": true]
}
/// One pixel in grey. In small steps with types: older Swift compilers give up on it as one expression.
@inline(__always) func greyOf(_ b: UInt8, _ g: UInt8, _ r: UInt8) -> Int { let x: Int = Int(b) * 29; let y: Int = Int(g) * 150; let z: Int = Int(r) * 77; return (x + y + z) >> 8 }
/// Every second pixel of a picture in grey: enough to tell whether a spot still looks the same.
func smallGrey(_ b: [UInt8], _ w: Int, _ h: Int) -> [UInt8] {
    let sw = w / 2, sh = h / 2
    var out = [UInt8](repeating: 0, count: sw * sh)
    b.withUnsafeBufferPointer { p in out.withUnsafeMutableBufferPointer { o in
        for y in 0..<sh { for x in 0..<sw { let i: Int = (y * 2 * w + x * 2) * 4; o[y * sw + x] = UInt8(greyOf(p[i], p[i + 1], p[i + 2])) } }
    } }
    return out
}
/// `patch` {x, y, w, h, frame}: how much of that spot (screen points) looks different now than in the picture with that id, 0 to 1.
func watchPatch(_ req: [String: Any]) -> [String: Any] {
    watch.lock.lock(); defer { watch.lock.unlock() }
    let id = Int(num(req["frame"], -1)), w = watch.width, h = watch.height
    if id == watch.keptFrame { return ["ok": true, "known": true, "diff": 0.0, "frameId": id] }
    guard w > 0, watch.pointsW > 0, watch.bgra.count == w * h * 4, let old = watch.looks.last(where: { $0.id == id }), old.w == w / 2, old.h == h / 2 else { return ["ok": true, "known": false] }
    let sx = Double(w) / watch.pointsW, sy = Double(h) / watch.pointsH
    let left: Double = (num(req["x"]) - watch.originX) * sx, top: Double = (num(req["y"]) - watch.originY) * sy
    let wide: Double = num(req["w"]) * sx, high: Double = num(req["h"]) * sy
    let x0: Int = Swift.max(0, Int(left) / 2), y0: Int = Swift.max(0, Int(top) / 2)
    let x1: Int = Swift.min(old.w, x0 + Swift.max(2, Int(wide) / 2)), y1: Int = Swift.min(old.h, y0 + Swift.max(2, Int(high) / 2))
    var n = 0, off = 0
    if x1 > x0 && y1 > y0 { for y in y0..<y1 { for x in x0..<x1 {
        let i: Int = (y * 2 * w + x * 2) * 4
        let l: Int = greyOf(watch.bgra[i], watch.bgra[i + 1], watch.bgra[i + 2]); let was: Int = Int(old.luma[y * old.w + x])
        n += 1; if abs(l - was) > 28 { off += 1 }
    } } }
    return n == 0 ? ["ok": true, "known": false] : ["ok": true, "known": true, "diff": Double(off) / Double(n), "frameId": watch.keptFrame]
}
/// `ocr`: the words in the newest picture, read by macOS on this Mac, for an app that tells nothing of its text. Reading goes on
/// beside the other commands: the answer is `pending` until the words are there, then once the words. `fresh`: of the picture
/// as it is now, not of an older one. `live` (ms): for that long the words are read along while the screen changes, so that
/// they are there already when they are asked for the next time; it takes no more than half of the time.
final class Reading { let lock = NSCondition(); var busy = false; var want = false; var req: [String: Any] = [:]; var done: [String: Any]? = nil; var liveUntil = Date.distantPast }
let reading = Reading()
let readQueue = DispatchQueue(label: "swoopdive.read", qos: .userInitiated)
func watchText(_ req: [String: Any]) throws -> [String: Any] {
    if req["part"] != nil { return try readWords(req) } // a small piece, read at once: for a sign that comes up
    let l = reading.lock; l.lock(); defer { l.unlock() }
    if let live = req["live"] { reading.liveUntil = Date().addingTimeInterval(Swift.min(30, Swift.max(0, num(live) / 1000))) }
    if (req["fresh"] as? Bool) == true { reading.done = nil; reading.want = true; reading.req = req } else if reading.done == nil && !reading.want && !reading.busy { reading.want = true; reading.req = req }
    if reading.want { if reading.busy { l.broadcast() } else { reading.busy = true; readQueue.async { readAlong() } } }
    // Mostly the words are known already, or only a few have changed: a moment here saves the way there and back.
    let until = Date().addingTimeInterval(0.012); while reading.done == nil && l.wait(until: until) {}
    if let d = reading.done { reading.done = nil; return d }
    return ["ok": true, "pending": true]
}
/// What was asked for first; then, for a while, what has changed on the screen.
func readAlong() {
    let l = reading.lock; var rest = 0.0, seen = (run: -1, id: -1, quick: false)
    while true {
        l.lock()
        if !reading.want && Date() < reading.liveUntil { _ = l.wait(until: Date().addingTimeInterval(Swift.max(0.015, rest))) }
        let asked = reading.want, req = reading.req; reading.want = false
        if !asked && Date() >= reading.liveUntil { reading.busy = false; l.unlock(); return }
        l.unlock()
        if !asked { watch.lock.lock(); let id = watch.keptFrame, run = watchRuns; watch.lock.unlock(); if id == 0 || (seen.id == id && seen.run == run && (!seen.quick || !readerReady)) { rest = 0; continue } }
        let t = Date(); var r: [String: Any] = [:]
        autoreleasepool { do { r = try readWords(asked ? req : [:]) } catch { r = ["ok": true, "lines": [[String: Any]](), "error": "\(error)"] } }
        rest = Swift.min(0.25, Date().timeIntervalSince(t)); seen = (Int(num(r["run"], -1)), Int(num(r["frameId"], -1)), r["quick"] as? Bool ?? false)
        if asked { l.lock(); if !reading.want { reading.done = r }; l.broadcast(); l.unlock() }
    }
}
/// Where `find` stands in `line`: any case, accents do not count, and never inside a longer word.
func wordsRange(_ line: String, _ find: String) -> Range<String.Index>? {
    var from = line.startIndex
    while from < line.endIndex, let r = line.range(of: find, options: [.caseInsensitive, .diacriticInsensitive], range: from..<line.endIndex) {
        let before = r.lowerBound > line.startIndex ? line[line.index(before: r.lowerBound)] : " ", after = r.upperBound < line.endIndex ? line[r.upperBound] : " "
        if !(before.isLetter || before.isNumber) && !(after.isLetter || after.isNumber) { return r }
        from = line.index(after: r.lowerBound)
    }
    return nil
}
/// macOS prepares its accurate word reader at the first use after an installation, and that takes about a minute; for some scripts it
/// prepares another one, again half a minute, and meanwhile every reading of that process waits. So a process of its own prepares them
/// all (`--reader`); until it says so the quick reader reads: it needs no preparation, and may take a letter for another.
var readerLoaded = false
var readerReady = false // the accurate one, for Latin letters
var readerAll = false   // and for every other script
func readSample(_ words: String, all: Bool) {
    let w = 640, h = 416
    guard let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return }
    c.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1)); c.fill(CGRect(x: 0, y: 0, width: w, height: h))
    c.textPosition = CGPoint(x: 40, y: 200); CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string: words, attributes: [.font: NSFont.systemFont(ofSize: 28), .foregroundColor: NSColor.black])), c)
    guard let img = c.makeImage() else { return }
    let ask = VNRecognizeTextRequest(); ask.recognitionLevel = .accurate; ask.usesLanguageCorrection = false
    if all, #available(macOS 13.0, *) { ask.automaticallyDetectsLanguage = true }
    try? VNImageRequestHandler(cgImage: img, options: [:]).perform([ask])
}
let readerScripts = ["SwoopDive reads this 1969", "你好世界 设置", "こんにちは世界", "안녕하세요 세계", "Привет мир", "مرحبا بالعالم", "नमस्ते दुनिया", "สวัสดีชาวโลก"]
/// One at a time on this computer: many short jobs in a row would each leave such a process behind, all of them asking macOS for the same
/// work, and it does one after the other. The first goes on to its end, also alone, because what it has prepared stays for the next ones;
/// one that waits for its turn goes when the helper that wanted it has gone.
func runReader() -> Never {
    setvbuf(stdout, nil, _IOLBF, 0)
    let turn = open((NSTemporaryDirectory() as NSString).appendingPathComponent("swoopdive-reader.lock"), O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
    if turn >= 0 { while flock(turn, LOCK_EX | LOCK_NB) != 0 { if errno != EWOULDBLOCK && errno != EINTR { break }; if getppid() == 1 { exit(0) }; usleep(300_000) } }
    alarm(600)
    readSample(readerScripts[0], all: false); print("latin")
    for w in readerScripts { autoreleasepool { readSample(w, all: true) } }; print("all"); exit(0)
}
func loadReader() {
    if readerLoaded { return }
    readerLoaded = true
    DispatchQueue.global(qos: .userInitiated).async {
        let p = Process(), out = Pipe(); p.executableURL = Bundle.main.executableURL ?? URL(fileURLWithPath: CommandLine.arguments[0]); p.arguments = ["--reader"]; p.standardOutput = out; p.standardInput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { readSample(readerScripts[0], all: false); readerReady = true; return }
        var text = ""
        while true {
            let d = out.fileHandleForReading.availableData; if d.isEmpty { break }; text += String(decoding: d, as: UTF8.self)
            if !readerReady, text.contains("latin") { readSample(readerScripts[0], all: false); readerReady = true }
            if text.contains("all") { readerAll = true; break }
        }
        if !readerReady { readSample(readerScripts[0], all: false); readerReady = true } // the other process could not: then here
    }
}
/// `menus`: the titles in the menu bar of the app and, when one is open, its items (and those of an open submenu), each with its place.
/// The menus of the app SwoopDive works in are opened for SwoopDive alone, whether that app is in front or not: each entry has the place
/// where it would be, the overlay shows them there with the pointer on the chosen one, and the choice is made through accessibility.
/// Never open the app's own menu from outside: its loop can outlive the menu, and then the app takes no click any more until it is quit.
struct MenuPlace { let el: AXUIElement; let title: String; let enabled: Bool; let box: CGRect; let bar: Bool; let more: Bool; let mark: Bool }
var ownMenu: [AXUIElement] = []
var ownMenuOf: pid_t = 0
func ownMenuPlaces() -> [MenuPlace] { let all = barPlaces(); return kept.map { keptMenu(all, $0) } ?? all }
func barPlaces() -> [MenuPlace] {
    if ownMenuOf != ownApp { ownMenu = []; ownMenuOf = ownApp }
    guard let mb = axAttr(axApp(NSRunningApplication(processIdentifier: ownApp) ?? NSRunningApplication.current), kAXMenuBarAttribute) else { return [] }
    let screen = CGDisplayBounds(CGMainDisplayID()); var out: [MenuPlace] = []; var x = 10.0
    for el in readNode(mb as! AXUIElement).children.prefix(40) {
        let n = readNode(el); let w = Double(n.title.count) * 8 + 20
        let f = n.frame.flatMap { $0.width > 4 && $0.height > 4 ? $0 : nil } ?? CGRect(x: x, y: 0, width: w, height: 24)
        x = f.maxX
        if !n.title.isEmpty { out.append(MenuPlace(el: el, title: n.title, enabled: n.enabled, box: f, bar: true, more: true, mark: false)) }
    }
    for (k, holder) in ownMenu.enumerated() {
        guard let from = out.first(where: { CFEqual($0.el, holder) }) else { ownMenu = Array(ownMenu[..<k]); break }
        var items: [(AXUIElement, AXNode)] = []
        for menu in readNode(holder).children.prefix(2) { for i in readNode(menu).children.prefix(200) { let n = readNode(i); if !n.title.isEmpty { items.append((i, n)) } } }
        let top = from.bar ? from.box.maxY : from.box.minY, width = 240.0
        let left = from.bar ? from.box.minX : from.box.maxX + width > screen.maxX ? from.box.minX - width : from.box.maxX
        let start = Swift.max(screen.minY + 24, Swift.min(top, screen.maxY - Double(items.count) * 22)), row = Swift.min(22, (screen.maxY - start) / Double(Swift.max(1, items.count)))
        for (j, (el, n)) in items.enumerated() {
            out.append(MenuPlace(el: el, title: n.title, enabled: n.enabled, box: CGRect(x: Swift.min(left, screen.maxX - width), y: start + Double(j) * row, width: width, height: row), bar: false, more: !n.children.isEmpty, mark: !axString(axAttr(el, "AXMenuItemMarkChar")).isEmpty))
        }
    }
    return out
}
func ownMenuClick(_ p: CGPoint) throws -> [String: Any] {
    guard let at = ownMenuPlaces().last(where: { $0.box.contains(p) }) else { throw bad("no_menu", "that menu is not open any more") }
    if !at.enabled { throw bad("disabled", "\"\(at.title)\" cannot be chosen now") }
    if at.more {
        if at.bar { ownMenu = [at.el] } else { let k = ownMenu.lastIndex { h in readNode(h).children.contains { m in readNode(m).children.contains { CFEqual($0, at.el) } } } ?? ownMenu.count - 1; ownMenu = Array(ownMenu.prefix(k + 1)) + [at.el] }
        return ["ok": true, "menu": at.title]
    }
    ownMenu = []
    let err = AXUIElementPerformAction(at.el, kAXPressAction as CFString)
    if err != .success && err != .cannotComplete { throw bad("ax_error", "could not choose \"\(at.title)\" (AXError \(err.rawValue))") } // cannotComplete: a dialog it opened is still waiting
    openedAt = Date()
    return ["ok": true, "chosen": at.title]
}
func menuItems(_ req: [String: Any]) throws -> [String: Any] {
    try requireTrust()
    if beside, ownApp > 0, text(req["app"]).isEmpty || runningApp(text(req["app"]))?.processIdentifier == ownApp {
        let places = ownMenuPlaces()
        return ["ok": true, "own": true, "items": places.map { ["title": String($0.title.prefix(120)), "x": Int($0.box.minX), "y": Int($0.box.minY), "w": Int($0.box.width), "h": Int($0.box.height), "enabled": $0.enabled, "bar": $0.bar, "beside": true, "more": $0.more, "mark": $0.mark] as [String: Any] }, "app": appInfo(NSRunningApplication(processIdentifier: ownApp))]
    }
    let name = text(req["app"])
    guard let ra = name.isEmpty ? frontApp() : try targetApp(req) else { throw bad("no_front", "no frontmost app") }
    var items: [[String: Any]] = []; let deadline = Date().addingTimeInterval(0.6)
    func add(_ n: AXNode, bar: Bool) {
        guard let f = n.frame, f.width > 0, f.height > 0, !n.title.isEmpty else { return }
        items.append(["title": String(n.title.prefix(120)), "x": Int(f.minX), "y": Int(f.minY), "w": Int(f.width), "h": Int(f.height), "enabled": n.enabled, "bar": bar])
    }
    func open(_ holder: AXNode, _ depth: Int) {
        if depth > 5 { return }
        for menu in holder.children.prefix(4) { for i in readNode(menu).children.prefix(300) {
            if Date() > deadline { return }
            let n = readNode(i); add(n, bar: false)
            if !n.children.isEmpty, (axAttr(i, kAXSelectedAttribute) as? Bool) == true { open(n, depth + 1) }
        } }
    }
    if let mb = axAttr(axApp(ra), kAXMenuBarAttribute) { for el in readNode(mb as! AXUIElement).children.prefix(40) {
        let n = readNode(el); add(n, bar: true)
        if (axAttr(el, kAXSelectedAttribute) as? Bool) == true { open(n, 0) }
    } }
    return ["ok": true, "items": items, "app": appInfo(ra)]
}
/// What was read last, and the picture it was read from: the next time only what looks different has to be read again. In memory only.
struct ReadLine { let word: VNRecognizedText; let box: CGRect; let part: CGRect } // both in pixels of the whole picture; `part`: the piece it was read in
struct PageRead { let run: Int; let id: Int; let bgra: [UInt8]; let w: Int; let h: Int; var lines: [ReadLine]; var sought: String }
var lastRead: PageRead? = nil
var watchRuns = 0
/// The places (pixels) where two pictures of the same size differ, close ones together; nil when it is so much that all is read again.
func changedPlaces(_ a: [UInt8], _ b: [UInt8], _ w: Int, _ h: Int) -> [CGRect]? {
    let tw = 64, th = 16, cols = (w + tw - 1) / tw
    var places: [CGRect] = []
    a.withUnsafeBytes { pa in b.withUnsafeBytes { pb in
        var y = 0
        while y < h {
            let end = Swift.min(h, y + th); var dirty = [Bool](repeating: false, count: cols), some = false
            for row in y..<end {
                let at = row * w * 4
                if memcmp(pa.baseAddress! + at, pb.baseAddress! + at, w * 4) == 0 { continue }
                for c in 0..<cols where !dirty[c] {
                    let x = c * tw, n = (Swift.min(w, x + tw) - x) * 4
                    if memcmp(pa.baseAddress! + at + x * 4, pb.baseAddress! + at + x * 4, n) != 0 { dirty[c] = true; some = true }
                }
            }
            if some {
                var c = 0
                while c < cols {
                    if !dirty[c] { c += 1; continue }
                    var e = c; while e + 1 < cols && (dirty[e + 1] || (e + 2 < cols && dirty[e + 2])) { e += 1 }
                    places.append(CGRect(x: c * tw, y: y, width: Swift.min(w, (e + 1) * tw) - c * tw, height: end - y)); c = e + 1
                }
            }
            y = end
        }
    } }
    return joined(places, w, h)
}
/// Places that touch or nearly touch become one; at most five are left.
func joined(_ all: [CGRect], _ w: Int, _ h: Int) -> [CGRect]? {
    var out: [CGRect] = []
    for r in all {
        var one = r; var again = true
        while again { again = false; for (i, o) in out.enumerated() where o.insetBy(dx: -96, dy: -18).intersects(one) { one = one.union(o); out.remove(at: i); again = true; break } }
        out.append(one)
    }
    while out.count > 5 {
        var best = (i: 0, j: 1, more: CGFloat.infinity)
        for i in 0..<out.count { for j in (i + 1)..<Swift.max(i + 1, out.count) { let u = out[i].union(out[j]); let more = u.width * u.height - out[i].width * out[i].height - out[j].width * out[j].height; if more < best.more { best = (i, j, more) } } }
        let u = out[best.i].union(out[best.j]); out.remove(at: best.j); out.remove(at: best.i); out.append(u)
    }
    let area = out.reduce(CGFloat(0)) { $0 + $1.width * $1.height }
    return area > CGFloat(w * h) * 0.45 ? nil : out
}
func readPart(_ img: CGImage, _ part: CGRect, find: String, quick: Bool = false) throws -> [ReadLine] {
    guard let piece = part.width >= CGFloat(img.width) && part.height >= CGFloat(img.height) ? img : img.cropping(to: part) else { return [] }
    let ask = VNRecognizeTextRequest()
    ask.recognitionLevel = quick ? .fast : .accurate; ask.usesLanguageCorrection = false
    if !quick, readerAll, #available(macOS 13.0, *) { ask.automaticallyDetectsLanguage = true }
    if !find.isEmpty { ask.customWords = [find] }
    try VNImageRequestHandler(cgImage: piece, options: [:]).perform([ask])
    return (ask.results ?? []).prefix(400).compactMap { o in
        guard let t = o.topCandidates(1).first, t.confidence >= 0.3 else { return nil }
        let b = o.boundingBox
        return ReadLine(word: t, box: CGRect(x: part.minX + b.minX * part.width, y: part.minY + (1 - b.maxY) * part.height, width: b.width * part.width, height: b.height * part.height), part: part)
    }
}
func readWords(_ req: [String: Any]) throws -> [String: Any] {
    watch.lock.lock()
    let w = watch.width, h = watch.height, bytes = watch.bgra, pw = watch.pointsW, ph = watch.pointsH, ox = watch.originX, oy = watch.originY, id = watch.keptFrame, run = watchRuns
    let masks = masked(req) // password fields and hidden windows stay out of it, as they stay out of the pictures
    watch.lock.unlock()
    guard w > 0, h > 0, bytes.count == w * h * 4, let data = CGDataProvider(data: Data(bytes) as CFData),
          let img = CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue), provider: data, decode: nil, shouldInterpolate: false, intent: .defaultIntent) else { throw bad("no_frame", "no frame yet") }
    // `find`: where exactly these words stand inside a line, as words of their own.
    let find = text(req["find"]).trimmingCharacters(in: .whitespacesAndNewlines)
    let all = CGRect(x: 0, y: 0, width: w, height: h), quick = !readerReady || (req["quick"] as? Bool) == true; if quick { loadReader() }
    let piece = (req["part"] as? [String: Any]).map { CGRect(x: (num($0["x"]) - ox) * Double(w) / Swift.max(1, pw), y: (num($0["y"]) - oy) * Double(h) / Swift.max(1, ph), width: num($0["w"]) * Double(w) / Swift.max(1, pw), height: num($0["h"]) * Double(h) / Swift.max(1, ph)).intersection(all).integral }
    var lines: [ReadLine]? = nil, parts = -1, sought = ""
    if let p = piece { lines = p.isNull || p.width < 8 || p.height < 8 ? [] : try readPart(img, p, find: find, quick: quick); sought = find }
    else if !quick, (req["whole"] as? Bool) != true, let old = lastRead, old.run == run, old.w == w, old.h == h, let changed = changedPlaces(old.bgra, bytes, w, h) {
        // A line that is touched is read again as a whole, with a little air around it.
        var places = changed.map { $0.insetBy(dx: -24, dy: -10) }
        for _ in 0..<3 { places = places.map { p in old.lines.reduce(p) { $1.box.intersects(p) ? $0.union($1.box.insetBy(dx: -8, dy: -6)) : $0 } } }
        places = places.map { p in var q = p; if q.height < 64 { q = q.insetBy(dx: 0, dy: (q.height - 64) / 2) }; if q.width < 200 { q = q.insetBy(dx: (q.width - 200) / 2, dy: 0) }; return q.intersection(all).integral }
        if let last = joined(places, w, h) {
            var now = old.lines.filter { l in !last.contains { $0.intersects(l.box) } }
            for p in last { now += try readPart(img, p.intersection(all), find: "") }
            lines = now.sorted { abs($0.box.midY - $1.box.midY) > 8 ? $0.box.midY < $1.box.midY : $0.box.minX < $1.box.minX }; parts = last.count; sought = last.isEmpty ? old.sought : ""
        }
    }
    // A name that the first look did not give is looked for once more with that name in mind.
    if piece == nil, let l = lines, !find.isEmpty, sought != find, !l.contains(where: { wordsRange($0.word.string, find) != nil }) { lines = nil }
    let got = try lines ?? readPart(img, all, find: find, quick: quick); if lines == nil { sought = find }
    if !quick, piece == nil { lastRead = PageRead(run: run, id: id, bgra: bytes, w: w, h: h, lines: got, sought: sought) }
    let kx = pw / Double(w), ky = ph / Double(h)
    let told: [[String: Any]] = got.prefix(400).compactMap { l in
        let r = CGRect(x: ox + l.box.minX * kx, y: oy + l.box.minY * ky, width: l.box.width * kx, height: l.box.height * ky), t = l.word
        if masks.contains(where: { $0.intersects(r) }) { return nil }
        var line: [String: Any] = ["text": t.string, "x": Int(r.minX), "y": Int(r.minY), "w": Int(r.width), "h": Int(r.height)]
        if !find.isEmpty, let at = wordsRange(t.string, find), let box = try? t.boundingBox(for: at)?.boundingBox {
            line["mx"] = Int(ox + (l.part.minX + box.minX * l.part.width) * kx); line["my"] = Int(oy + (l.part.minY + (1 - box.maxY) * l.part.height) * ky)
            line["mw"] = Swift.max(1, Int(box.width * l.part.width * kx)); line["mh"] = Swift.max(1, Int(box.height * l.part.height * ky))
            line["whole"] = t.string.filter { $0.isLetter || $0.isNumber }.count == find.filter { $0.isLetter || $0.isNumber }.count
        }
        if let c = inkOf(bytes, w, h, l.box) { line["ink"] = c }
        return line
    }
    return ["ok": true, "lines": told, "frameId": id, "run": run, "parts": parts, "quick": quick]
}
/// The color a line is painted in, when it is a color: the ground is what most of the line's box looks like, the ink what differs from it
/// most. Black, white and gray words, and those that nobody could call colored, say nothing.
func inkOf(_ px: [UInt8], _ w: Int, _ h: Int, _ box: CGRect) -> [Int]? {
    let r = box.integral.intersection(CGRect(x: 0, y: 0, width: w, height: h)); guard r.width >= 6, r.height >= 6 else { return nil }
    let x0 = Int(r.minX), y0 = Int(r.minY), bw = Int(r.width), bh = Int(r.height), sx = Swift.max(1, bw / 90), sy = Swift.max(1, bh / 24)
    var dots: [(Int, Int, Int)] = []; dots.reserveCapacity(2400); var many: [Int: Int] = [:]
    for y in stride(from: y0, to: y0 + bh, by: sy) { for x in stride(from: x0, to: x0 + bw, by: sx) {
        let k = (y * w + x) * 4, c = (Int(px[k + 2]), Int(px[k + 1]), Int(px[k])); dots.append(c); many[(c.0 >> 4) << 8 | (c.1 >> 4) << 4 | c.2 >> 4, default: 0] += 1
    } }
    guard let top = many.max(by: { $0.value < $1.value })?.key else { return nil }; let g = ((top >> 8) * 16 + 8, (top >> 4 & 15) * 16 + 8, (top & 15) * 16 + 8)
    let far = dots.map { abs($0.0 - g.0) + abs($0.1 - g.1) + abs($0.2 - g.2) }; guard let most = far.max(), most > 90 else { return nil }
    var a = 0, b = 0, c = 0, n = 0; for (i, d) in far.enumerated() where d * 5 >= most * 4 { a += dots[i].0; b += dots[i].1; c += dots[i].2; n += 1 }
    guard n > 0 else { return nil }; let ink = [a / n, b / n, c / n]; return ink.max()! - ink.min()! >= 60 ? ink : nil
}
func watchStatus() -> [String: Any] {
    var dark = darkLately(); if dark == "locked" { reflex.end("the screen is locked") }; watch.lock.lock(); defer { watch.lock.unlock() }
    // A stream that goes on behind the lock would show what was there before: it ends here, and the next one begins with a new picture.
    if dark == "locked", watchStream != nil, watch.ended.isEmpty, #available(macOS 12.3, *) { (watchStream as? SCStream)?.stopCapture { _ in }; streamOver("locked") }
    if dark == "locked", watch.ended == "user" { watch.ended = "locked" } // the lock came a moment after the end that it caused
    if dark == "asleep", watch.ended.isEmpty { dark = "" } // see `darkLately`
    let now = Date(); var asks: [String: Any] = [:]; if let q = Asker.open() { asks["asks"] = q }
    return asks.merging(["ok": true, "watching": watchStream != nil && watch.ended.isEmpty, "ended": watch.ended, "dark": dark, "frames": watch.frames, "changedCells": watch.changedCells,
            "stillMs": Int(now.timeIntervalSince(watch.lastChangeAt) * 1000), "frameAgeMs": watch.frames > 0 ? Int(now.timeIntervalSince(watch.lastFrameAt) * 1000) : -1,
            "fps": watch.fps, "width": watch.width, "height": watch.height, "pointsWidth": watch.pointsW, "pointsHeight": watch.pointsH, "originX": watch.originX, "originY": watch.originY, "error": watch.error,
            "changeId": watch.changeFrame, "frameId": watch.keptFrame, "capturedAt": Int(watch.keptAt.timeIntervalSince1970 * 1000)]) { $1 }
}

// MARK: - Hit test (the live mode's grounding)
// `hit` {x, y[, pid]}: the accessibility element under a screen point, read once, held as a one-element
// snapshot so `ax_node` can press it by its own action. The live planner names pixels of a frame; this
// snaps the pixel to the control under it when there is one (the one place SwoopDive can be more exact
// than a pixel click).
/// An app asked about its own Open or Save window answers with the outer frame: another process draws what is inside. The system
/// knows the button; where another window covers it on the person's screen, the way down through the children does.
func insideFrame(_ el: AXUIElement, _ p: CGPoint, _ pid: pid_t) -> AXUIElement {
    let frames: Set<String> = ["AXWindow", "AXSheet", "AXSplitGroup"]
    guard frames.contains(axString(axAttr(el, kAXRoleAttribute))) else { return el }
    let all = AXUIElementCreateSystemWide(); AXUIElementSetMessagingTimeout(all, 0.5)
    var hit: AXUIElement? = nil, owner: pid_t = 0
    if AXUIElementCopyElementAtPosition(all, Float(p.x), Float(p.y), &hit) == .success, let e = hit, AXUIElementGetPid(e, &owner) == .success, owner == pid { if CFEqual(e, el) || !frames.contains(axString(axAttr(e, kAXRoleAttribute))) { return e } } // both say the same: there is nothing else at that place, as in a program that draws everything itself
    var at = el; let from = Date()
    for _ in 0..<16 where -from.timeIntervalSinceNow < 0.25 {
        let under = ((axAttr(at, kAXChildrenAttribute) as? [AXUIElement]) ?? []).prefix(80).filter { readNode($0).frame?.contains(p) == true }
        guard let next = under.last else { break }
        at = next
    }
    return at
}
func axHit(_ req: [String: Any]) throws -> [String: Any] {
    try requireTrust()
    if Asker.at(point(req)) != nil { return ["ok": true, "hit": false, "asks": true, "app": appInfo(frontApp())] } // whose window it is, and nothing of what stands in it
    let x = Float(num(req["x"])), y = Float(num(req["y"]))
    let pid = Int(num(req["pid"], 0)) > 0 ? Int(num(req["pid"], 0)) : beside ? Int(dockApp(point(req)) != nil ? dockPid() : windowAt(point(req))?.pid ?? 0) : 0
    let over = brittle.isEmpty || !NSWorkspace.shared.runningApplications.contains(where: { brittle.contains(($0.bundleIdentifier ?? "").lowercased()) }) ? nil : windowAt(point(req))
    if let w = over, isBrittle(w.pid), pid == 0 || pid == Int(w.pid), let ra = NSRunningApplication(processIdentifier: w.pid) { // its window, by the system's own list: the program is not asked
        let node: [String: Any] = ["i": 0, "p": -1, "d": 0, "role": "AXWindow", "x": Int(w.box.minX.rounded()), "y": Int(w.box.minY.rounded()), "w": Int(w.box.width.rounded()), "h": Int(w.box.height.rounded())]
        return ["ok": true, "hit": true, "node": node, "pid": Int(w.pid), "app": appInfo(ra)]
    }
    let root: AXUIElement = pid > 0 ? AXUIElementCreateApplication(pid_t(pid)) : AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(root, 1.0)
    var hitEl: AXUIElement? = nil
    let err = AXUIElementCopyElementAtPosition(root, x, y, &hitEl)
    if let k = kept { hitEl = keptAt(err == .success ? hitEl : nil, point(req), k) }
    guard err == .success || kept != nil, let found = hitEl else {
        // Nothing under the point: still say which app is in front, so the caller's grant and gate have a name.
        var miss: [String: Any] = ["ok": true, "hit": false, "code": "\(err.rawValue)"]
        if let fa = frontApp() { miss["app"] = appInfo(fa); miss["pid"] = Int(fa.processIdentifier) }
        return miss
    }
    let el = pid > 0 ? insideFrame(found, point(req), pid_t(pid)) : found
    let n = readNode(el)
    var owner: pid_t = 0
    AXUIElementGetPid(el, &owner)
    let acts = actionsMatter(n) ? actionNames(el) : []
    let snap = storeSnapshot([el])
    var node = snapNodeDict(n, index: 0, parent: -1, depth: 0, focused: false, actions: acts)
    node["snap"] = snap
    var out: [String: Any] = ["ok": true, "hit": true, "snap": snap, "node": node, "pid": Int(owner)]
    if owner > 0, let ra = NSRunningApplication(processIdentifier: owner) { out["app"] = appInfo(ra); if ra.activationPolicy != .regular { out["agent"] = true } } // a window that lies over the others and never makes its program the one in front, like that for the password of the Mac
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
    let frameId = watch.keptFrame, keptAt = watch.keptAt, masks = masked(req), names = Veil.names(veiled())
    watch.lock.unlock()
    guard w > 0, h > 0, bytes.count == w * h * 4 else { throw bad("no_frame", "no frame yet") }
    // A glance of the quick eyes is kept small and apart, so that it does not take the place of the pictures the AI aims at.
    if req["glance"] as? Bool == true { follow.glanced(frameId, bytes, w, h) } else if watch.looks.last?.id != frameId {
        let grey = smallGrey(bytes, w, h)
        watch.lock.lock(); watch.looks.append((id: frameId, luma: grey, w: w / 2, h: h / 2)); if watch.looks.count > 6 { watch.looks.removeFirst() }; watch.given.append((id: frameId, bgra: bytes, w: w, h: h, at: Date())); if watch.given.count > 2 { watch.given.removeFirst() }; watch.lock.unlock()
    }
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
    func rects(_ v: [CGRect]) -> [(Int, Int, Int, Int)] {
        v.compactMap { r in
            let x = r.minX - ox, y = r.minY - oy, rw = r.width, rh = r.height
            if rw <= 0 || rh <= 0 { return nil }
            return (Swift.max(0, Int(x * sx) - 1), Swift.max(0, Int(y * sy) - 1), Swift.min(w, Int((x + rw) * sx) + 1), Swift.min(h, Int((y + rh) * sy) + 1))
        }
    }
    func black(_ x: Int, _ y: Int) { let i = (y * w + x) * 4; dst[i] = 0; dst[i + 1] = 0; dst[i + 2] = 0 }
    let keep = rects(((req["keep"] as? [[String: Any]]) ?? []).map { CGRect(x: num($0["x"]), y: num($0["y"]), width: num($0["w"]), height: num($0["h"])) })
    if !keep.isEmpty {
        for y in 0..<h { for x in 0..<w where !keep.contains(where: { x >= $0.0 && x < $0.2 && y >= $0.1 && y < $0.3 }) { black(x, y) } }
    }
    for m in rects(masks) { for y in m.1..<Swift.max(m.1, m.3) { for x in m.0..<Swift.max(m.0, m.2) { black(x, y) } } }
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
    var res: [String: Any] = ["ok": true, "jpeg": jpeg.base64EncodedString(), "width": outW, "height": outH, "pointsWidth": rw, "pointsHeight": rh, "originX": rx, "originY": ry, "scale": rw > 0 ? Double(outW) / rw : 1,
            "frameId": frameId, "capturedAt": Int(keptAt.timeIntervalSince1970 * 1000)]
    if !names.isEmpty { res["hidden"] = names }; return res
}

// MARK: - Input monitor (`--monitor`)
//
// A second, separate helper process whose only job is to watch the user's own input through a
// listen-only session event tap and report it at once on stdout, one JSON line per event:
//   {"evt":"input","kind":"key|mouse|click|scroll","t":<ms>}      the user touched the keyboard or mouse
//   {"evt":"stop","why":"esc2","t":<ms>}                           Escape twice within a second
// Events posted by the helper itself carry AKRON_MARK and are ignored, so SwoopDive's own clicks and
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

let HANDS: Set<String> = ["click", "drag", "down", "scroll", "turn", "type", "paste", "key", "react_start", "ax_press", "activate", "hand"]
/// Beside the person, in an app of its own, or with their pointer: as the request says.
func takesSide(_ req: [String: Any]) {
    let cmd = text(req["cmd"])
    if let b = req["beside"] as? NSNumber { hostPid = pid_t((req["host"] as? NSNumber)?.int32Value ?? 0); if !beside { beside = true; ownApp = pid_t(b.intValue) } } else if beside, cmd != "ping" { if let a = awake { sleepAgain(a.pid, a.win); awake = nil }; beside = false; ownApp = 0; raised = 0; away = false }
    if beside, ownApp <= 0 || NSRunningApplication(processIdentifier: ownApp)?.isTerminated ?? true { ownApp = realFront()?.processIdentifier ?? 0 }
}
/// What moves and what is drawn on the screen: it only looks, and sets nothing of the hand's.
func shapesFor(_ req: [String: Any]) throws -> [String: Any] {
    if let q = req["page"] as? [String: Any] { steeredPage = num(q["pid"]) > 0 ? Reflex.pageAt(pid_t(Int(num(q["pid"]))), CGPoint(x: num(q["x"]), y: num(q["y"]))) : nil }
    if let boxes = req["cuts"] as? [Any] { return try cutsNow(boxes) }
    var seen = try shapesNow((req["all"] as? Bool) == true, marks: (req["marks"] as? Bool) == true)
    if req["page"] != nil { seen["page"] = steeredPage != nil } // false: the browser did not say; it can be asked again
    if (req["stays"] as? Bool) == true, let p = steeredPage, Reflex.isGone(p) { seen["gone"] = true }
    return seen
}
func handle(_ req: [String: Any]) throws -> [String: Any] {
    let cmd = text(req["cmd"])
    if HANDS.contains(cmd) || (cmd == "ax_node" && !["refresh", "show", "text"].contains(text(req["action"]))), darkLately() == "locked" { throw bad("locked", "the screen is locked") } // whatever was meant for a program would go to the field for the password
    if HANDS.contains(cmd), cmd != "type" { letThemArrive() }
    // Background mode: a request that names a pid has its events delivered to that process only.
    realKeys = req["real"] as? Bool ?? false
    if let n = req["pid"] as? NSNumber, n.intValue > 0 { targetPid = pid_t(n.intValue) } else { targetPid = nil }
    // `beside`: the app SwoopDive worked in, for a helper that has just taken over from another; 0 is the one in front.
    aimed = nil; defer { if cmd != "down", !player.down { arrow.back() } }
    var pointerWas: CGPoint? = nil; defer { if let p = pointerWas { sleepMs(40); CGWarpMouseCursorPosition(p) } } // the person's own arrow goes back to where it was
    takesSide(req)
    Asker.leave = req["leave"] as? Bool == true; Asker.barred = false; try Asker.may(cmd, req)
    var onBar = false // a click at a point of the menu bar, while that is the one of SwoopDive's app
    if cmd == "type", req["back"] as? Bool == true { Stay.goBack(text(req["into"])) }
    if beside, targetPid == nil, ["click", "down", "up", "drag", "scroll", "move", "type", "key"].contains(cmd) {
        comeForward()
        let was = isRealFront(ownApp) ? ownApp : Asker.inFront() ?? realFront()?.processIdentifier ?? 0
        if req["menu"] as? Bool == true { guardFront(was); wake(ownApp, keyWindow()) }
        else if cmd == "type" || cmd == "key" {
            if !ownMenu.isEmpty { ownMenu = []; if cmd == "key", ["escape", "esc"].contains(text(req["combo"]).lowercased()) { return ["ok": true] } }
            if Asker.stillOpen(), let q = Asker.byHand { if !Asker.hasKeys(q.pid) { throw bad("no_keys", "the window that was clicked last does not have the keyboard: nothing was typed. Look, and click into its field first") } } else { let w = keyWindow(); targetPid = keyPid(w); wake(ownApp, w) } } else if cmd == "click", point(req).y < 38, isRealFront(ownApp), ownMenuPlaces().contains(where: { $0.bar && $0.box.contains(point(req)) }) { onBar = true } else if cmd != "click" || dockApp(point(req)) == nil { ownMenu = []; let before = ownApp; try aim(point(req)); targetPid = aimed?.pid; if before != ownApp { recover(); comeForward() }
            if Asker.handles(aimed), let w = aimed { if ["click", "down", "drag"].contains(cmd) { Asker.byHand = (w.id, w.pid) }; pointerWas = CGEvent(source: nil)?.location; aimed = nil; targetPid = nil } else if ["click", "down", "drag"].contains(cmd) { Asker.byHand = nil } }
        guardFront(was)
    }
    switch cmd {
    case "person": // the app the person has in front, whatever SwoopDive works in
        return ["ok": true, "front": appInfo(realFront()), "asks": Asker.inFront() != nil]
    case "activity":
        return activity(req)
    case "ping":
        refreshLayout()
        return ["ok": true, "version": HELPER_VERSION, "trusted": AXIsProcessTrusted(), "layout": layoutId, "pid": Int(getpid())]
    case "trusted":
        return ["ok": true, "trusted": AXIsProcessTrusted()]
    case "browser": // the person's default browser: what opens a web address
        guard let link = URL(string: "https://example.com"), let url = NSWorkspace.shared.urlForApplication(toOpen: link) else { return ["ok": true, "name": ""] }
        return ["ok": true, "name": url.deletingPathExtension().lastPathComponent, "bundleId": Bundle(url: url)?.bundleIdentifier ?? ""]
    case "caret":
        return caretPlace()
    case "list_at":
        return ["ok": true, "open": listAt(CGRect(x: num(req["x"]), y: num(req["y"]), width: num(req["w"]), height: num(req["h"])), pid: pid_t(num(req["pid"])))]
    case "front":
        return ["ok": true, "front": appInfo(frontApp()), "secureInput": IsSecureEventInputEnabled()]
    case "activate":
        guard let ra = runningApp(text(req["app"])), !text(req["app"]).isEmpty else { throw bad("not_running", "app not running: \(text(req["app"]))") }
        if beside {
            let el = AXUIElementCreateApplication(ra.processIdentifier); AXUIElementSetMessagingTimeout(el, 1)
            if ra.isHidden { AXUIElementSetAttributeValue(el, kAXHiddenAttribute as CFString, kCFBooleanFalse) }
            let shows = { windowsNow().contains { $0.pid == ra.processIdentifier && $0.layer == 0 && $0.box.width > 60 && $0.box.height > 60 } }
            if !shows(), let all = axAttr(el, kAXWindowsAttribute) as? [AXUIElement], let w = all.first { AXUIElementSetAttributeValue(w, kAXMinimizedAttribute as CFString, kCFBooleanFalse) }
            var waited = 0.0; let limit = Swift.min(8000, num(req["waitMs"], 700))
            while waited < limit && !shows() { sleepMs(25); waited += 25 }
            if !shows() { throw bad("no_window", "\(ra.localizedName ?? "The app") has no window on this screen") }
            let was = ownApp; ownApp = ra.processIdentifier
            if was != ownApp { recover() }
            comeForward()
            return ["ok": true, "front": appInfo(ra), "beside": true, "was": was == ownApp]
        }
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
    case "click" where beside && (onBar || req["menu"] as? Bool == true):
        return try ownMenuClick(point(req))
    case "click":
        if beside, aimed == nil, let url = dockApp(point(req)) { // an icon in the Dock: that app opens beside the person too
            let cfg = NSWorkspace.OpenConfiguration(); cfg.activates = false
            let sem = DispatchSemaphore(value: 0); var ra: NSRunningApplication? = nil
            NSWorkspace.shared.openApplication(at: url, configuration: cfg) { a, _ in ra = a; sem.signal() }
            _ = sem.wait(timeout: .now() + 4)
            if ra == nil { turnRunLoop(); ra = NSWorkspace.shared.runningApplications.first { $0.bundleURL?.standardizedFileURL == url.standardizedFileURL } }
            if let a = ra { ownApp = a.processIdentifier; recover(); comeForward() }
            return ["ok": true, "opened": appInfo(ra)]
        }
        glide(req)
        held = holdKeys(text(req["hold"])); pressModifiers(held); defer { if targetPid == nil, !beside { releaseModifiers(held) } else if realKeys, !held.isEmpty { sleepMs(25); let was = targetPid; if targetPid == nil { targetPid = ownApp }; releaseModifiers(held); targetPid = was }; held = [] }
        let menus = openMenuWindows(), onMenu = menus.contains { $0.box.contains(point(req)) }
        clickAt(point(req), button: mouseButton(text(req["button"])), clicks: Int(num(req["clicks"], 1)), press: num(req["pressMs"], 0))
        // A menu blinks and fades after a choice, and until it is gone it swallows the next click. A submenu opening is the end of the wait too.
        if onMenu {
            var over = false
            for _ in 0..<35 { let now = openMenuWindows(); if now.isEmpty || now.count > menus.count { over = true; break }; sleepMs(16) }
            if !over { let still = Set(openMenuWindows().map { $0.id }); if floats.count > 200 { floats = [] }; for w in menus where still.contains(w.id) { floats.insert(w.id) } }
        }
        return ["ok": true]
    case "shapes":
        return try shapesFor(req)
    case "react_start":
        try requireTrust()
        if text(req["to"]) == "follow" { if text(req["keep"]).isEmpty { reflex.end("another one began") }; return try follow.start(req) }
        follow.end("another one began"); follow.mine = false
        return try reflex.start(req)
    case "spots_set": try requireTrust(); return try lookouts.set(req)
    case "spots_clear": lookouts.clear(text(req["rule"])); return ["ok": true]
    case "spots_hold": return lookouts.hold(num(req["ms"], 0), back: text(req["until"]) == "back")
    case "past": // whether the last pictures are kept: only while a job listens to the sound
        watch.lock.lock(); past.on = (req["on"] as? Bool) == true; past.scenes = []; movers.kept = []; if past.on, watch.width > 0, watch.bgra.count == watch.width * watch.height * 4 { watch.bgra.withUnsafeBufferPointer { past.see($0.baseAddress!, watch.width, watch.height, watch.width * 4, watch.grid, (watch.veil.now + watch.veil.near).map { $0.box }) } }; watch.lock.unlock(); return ["ok": true, "on": past.on]
    case "moment": return try past.moment(req)
    case "moving": return movers.tell(req)
    case "hand": return try player.hand(req)
    case "turn":
        try requireTrust()
        // A game that holds the pointer reads the mouse itself: with its window in front the movement goes the same way as a person's.
        if beside, !isRealFront(ownApp) { let w = keyWindow(); targetPid = keyPid(w); wake(ownApp, w) } else { targetPid = nil }
        turnMouse(req); return ["ok": true]
    case "down", "up":
        let b = mouseButton(text(req["button"]))
        let t = mouseTypes(b)
        postMouse(cmd == "down" ? t.down : t.up, point(req), b, clicks: 1)
        return ["ok": true]
    case "hush": // Control alone: the key by which a screen reader falls silent
        if Asker.keyboard() { return ["ok": true, "silent": true] }
        // For VoiceOver it is also the key by which it goes on: pressed again only when a key or a click since the last time has made it talk anew.
        if let h = hushedAt, Swift.min(idleMs(.keyDown), idleMs(.leftMouseDown), idleMs(.scrollWheel)) > Int(Date().timeIntervalSince(h) * 1000) { return ["ok": true, "silent": true] }
        _ = _markSet; hushedAt = Date()
        for down in [true, false] { if let e = CGEvent(keyboardEventSource: src, virtualKey: 59, keyDown: down) { e.type = .flagsChanged; e.flags = down ? .maskControl : []; e.post(tap: .cghidEventTap) }; sleepMs(20) }
        return ["ok": true]
    case "drag":
        let b = mouseButton(text(req["button"]))
        let t = mouseTypes(b)
        let p1 = point(req), p2 = point(req, "x2", "y2")
        if let l = req["lend"] as? Bool, let w = aimed { arrow.set(w.pid, l) }; if req["only"] as? Bool == true { return ["ok": true] }
        let lent = aimed.map { arrow.asks($0.pid) } ?? true
        // `through`: the points of a line that is drawn, in order; without them it is one straight pull.
        let through = ((req["through"] as? [[Any]]) ?? []).prefix(80).filter { $0.count >= 2 }.map { CGPoint(x: num($0[0]).rounded(), y: num($0[1]).rounded()) }
        glide(req)
        held = holdKeys(text(req["hold"])); pressModifiers(held); defer { if targetPid == nil, !beside { releaseModifiers(held) } else if realKeys, !held.isEmpty { sleepMs(25); let was = targetPid; if targetPid == nil { targetPid = ownApp }; releaseModifiers(held); targetPid = was }; held = [] }
        let real = DragEscort(), grip = Grip(b == .left && !lent && aimed.map { showsPages($0.pid) } == true); defer { grip.open() }
        postMouse(.mouseMoved, p1, .left)
        postMouse(t.down, p1, b, clicks: 1)
        sleepMs(25)
        var end = p2 // called off, a line ends where it is
        if !through.isEmpty {
            let way = [p1] + through + [p2]
            let long = zip(way, way.dropFirst()).map { hypot($1.x - $0.x, $1.y - $0.y) }.reduce(0, +), ms = min(num(req["ms"], 0), 10000), step = ms > 0 ? max(0.5, long / (ms / 9)) : max(10, long / 400) // ms: as slowly as a stroke is painted
            var there = p1
            line: for (a, b2) in zip(way, way.dropFirst()) {
                let n = max(1, Int((hypot(b2.x - a.x, b2.y - a.y) / step).rounded(.up)))
                for i in 1...n { if calledOff() { end = there; break line }; let k = CGFloat(i) / CGFloat(n), p = CGPoint(x: (a.x + (b2.x - a.x) * k).rounded(), y: (a.y + (b2.y - a.y) * k).rounded()); there = p; real.to(p); if real.leads { grip.open() }; postMouse(t.drag, p, b, clicks: 1); sleepMs(8) }
            }
        }
        let steps = through.isEmpty ? 12 : 0
        for i in stride(from: 1, through: steps, by: 1) {
            let k = 1 - pow(1 - Double(i) / Double(steps), 3) // ease-out like a hand
            let p = CGPoint(x: (p1.x + (p2.x - p1.x) * k).rounded(), y: (p1.y + (p2.y - p1.y) * k).rounded())
            real.to(p); if real.leads { grip.open() }; postMouse(t.drag, p, b, clicks: 1)
            sleepMs(12)
        }
        real.to(end); sleepMs(40); if num(req["restMs"], 0) > 40 { holdOn(num(req["restMs"], 0) - 40) } // the app has to see the end point before the button comes up; what opens or snaps in there needs longer
        real.to(end); if real.leads { grip.open() }
        grip.before(); postMouse(t.up, end, b, clicks: 1); if t.up == .leftMouseUp { sleepMs(6) }; grip.open(); real.back()
        return ["ok": true, "lent": lent, "carried": real.carries]
    case "scroll":
        guard let e = CGEvent(scrollWheelEvent2Source: src, units: .line, wheelCount: 2,
                              wheel1: Int32(num(req["dy"])), wheel2: Int32(num(req["dx"])), wheel3: 0) else { throw bad("event", "could not create scroll event") }
        e.flags = []
        if let w = aimed {
            e.location = point(req); arrow.lend(e.location, w.pid)
            for f in [UInt32(51), 91, 92] { if let field = CGEventField(rawValue: f) { e.setIntegerValueField(field, value: Int64(w.id)) } }
            placeInWindow?(e, CGPoint(x: e.location.x - w.box.minX, y: e.location.y - w.box.minY))
        }
        postEvent(e); arrow.taken(.leftMouseUp)
        return ["ok": true]
    case "type":
        fieldOpens(targetPid ?? NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0, text(req["text"]))
        let stay = Stay(req); if !stay.begin(req) { return stay.end(["ok": true]) }
        if (req["chunks"] as? Bool) == true { return stay.end(typeChunks(text(req["text"]), stay)) }
        return stay.end(typeText(text(req["text"]), keyDelay: min(200, Swift.max(0, num(req["keyDelayMs"], 30))), hold: min(200, Swift.max(0, num(req["holdMs"], 12))), prose: (req["prose"] as? Bool) == true, stay))
    case "paste":
        if targetPid != nil { return ["ok": true, "pasted": false, "why": "not in front"] }
        // Beside the person as well: letter by letter a program of 15,000 letters took two minutes there. The keys go to that app alone; when the person
        // has another one in front and is typing, their own paste could get the text in that moment, so then it is typed.
        if beside {
            comeForward(); let busy = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .keyDown) < 1.5
            if Asker.stillOpen() || (!isRealFront(ownApp) && busy) { return ["ok": true, "pasted": false, "why": "not in front"] }
            let w = keyWindow(); targetPid = keyPid(w); wake(ownApp, w)
        }
        return try pasteText(text(req["text"]), wait: min(8000, Swift.max(100, num(req["waitMs"], 2500))), rest: min(2000, Swift.max(20, num(req["restMs"], 120))))
    case "key":
        let tab = beside && targetPid == ownApp && !isRealFront(ownApp) && text(req["combo"]).lowercased().range(of: "^(cmd|command|meta)\\+[tn]$", options: .regularExpression) != nil && NSRunningApplication(processIdentifier: ownApp).map(isChromium) == true
        let title = tab ? frontTitle(ownApp) : ""
        if realKeys, beside, targetPid == nil, text(req["combo"]).contains("+") { targetPid = ownApp } // the whole shortcut goes one way, so it arrives in its order
        let done = try pressCombo(text(req["combo"]), holdMs: num(req["holdMs"], 0)); openedAt = Date()
        // A new tab of a browser that is not in front does not give its address bar the keyboard by itself.
        if tab {
            for _ in 0..<12 where frontTitle(ownApp) == title { sleepMs(50) }
            for _ in 0..<6 {
                sleepMs(80); awake = nil; wake(ownApp, keyWindow()); _ = try pressCombo("cmd+l", holdMs: 0); sleepMs(80)
                if ["AXTextField", "AXComboBox"].contains(focusedRole(ownApp)) { break }
            }
        }
        return done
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
    case "diary":
        return diary.tell(req)
    case "patch":
        return watchPatch(req)
    case "ocr":
        return try watchText(req)
    case "ocr_load":
        loadReader(); return ["ok": true]
    case "menus":
        return try menuItems(req)
    case "frame":
        return try watchFrame(req)
    case "signal":
        return signal(req)
    default:
        throw bad("unknown_cmd", "unknown command: \(cmd)")
    }
}

// MARK: - Badge (`--badge`)
// While SwoopDive has the mouse and keyboard: a small sign at the very top of the screen, and a pointer of its own that
// makes waves where it clicks. Its own process: it needs a run loop of its own, and it is gone with its parent. Clicks
// go through both, they never take the focus, and they have no accessibility element, so nothing can hit them.
// stdin, one JSON object per line: {"text": "what it is doing"}, {"click": [x, y]} (screen points), {"cursor": false}.

let SWOOPDIVE_TEAL = NSColor(srgbRed: 0.10, green: 0.80, blue: 0.72, alpha: 1)   // #1ACCB8
let SWOOPDIVE_DEEP = NSColor(srgbRed: 0.03, green: 0.18, blue: 0.42, alpha: 1)   // #082E6B

final class BadgeMark: NSView {
    // A waterline and an arrow diving under it, on deep water.
    override func draw(_ dirty: NSRect) {
        let r = bounds.insetBy(dx: 1, dy: 1)
        NSGradient(starting: SWOOPDIVE_TEAL, ending: SWOOPDIVE_DEEP)?.draw(in: NSBezierPath(ovalIn: r), angle: -90)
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

/// Hides the system's arrow while SwoopDive's own is shown. macOS lets only the app in front do that unless the process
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

/// SwoopDive's pointer: an arrow of deep water with a wave through it, about as big as the system's.
/// `click` glides it to the point and sends a small wave out from its tip. The window covers the screen and stands still:
/// the pointer moves inside it (moving the window instead was ignored by macOS after the first time).
/// What SwoopDive draws on top of the screen (src/drawing.js makes the strokes): above every window, under its pointer, and clicks
/// go through. One window for each screen: macOS shows a window that lies over two of them on one only.
final class DiveDrawing {
    var panes: [(frame: NSRect, scale: CGFloat, win: NSPanel, root: NSView)] = []
    let calm = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    init() { settle() }
    func settle() {
        let all = NSScreen.screens; if all.map({ $0.frame }) == panes.map({ $0.frame }) { return }
        for p in panes { p.win.orderOut(nil) }
        panes = all.map { s in
            let win = overlayPanel(s.frame, level: .screenSaver), root = NSView(frame: NSRect(origin: .zero, size: s.frame.size)); root.wantsLayer = true; win.contentView = root
            win.title = DRAWING; win.setFrame(s.frame, display: false); return (s.frame, s.backingScaleFactor, win, root)
        }
        front()
    }
    func front() { for p in panes { p.win.orderFrontRegardless() } }
    func show(_ shapes: [[String: Any]], fresh: Int) {
        settle(); let high = NSScreen.screens.first?.frame.maxY ?? 0; CATransaction.begin(); CATransaction.setDisableActions(true); defer { CATransaction.commit() }
        for p in panes { p.root.subviews.forEach { $0.removeFromSuperview() }; p.root.layer?.sublayers?.forEach { $0.removeFromSuperlayer() } }
        var starts = CACurrentMediaTime()
        for (i, s) in shapes.enumerated() {
            let c = (s["c"] as? [Any] ?? []).map { CGFloat(num($0)) / 255 }, color = NSColor(srgbRed: c.count > 2 ? c[0] : 1, green: c.count > 2 ? c[1] : 0.2, blue: c.count > 2 ? c[2] : 0.2, alpha: 1), new = i >= fresh && !calm
            if let words = s["t"] as? [String] { text(words, at: CGPoint(x: num(s["x"]), y: high - CGFloat(num(s["y"]))), middle: s["a"] as? String == "c", color, new ? starts : 0); continue }
            let lines = (s["l"] as? [[[Any]]] ?? []).map { $0.compactMap { $0.count > 1 ? CGPoint(x: num($0[0]), y: high - CGFloat(num($0[1]))) : nil } }, wide = CGFloat(num(s["w"], 4)), full = CGFloat(num(s["f"], 0))
            let far = lines.reduce(CGFloat(0)) { n, l in n + zip(l, l.dropFirst()).reduce(CGFloat(0)) { $0 + hypot($1.1.x - $1.0.x, $1.1.y - $1.0.y) } }, lasts = Double(Swift.min(0.4, Swift.max(0.1, far / 2600)))
            for p in panes {
                let path = CGMutablePath(); for l in lines where !l.isEmpty { path.addLines(between: l.map { CGPoint(x: $0.x - p.frame.minX, y: $0.y - p.frame.minY) }) }
                if !path.boundingBoxOfPath.insetBy(dx: -20, dy: -20).intersects(p.root.bounds) { continue }
                func add(_ k: NSColor, _ w: CGFloat, fill: Bool) {
                    let l = CAShapeLayer(); l.frame = p.root.bounds; l.contentsScale = p.scale; l.path = path; l.lineCap = .round; l.lineJoin = .round; l.lineWidth = w; l.fillColor = fill ? k.cgColor : nil; l.strokeColor = fill ? nil : k.cgColor; p.root.layer?.addSublayer(l)
                    if new { let a = CABasicAnimation(keyPath: fill ? "opacity" : "strokeEnd"); a.fromValue = 0; a.toValue = 1; a.duration = lasts; a.beginTime = starts; a.fillMode = .backwards; l.add(a, forKey: "comes") }
                }
                if full > 0 { add(color.withAlphaComponent(full), 0, fill: true) }
                if wide > 0 { add(NSColor(white: 0, alpha: 0.38), wide + 3, fill: false); add(color, wide, fill: false) }
            }
            if new { starts += lasts }
        }
        front()
    }
    func text(_ words: [String], at: CGPoint, middle: Bool, _ color: NSColor, _ comes: Double) {
        guard let p = panes.first(where: { $0.frame.contains(at) }) ?? panes.first else { return }
        let how = NSMutableParagraphStyle(); how.alignment = middle ? .center : .natural
        let t = NSTextField(labelWithAttributedString: NSAttributedString(string: words.joined(separator: "\n"), attributes: [.font: NSFont.systemFont(ofSize: 15, weight: .semibold), .foregroundColor: NSColor.white, .paragraphStyle: how])); t.maximumNumberOfLines = 0; t.sizeToFit()
        let w = ceil(t.frame.width) + 22, h = ceil(t.frame.height) + 12, seen = p.root.bounds
        var x = at.x - p.frame.minX - (middle ? w / 2 : 0), y = at.y - p.frame.minY - (middle ? h / 2 : h)
        x = Swift.max(4, Swift.min(x, seen.width - w - 4)); y = Swift.max(4, Swift.min(y, seen.height - h - 4))
        let back = NSView(frame: NSRect(x: x.rounded(), y: y.rounded(), width: w, height: h)); back.wantsLayer = true; back.layer?.cornerRadius = 9; back.layer?.backgroundColor = NSColor(srgbRed: 0.03, green: 0.07, blue: 0.14, alpha: 0.92).cgColor
        back.layer?.borderWidth = 1.5; back.layer?.borderColor = color.cgColor; t.setFrameOrigin(NSPoint(x: 11, y: 6)); back.addSubview(t); p.root.addSubview(back)
        if comes > 0 { let a = CABasicAnimation(keyPath: "opacity"); a.fromValue = 0; a.toValue = 1; a.duration = 0.15; a.beginTime = comes; a.fillMode = .backwards; back.layer?.add(a, forKey: "comes") }
    }
}
/// The menu that is open for SwoopDive, drawn at the place of its entries. The chosen one lights up, then it goes.
final class DiveMenu {
    let win: NSPanel, root = NSView()
    var rows: [(box: CGRect, view: NSView)] = [], closing = 0
    init() {
        let screen = NSScreen.screens.first?.frame ?? NSRect(x: 0, y: 0, width: 80, height: 80)
        win = overlayPanel(screen, level: .screenSaver); root.frame = NSRect(origin: .zero, size: screen.size); root.wantsLayer = true; win.contentView = root
    }
    func show(_ items: [[String: Any]]) {
        closing += 1; root.subviews.forEach { $0.removeFromSuperview() }; rows = []
        if items.isEmpty { win.orderOut(nil); return }
        let high = root.bounds.height
        func place(_ i: [String: Any]) -> CGRect { CGRect(x: num(i["x"]), y: num(i["y"]), width: num(i["w"]), height: num(i["h"])) }
        for (_, column) in Dictionary(grouping: items.prefix(300), by: { Int(num($0["x"])) }).sorted(by: { $0.key < $1.key }) {
            let all = column.map(place).reduce(CGRect.null) { $0.union($1) }.insetBy(dx: -2, dy: -5)
            let back = NSView(frame: NSRect(x: all.minX, y: high - all.maxY, width: all.width, height: all.height)); back.wantsLayer = true
            back.layer?.cornerRadius = 9; back.layer?.backgroundColor = NSColor(srgbRed: 0.05, green: 0.09, blue: 0.15, alpha: 0.95).cgColor
            back.layer?.borderWidth = 1; back.layer?.borderColor = SWOOPDIVE_TEAL.withAlphaComponent(0.55).cgColor
            for i in column {
                let b = place(i), on = i["enabled"] as? Bool != false
                let row = NSView(frame: NSRect(x: b.minX - all.minX + 3, y: all.maxY - b.maxY, width: b.width - 6, height: b.height)); row.wantsLayer = true; row.layer?.cornerRadius = 5
                let t = NSTextField(labelWithString: (i["mark"] as? Bool == true ? "\u{2713} " : "") + String(((i["title"] as? String) ?? "").prefix(60)) + (i["more"] as? Bool == true ? "  \u{203A}" : ""))
                t.font = .systemFont(ofSize: Swift.min(13, Swift.max(8, b.height * 0.6))); t.textColor = NSColor(white: 1, alpha: on ? 0.95 : 0.4); t.lineBreakMode = .byTruncatingTail
                t.sizeToFit(); t.frame = NSRect(x: 12, y: (b.height - t.frame.height) / 2, width: row.frame.width - 18, height: t.frame.height)
                row.addSubview(t); back.addSubview(row); rows.append((b, row))
            }
            root.addSubview(back)
        }
        win.orderFrontRegardless()
    }
    /// The pointer clicked there.
    func chose(_ p: CGPoint) {
        guard let hit = rows.last(where: { $0.box.contains(p) }) else { return }
        hit.view.layer?.backgroundColor = SWOOPDIVE_DEEP.cgColor; leave(0.28)
    }
    func leave(_ after: Double) { closing += 1; let mine = closing; DispatchQueue.main.asyncAfter(deadline: .now() + after) { [weak self] in if let s = self, s.closing == mine { s.show([]) } } }
}
final class DivePointer {
    let side: CGFloat = 80
    let system = SystemArrow()
    let win: NSPanel
    let arrow = CALayer()
    let calm = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    var shown = false
    var beside = false // the person keeps their own arrow, this one works beside it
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
        water.colors = [SWOOPDIVE_TEAL.cgColor, SWOOPDIVE_DEEP.cgColor]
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
    /// Where the mouse is now, from the start of a job on: the pointer is there also while SwoopDive only types.
    func rest() {
        if shown { return }
        if beside && arrow.opacity > 0 { CATransaction.begin(); CATransaction.setDisableActions(true); arrow.opacity = 1; CATransaction.commit(); shown = true; return } // after a pause: where it was, the mouse is the person's
        guard let main = NSScreen.screens.first else { return }
        let m = NSEvent.mouseLocation
        let aside = beside ? 26.0 : 0 // next to the person's arrow, not on it
        go(Double(m.x) + aside, Double(main.frame.maxY - m.y) + aside, wave: false)
    }
    /// Moves to a point (with a wave where it clicks); `over`: how long the way takes.
    func go(_ x: Double, _ y: Double, wave: Bool, over: Double = 0) {
        guard let main = NSScreen.screens.first else { return }
        let global = NSPoint(x: CGFloat(x), y: main.frame.maxY - CGFloat(y))
        // It sets out from where it is seen, also pale after a pause: it never jumps.
        let seen = arrow.opacity > 0, now = CACurrentMediaTime()
        var at = arrow.presentation()?.position ?? arrow.position, same = seen
        if let on = NSScreen.screens.first(where: { NSMouseInRect(global, $0.frame, false) }), on.frame != win.frame {
            at.x += win.frame.minX - on.frame.minX; at.y += win.frame.minY - on.frame.minY; same = false // on another display it comes in from the side of the one it was on
            win.setFrame(on.frame, display: false)
        }
        let to = CGPoint(x: global.x - win.frame.minX, y: global.y - win.frame.minY)
        // Far takes longer than near, so that the eye can follow; on its way there already, it just goes on.
        same = same && hypot(arrow.position.x - to.x, arrow.position.y - to.y) < 1
        var glide: Double = calm || !seen ? 0 : same ? Swift.max(0, arrives - now) : over > 0 ? over : Swift.min(0.24, 0.09 + Double(hypot(at.x - to.x, at.y - to.y)) / 5000)
        let hurry = wave && glide > 0.045 // the click happens now: the pointer is there with it, also when the next one follows at once
        if hurry { glide = 0.045 }
        arrives = now + glide
        CATransaction.begin(); CATransaction.setDisableActions(true)
        if glide > 0 && (!same || hurry) {
            let move = CABasicAnimation(keyPath: "position")
            move.fromValue = at; move.toValue = to
            move.duration = glide; move.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            arrow.add(move, forKey: "position")
        }
        arrow.position = to; arrow.opacity = 1
        CATransaction.commit()
        if !beside { system.hide(true) }
        shown = true
        if wave { ripple(to, after: glide) }
    }
    /// Typing: a small wave from where the pointer stands.
    func pulse() { if shown && !calm { ripple(arrow.position, after: 0) } }
    /// The user has the mouse: their arrow is back, and SwoopDive's stays, pale, where it was.
    func dim() { if shown { CATransaction.begin(); CATransaction.setDisableActions(true); arrow.opacity = 0.4; CATransaction.commit(); system.hide(false); shown = false } }
    func ripple(_ to: CGPoint, after glide: Double) {
        let ring = CAShapeLayer(); ring.bounds = CGRect(x: 0, y: 0, width: side, height: side); ring.position = to; ring.contentsScale = 2
        ring.path = waveRing(12); ring.fillColor = nil; ring.strokeColor = SWOOPDIVE_TEAL.cgColor; ring.lineWidth = 1.8; ring.opacity = 0
        CATransaction.begin(); CATransaction.setDisableActions(true)
        win.contentView?.layer?.insertSublayer(ring, below: arrow)
        let grow = CABasicAnimation(keyPath: "transform.scale"); grow.fromValue = calm ? 1 : 0.3; grow.toValue = calm ? 1 : 1.15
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
    back.layer?.borderWidth = 1; back.layer?.borderColor = SWOOPDIVE_TEAL.withAlphaComponent(0.55).cgColor
    back.addSubview(BadgeMark(frame: NSRect(x: 4, y: 4, width: 22, height: 22)))
    let words = NSTextField(labelWithString: "")
    back.addSubview(words)
    win.contentView = back
    func show(_ note: String, title: String = "SwoopDive is using this Mac") {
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
    let menu = DiveMenu()
    let drawing = DiveDrawing()
    var signed = true // the sign is up; after a job only the drawing may stay
    let pointer = DivePointer()
    pointer.win.orderFrontRegardless() // from the start, so that a capture that leaves this process out knows the window
    win.orderFrontRegardless()
    DispatchQueue.global().async {
        while let l = readLine() {
            guard let d = l.data(using: .utf8), let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { continue }
            DispatchQueue.main.async {
                if o["text"] is String, !signed { signed = true; win.orderFrontRegardless() }
                if o["sign"] as? Bool == false { signed = false; win.orderOut(nil) }
                if let d = o["draw"] as? [[String: Any]] { drawing.show(d, fresh: Int(num(o["fresh"], 0))); pointer.win.orderFrontRegardless() }
                if let t = o["text"] as? String { show(String(t.prefix(60)), title: String(((o["title"] as? String) ?? "SwoopDive is using this Mac").prefix(40))) }
                if let c = o["click"] as? [Any], c.count == 2 { pointer.go(num(c[0]), num(c[1]), wave: true); menu.chose(CGPoint(x: num(c[0]), y: num(c[1]))); send(["evt": "click", "x": num(c[0]), "y": num(c[1])]) } // said back, so that a test can count them
                if let c = o["move"] as? [Any], c.count == 2 { pointer.go(num(c[0]), num(c[1]), wave: false, over: Swift.min(1, num(o["ms"], 0) / 1000)) }
                if let m = o["menu"] as? [[String: Any]] { if m.isEmpty { if !menu.rows.isEmpty { menu.leave(0.28) } } else { menu.show(m); pointer.win.orderFrontRegardless() } }
                if o["pulse"] as? Bool == true { pointer.pulse() }
                if o["dim"] as? Bool == true { pointer.dim() }
                if let own = o["beside"] as? Bool { pointer.beside = own; if own { pointer.system.hide(false) } }
                if o["cursor"] as? Bool == true { pointer.rest() }
                if o["cursor"] as? Bool == false { pointer.hide(); menu.show([]) }
            }
        }
        exit(0) // the parent closed it, or is gone
    }
    setvbuf(stdout, nil, _IOLBF, 0)
    // Another app came to the front, or another space: both go back on top of whatever that one shows.
    for n in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.activeSpaceDidChangeNotification] {
        NSWorkspace.shared.notificationCenter.addObserver(forName: n, object: nil, queue: .main) { _ in if signed { win.orderFrontRegardless() }; drawing.front(); pointer.win.orderFrontRegardless() }
    }
    DispatchQueue.main.async { send(["evt": "ready", "pid": Int(getpid())]) }
    while true { RunLoop.main.run(mode: .default, before: .distantFuture) } // not app.run(): that activates
}

// MARK: - Made-up pictures (`--play`)
//
// For the tests: the code above that decides about a picture, on pictures and windows that are made up. No screen is looked at and nothing is pressed.
func runPlay() -> Never {
    setvbuf(stdout, nil, _IOLBF, 0); let box = { (d: [String: Any]) in CGRect(x: num(d["x"]), y: num(d["y"]), width: num(d["w"]), height: num(d["h"])) }
    let told = { (p: [Veil.Piece]) -> [[String: Any]] in p.map { ["x": Double($0.box.minX), "y": Double($0.box.minY), "w": Double($0.box.width), "h": Double($0.box.height), "name": $0.name] } }
    while let line = readLine(strippingNewline: true) {
        guard let d = line.data(using: .utf8), let q = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { continue }; var res: [String: Any] = ["ok": true]
        switch text(q["play"]) {
        case "type": // a text, and what happens after so many letters (`turns`: another window, field or front program, a stop; `looks`: only for so many looks): how much of it goes out. Nothing is typed
            let turns = (q["turns"] as? [[String: Any]]) ?? [], fields = (q["fields"] as? [String: [String: Any]]) ?? [:], stay: Stay; var out: () -> Int = { 0 }, looks = 0, took = 0; let takes = q["takes"] as? Bool ?? false; playPosted = []
            let is0 = { () -> [String: Any] in var d: [String: Any] = ["pid": 1, "win": 1, "field": 1]; for t in turns where (takes ? took : out()) >= Int(num(t["after"])) { if t["looks"] != nil { looks += 1; if looks > Int(num(t["looks"])) { continue } }; d.merge(t) { $1 } }; return d }
            Stay.eyes = Stay.Eyes(look: { let d = is0(); return Stay.Place(pid: pid_t(num(d["pid"])), win: Int(num(d["win"])), field: NSNumber(value: Int(num(d["field"])))) }, here: { is0()["front"] as? Bool ?? true }, called: { is0()["stop"] as? Bool ?? false }, hushed: { is0()["hushed"] as? Bool ?? false },
                                 kind: { let f = fields["\($0)"] ?? [:]; return (text(f["role"]).isEmpty ? "AXTextField" : text(f["role"]), f["secret"] as? Bool ?? false, box(f)) },
                                 caret: { f in if !takes { return nil }; if is0()["win"] as? Int == 1, CFEqual(f, NSNumber(value: Int(num(is0()["field"])))) { took = min(took + 1, out()) }; return took })
            stay = Stay(q); out = { stay.sent }; let may = stay.begin(q), hold = num(q["holdMs"]), delay = num(q["keyDelayMs"])
            res = stay.end(!may ? ["ok": true] : q["chunks"] as? Bool == true ? typeChunks(text(q["text"]), stay) : typeText(text(q["text"]), keyDelay: delay, hold: hold, prose: q["prose"] as? Bool ?? false, stay))
            if takes { res["took"] = took }; res["down"] = (playPosted ?? []).filter { $0["type"] as? Int == Int(CGEventType.keyDown.rawValue) }.count; playPosted = nil; Stay.eyes = nil
        case "end": res["why"] = endReason(Int(num(q["code"])), allowed: q["allowed"] as? Bool ?? true, dark: text(q["dark"]))
        case "strokes": refreshLayout(); res["strokes"] = joined(proseStrokes(text(q["text"]))); res["bare"] = joined(proseStrokes(text(q["text"]))).map { layoutMap[$0] == nil && $0 != "\n" && $0 != "\t" } // how a text would be typed; nothing is
        case "belongs": res["is"] = Veil.belongs(text(q["id"]), (q["hide"] as? [String]) ?? [])
        case "windows":
            let list = (q["list"] as? [[String: Any]]) ?? [], all = list.enumerated().map { i, d in ScreenWindow(id: i, pid: pid_t(num(d["pid"], Double(i))), layer: Int(num(d["layer"])), box: box(d), alpha: num(d["alpha"], 1)) }
            var was: [Int: CGRect] = [:]; for (i, d) in list.enumerated() { if let b = d["was"] as? [String: Any] { was[i] = box(b) } }
            let p = Veil.pieces(all, kind: { let k = text(list[$0.id]["kind"]); return k == "hidden" ? .hidden(text(list[$0.id]["name"])) : k == "outside" ? .outside : .plain }, solid: { list[$0.id]["solid"] as? Bool ?? true }, only: pid_t(num(q["only"])), was: was)
            res["now"] = told(p.now); res["moved"] = told(p.moved); res["names"] = Veil.names(p.now)
        case "picture": // white, with black words; `hidden`: the pieces of hidden windows in it, `was` those of a moment ago
            let w = Int(num(q["w"], 800)), h = Int(num(q["h"], 400)); var px = [UInt8](repeating: 255, count: w * h * 4)
            px.withUnsafeMutableBytes { m in
                guard let c = CGContext(data: m.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return }
                for t in (q["words"] as? [[String: Any]]) ?? [] { c.textPosition = CGPoint(x: num(t["x"]), y: Double(h) - num(t["y"])); CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string: text(t["text"]), attributes: [.font: NSFont.systemFont(ofSize: 24), .foregroundColor: NSColor.black])), c) }
            }
            let of = { (k: String) in ((q[k] as? [[String: Any]]) ?? []).map { Veil.Piece(box: box($0), name: text($0["name"])) } }
            watch.lock.lock(); let before = watch.width == w && watch.height == h ? watch.bgra : []; watch.veil = Veil.Look(now: of("hidden"), near: of("hidden") + of("was")); watch.pointsW = Double(w); watch.pointsH = Double(h); watch.fps = 10
            if diary.on { px.withUnsafeBufferPointer { diary.see($0.baseAddress!, w, h, w * 4, before: before) } }
            watch.bgra = px; watch.width = w; watch.height = h; watch.frames += 1; watch.keptFrame = watch.frames; watch.keptAt = Date().addingTimeInterval(-num(q["age"])); watch.shownAt = watch.keptAt; watch.lock.unlock()
        case "cost": // how many ms the search takes with the windows that are open here, without and with one of them to be hidden; nothing of them is told
            var ms: [Double] = []; veil.begin(q, out: []); for _ in 0..<301 { let t = DispatchTime.now().uptimeNanoseconds; _ = veil.look(); ms.append(Double(DispatchTime.now().uptimeNanoseconds - t) / 1e6) }
            let first = ms.removeFirst(); ms.sort(); res["first"] = first; res["median"] = ms[150]; res["most"] = ms[285]; res["windows"] = windowsNow(clear: true).count; res["found"] = veil.look().now.count
        case "screen": // a white picture as large as the main screen, with the windows that are open here: how much of what is given of it is black, and how much belongs to the windows to be hidden
            let b = CGDisplayBounds(CGMainDisplayID()), w = Int(b.width / 2), h = Int(b.height / 2); let white = [UInt8](repeating: 255, count: w * h * 4)
            veil.begin(q, out: []); watch.pointsW = b.width; watch.pointsH = b.height; watch.originX = b.minX; watch.originY = b.minY; watch.fps = 10
            if #available(macOS 12.3, *) { white.withUnsafeBufferPointer { WatchOutput().keep($0.baseAddress!, w, h, w * 4) } }
            if let f = try? watchFrame(["quality": 0.9]), let jpeg = Data(base64Encoded: text(f["jpeg"])), let c = NSBitmapImageRep(data: jpeg)?.cgImage {
                let W = c.width, H = c.height; var px = [UInt8](repeating: 0, count: W * H * 4), black = 0, there = 0, n = 0
                px.withUnsafeMutableBytes { m in CGContext(data: m.baseAddress, width: W, height: H, bitsPerComponent: 8, bytesPerRow: W * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)?.draw(c, in: CGRect(x: 0, y: 0, width: W, height: H)) }
                for y in stride(from: 2, to: H, by: 4) { for x in stride(from: 2, to: W, by: 4) { n += 1; if px[(y * W + x) * 4] < 40 { black += 1 }; let at = CGPoint(x: b.minX + (Double(x) + 0.5) * b.width / Double(W), y: b.minY + (Double(y) + 0.5) * b.height / Double(H)); if watch.veil.near.contains(where: { $0.box.contains(at) }) { there += 1 } } }
                res["black"] = Double(black) / Double(n); res["there"] = Double(there) / Double(n); res["hidden"] = ((f["hidden"] as? [String]) ?? []).count
            }
        case "beside": // windows that are made up, the front one first, and the program that is worked in; nothing is sent any more, only noted
            playWindows = ((q["list"] as? [[String: Any]]) ?? []).enumerated().map { i, d in appsLock.lock(); apps[pid_t(num(d["pid"]))] = true; appsLock.unlock(); return ScreenWindow(id: i + 1, pid: pid_t(num(d["pid"])), layer: Int(num(d["layer"])), box: box(d)) }
            beside = q["own"] as? Bool ?? true; ownApp = beside ? pid_t(num(q["app"])) : 0; if playPosted == nil { playPosted = [] }
            Asker.made = Set(((q["list"] as? [[String: Any]]) ?? []).filter { $0["asks"] as? Bool == true }.map { pid_t(num($0["pid"])) }); Asker.madeFront = pid_t(num(q["front"])); Asker.made!.forEach { apps[$0] = false }
        case "may": let r = (q["req"] as? [String: Any]) ?? [:]; targetPid = r["pid"] != nil ? pid_t(num(r["pid"])) : nil; do { try Asker.may(text(r["cmd"]), r); res["code"] = "" } catch { res["code"] = (error as? HelperError)?.code ?? "?" }; targetPid = nil // a command: would anything of it be done?
        case "press": Asker.barred = false; if q["combo"] != nil { _ = try? pressCombo(text(q["combo"]), holdMs: 0) } else { quickClick(point(q)) }; res["barred"] = Asker.barred; res["sent"] = playPosted ?? []; playPosted = playPosted == nil ? nil : []
        case "question": res["question"] = Asker.open() ?? NSNull()
        case "front": let p = pid_t(num(q["pid"])); res["pid"] = Int(Asker.asks(p) ? Asker.beneath() : p)
        case "asker": res["is"] = Asker.isOne(text(q["file"]))
        case "look": // the next picture of the stream, with boxes in it; then what the reflexes have sent for it. `give`: the AI got this one as number so and so, `age` seconds ago; `late`: it comes so many ms after it was shown
            let w = Int(num(q["w"], 800)), h = Int(num(q["h"], 400)); var px = [UInt8](repeating: 255, count: w * h * 4); for d in (q["boxes"] as? [[String: Any]]) ?? [] { let c = ((d["c"] as? [Any]) ?? [0, 0, 0]).map { UInt8(num($0)) }, r = box(d); for y in Swift.max(0, Int(r.minY))..<Swift.max(0, Swift.min(h, Int(r.maxY))) { for x in Swift.max(0, Int(r.minX))..<Swift.max(0, Swift.min(w, Int(r.maxX))) { let i = (y * w + x) * 4; px[i + 2] = c[0]; px[i + 1] = c[1]; px[i] = c[2] } } }
            watch.lock.lock(); watch.pointsW = Double(w); watch.pointsH = Double(h); watch.originX = 0; watch.originY = 0; watch.fps = 10; watch.bgra = px; watch.width = w; watch.height = h; watch.frames += 1; watch.keptFrame = watch.frames; watch.keptAt = Date(); watch.shownAt = watch.keptAt; if q["give"] != nil { watch.given.append((id: Int(num(q["give"])), bgra: px, w: w, h: h, at: Date().addingTimeInterval(-num(q["age"])))) }; watch.lock.unlock()
            if past.on { watch.lock.lock(); px.withUnsafeBufferPointer { movers.see($0.baseAddress!, w, h, w * 4, at: Date()) }; watch.lock.unlock() }
            let shown = mach_absolute_time() - UInt64(num(q["late"]) / Reflex.tick); px.withUnsafeBufferPointer { b in lookouts.see(b.baseAddress!, w, h, w * 4, shown: shown); follow.see(b.baseAddress!, w, h, w * 4, shown: shown) }; lookouts.hand.sync {}; follow.hand.sync {}
            res["woken"] = playWoken; playWoken = []; res["sent"] = playPosted ?? []; playPosted = playPosted == nil ? nil : []
        case "later": follow.later(num(q["s"])); lookouts.later(num(q["s"])) // the thing that is followed, and the screen, have been still for so much longer: the tests do not wait for a clock
        case "sent": follow.hand.sync {}; res["sent"] = playPosted ?? []; playPosted = playPosted == nil ? nil : []
        case "kept", "keep", "there", "at", "safe", "keyto", "entry", "display", "crop": res = playOneWindow(q, box)
        case "over": watch.lock.lock(); streamOver(text(q["why"])); watch.lock.unlock()
        case "moves": // pictures with boxes in them, one after the other, `dt` ms apart (or `times`: when the next one comes, for each): where the thing at `at` is followed to (`track`), how often each of the `spots` calls, and what is kept of the last looks (`past`); nothing is clicked
            let w = Int(num(q["w"], 800)), h = Int(num(q["h"], 400)), dt = num(q["dt"], 16), at = (q["at"] as? [String: Any]) ?? [:], all = (0, 0, w - 1, h - 1); var track: Track? = nil, way: [[Int]] = [], clock = Date(timeIntervalSince1970: 1e6), shown: UInt64 = 1_000_000_000
            let rules = ((q["spots"] as? [[String: Any]]) ?? []).map { d -> Spots.Rule in let r = Spots.Rule(x: Int(num(d["x"])), y: Int(num(d["y"])), want: (d["color"] as? [Any]).map { (Int(num($0[0])), Int(num($0[1])), Int(num($0[2]))) }, combo: "a", click: nil, pid: 0, never: nil, left: 1000); r.again = d["again"] as? Bool == true; r.name = text(d["name"]); r.wide = num(d["wide"], 0); r.line = d["line"] as? Bool == true; r.combo = text(d["key"]); r.note = d["note"] as? Bool == true; r.noted = d["noted"] as? Bool == true; return r }; var hits: [Int] = [], row: [String] = [], read = 0, noteAt = Date.distantPast, keys: [String] = []; var calls = rules.map { _ in 0 }
            let times = (q["times"] as? [Any]) ?? []; for (n, f) in ((q["frames"] as? [[[String: Any]]]) ?? []).enumerated() {
                var px = [UInt8](repeating: 255, count: w * h * 4); for d in f { let c = (d["c"] as? [Any]) ?? [0, 0, 0], r = box(d), round = num(d["round"]), ink = (UInt8(num(c[0])), UInt8(num(c[1])), UInt8(num(c[2]))); for y in Swift.max(0, Int(r.minY))..<Swift.max(0, Swift.min(h, Int(r.maxY))) { for x in Swift.max(0, Int(r.minX))..<Swift.max(0, Swift.min(w, Int(r.maxX))) { if round > 0, hypot((Double(x) - r.midX) / r.width, (Double(y) - r.midY) / r.height) > 0.5 { continue }; let i = (y * w + x) * 4; px[i + 2] = ink.0; px[i + 1] = ink.1; px[i] = ink.2 } } }
                px.withUnsafeBufferPointer { b in let p = b.baseAddress!
                    if at["x"] != nil { if track == nil { let k = Track.picked(p, w, h, num(at["x"]), num(at["y"]), all, 1); track = Track(look: k.0, reach: k.1, at: k.2, box: all, hold: false, click: false, pid: 0, until: .distantFuture); track!.seenAt = clock; track!.learn(p, w, h, w * 4, 1); if q["held"] as? Bool == true { if let c = Track.card(p, w, h, (num(at["x"]), num(at["y"])), all, 1) { track!.whole = c.0; track!.at = c.1 }; res["card"] = track!.whole.map { [Int($0.dx), Int($0.dy), Int($0.wide), Int($0.high)] } ?? [] } }; let there = track!.next(p, w, h, w * 4, shown, 1, clock); way.append([Int(track!.at.x.rounded()), Int(track!.at.y.rounded()), there ? 1 : 0]) }
                    if ((q["rests"] as? [Any]) ?? []).contains(where: { Int(num($0)) == n }) { for r in rules { r.rests = true } }
                    for i in Spots.due(rules, p, w, h, w * 4, clock).0 { calls[i] += 1; if rules[i].again { hits.append(n) }; if rules[i].note { Spots.noting(&row, &read, &noteAt, rules[i].combo, clock) }; if rules[i].noted { rules[i].struck = Spots.next(row, &read); keys.append(rules[i].struck) } }
                    if q["past"] != nil { watch.lock.lock(); past.on = true; watch.pointsW = Double(w); watch.pointsH = Double(h); watch.grid = lumaGrid(p, w, h, w * 4); past.see(p, w, h, w * 4, watch.grid, [], at: clock); watch.lock.unlock() }
                }
                let step = n < times.count ? num(times[n]) - (n > 0 ? num(times[n - 1]) : 0) : dt; clock.addTimeInterval(step / 1000); shown += UInt64(step / Reflex.tick)
            }
            res["way"] = way; res["calls"] = calls; res["hits"] = hits; res["keys"] = keys; if let m = q["past"] as? [String: Any] { do { res["moment"] = try past.moment(m, at: clock) } catch { res["moment"] = "\(error)" }; res["kept"] = past.scenes.count }
        default: do { switch text(q["cmd"]) { case "frame": res = try watchFrame(q); case "words": res = try readWords(q); case "diary": res = diary.tell(q); case "past": watch.lock.lock(); past.on = (q["on"] as? Bool) == true; movers.kept = []; watch.lock.unlock(); case "moving": res = movers.tell(q); case "eyes": res = try player.eyes(q); case "hand": res = try player.hand(q); case "shapes": res = try shapesNow(true, marks: true); case "cuts": res = try cutsNow((q["cuts"] as? [Any]) ?? []); case "spots_set": res = try lookouts.set(q); case "spots_clear": lookouts.clear(text(q["rule"])); res = lookouts.status(0); case "spots_status": res = lookouts.status(0); case "react_start": acting.lock(); defer { acting.unlock() }; res = try follow.start(q); case "react_status": res = follow.status(); case "react_stop": follow.end("stopped"); res = follow.status(); default: res = watchStatus() } } catch let e as HelperError { res = ["ok": false, "code": e.code, "error": e.message] } catch { res = ["ok": false, "error": "\(error)"] }
        }
        if let n = q["id"] { res["id"] = n }
        send(res)
    }
    exit(0)
}

// MARK: - Main loop

if CommandLine.arguments.contains("--version") { print(HELPER_VERSION); exit(0) }
if CommandLine.arguments.contains("--monitor") { runMonitor() }
if let i = CommandLine.arguments.firstIndex(of: "--record") { runRecord(i + 1 < CommandLine.arguments.count ? CommandLine.arguments[i + 1] : "") }
if CommandLine.arguments.contains("--badge") { runBadge() }
if CommandLine.arguments.contains("--reader") { runReader() }
if CommandLine.arguments.contains("--play") { runPlay() }
if let i = CommandLine.arguments.firstIndex(of: "--line") { guard i + 1 < CommandLine.arguments.count, let pid = pid_t(CommandLine.arguments[i + 1]) else { exit(2) }; Darwin.signal(SIGINT, SIG_IGN); Darwin.signal(SIGHUP, SIG_IGN); Darwin.signal(SIGTERM, SIG_IGN); while kill(pid, 0) == 0 && getppid() == pid { sleepMs(300) }; Line.one.mend(); exit(0) }
if let i = CommandLine.arguments.firstIndex(of: "--web") { if i + 1 < CommandLine.arguments.count, let pid = pid_t(CommandLine.arguments[i + 1]) { runWebGuard(pid) }; exit(2) }
// Ctrl-C in the terminal reaches this process too: it ends when its input is closed, with no button left down.
Darwin.signal(SIGINT, SIG_IGN); Darwin.signal(SIGHUP, SIG_IGN)
setvbuf(stdout, nil, _IOLBF, 0)
func answered(_ req: [String: Any], _ work: () throws -> [String: Any]) {
    var res: [String: Any]; do { res = try autoreleasepool { try work() } } catch let e as HelperError { res = ["ok": false, "code": e.code, "error": e.message] } catch { res = ["ok": false, "code": "error", "error": "\(error)"] }
    if res["ok"] as? Bool == true, HANDS.contains(text(req["cmd"])), Asker.barred { res = ["ok": false, "code": "system_asks", "error": Asker.why] } // a question opened while it was being done
    res["id"] = req["id"] ?? NSNull(); if beside { res["own"] = Int(ownApp) }; send(res)
}
let post = Inbox(); inbox = post; let Speech = DispatchQueue(label: "swoopdive.speech")
Thread.detachNewThread { while let line = readLine(strippingNewline: true) { post.came(line) { q in answered(q) { text(q["cmd"]) == "eyes" ? try player.eyes(q) : try readWords(q) } } }; post.ends() }
while let req = post.next() {
    let cmd = text(req["cmd"])
    if cmd == "line" { Speech.async { answered(req) { try lineFor(req) } }; continue } // the voice of a call goes beside the hand, one piece after the other
    if cmd.hasPrefix("shoot") { Thread.detachNewThread { answered(req) { guard #available(macOS 12.3, *) else { throw bad("unsupported", "that needs macOS 12.3 or newer") }; return try shootFor(req) } }; continue } // for the user, and nothing waits for it
    // A look needs no aim, so the hand goes on beside it. With one window only everything keeps to one after the other.
    if Inbox.looks.contains(cmd), kept == nil, req["onlyWindow"] == nil, req["cuts"] == nil { post.looks.wait(); turnRunLoop(); acting.lock(); takesSide(req); acting.unlock(); Asker.leave = req["leave"] as? Bool == true; Asker.barred = false; post.looks.enter(); post.looking.async { answered(req) { return cmd == "ax_tree" ? try axTree(req) : cmd == "ocr" ? try watchText(req) : try shapesFor(req) }; post.looks.leave() }; continue }
    if cmd != "hand" { post.looks.wait() }
    let own = cmd.hasPrefix("react_st") && cmd != "react_start" || cmd == "spots_status"
    if cmd == "hand", Player.waits(req) { send(["ok": true, "early": true, "id": req["id"] ?? NSNull()]); continue }
    if !own { acting.lock() }; defer { if !own { acting.unlock() } }
    answered(req) { cmd == "spots_status" ? lookouts.status(Int(num(req["after"]))) : own ? (cmd == "react_stop" ? { reflex.end("stopped"); follow.end("stopped"); return follow.mine ? follow.status() : reflex.status() }() : follow.mine ? follow.status() : reflex.status()) : try ruled(req) }
}
player.letGo()
exit(0)
