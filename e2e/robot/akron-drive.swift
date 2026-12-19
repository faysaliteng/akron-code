// akron-drive — the physical hands and eyes of the Akron end-to-end robot.
//
// Finds controls through the macOS Accessibility API (the whole tree, every
// window) and drives them with real mouse and keyboard events at a human pace,
// exactly like a person at the keyboard. Prints one JSON object per command.
//
//   akron-drive trusted
//   akron-drive activate <bundleId>
//   akron-drive find  <bundleId> [--role R] [--title T] [--contains C] [--all]
//   akron-drive click <bundleId> [--role R] [--title T] [--contains C] [--nth N]
//   akron-drive clickxy <x> <y>
//   akron-drive type  <bundleId> <text>  refuses when another app is in front (keystrokes are global)
//   akron-drive key   <bundleId> <combo> e.g. return, escape, cmd+n, shift+tab, f5
//   akron-drive texts <bundleId> [--limit N]   all visible text, for checks
//   akron-drive front                    bundle id of the frontmost app
//
// Build: swiftc -O e2e/robot/akron-drive.swift -o e2e/robot/.bin/akron-drive
import AppKit
import ApplicationServices
import Foundation

// MARK: - Output

func emit(_ obj: [String: Any]) -> Never {
    let data = (try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])) ?? Data("{}".utf8)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
    exit(obj["ok"] as? Bool == false ? 1 : 0)
}
func fail(_ msg: String) -> Never { emit(["ok": false, "error": msg]) }

// MARK: - Accessibility helpers

func attr(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var v: AnyObject?
    return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}
func str(_ el: AXUIElement, _ name: String) -> String {
    if let s = attr(el, name) as? String { return s }
    if let n = attr(el, name) as? NSNumber { return n.stringValue }
    return ""
}
func frame(_ el: AXUIElement) -> CGRect? {
    guard let pv = attr(el, kAXPositionAttribute), let sv = attr(el, kAXSizeAttribute) else { return nil }
    var p = CGPoint.zero, s = CGSize.zero
    AXValueGetValue(pv as! AXValue, .cgPoint, &p)
    AXValueGetValue(sv as! AXValue, .cgSize, &s)
    return CGRect(origin: p, size: s)
}
func children(_ el: AXUIElement) -> [AXUIElement] {
    (attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []
}

struct Node { let el: AXUIElement; let role: String; let subrole: String; let label: String; let frame: CGRect? }

func label(of el: AXUIElement) -> String {
    let parts = [str(el, kAXTitleAttribute), str(el, kAXDescriptionAttribute), str(el, kAXValueAttribute), str(el, kAXHelpAttribute), str(el, "AXPlaceholderValue")]
    return parts.filter { !$0.isEmpty }.joined(separator: " | ")
}

func app(_ bundleId: String) -> (AXUIElement, NSRunningApplication) {
    guard let ra = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first else { fail("app not running: \(bundleId)") }
    let el = AXUIElementCreateApplication(ra.processIdentifier)
    // Electron/Chromium only builds the web accessibility tree when asked.
    AXUIElementSetAttributeValue(el, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    AXUIElementSetAttributeValue(el, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    return (el, ra)
}

func walk(_ root: AXUIElement, limit: Int = 20000) -> [Node] {
    var out: [Node] = []
    var queue: [AXUIElement] = []
    if let wins = attr(root, kAXWindowsAttribute) as? [AXUIElement] { queue.append(contentsOf: wins) }
    queue.append(contentsOf: children(root).filter { str($0, kAXRoleAttribute) == "AXMenuBar" ? false : true })
    var seen = 0
    var seenKeys = Set<String>()
    while !queue.isEmpty && seen < limit {
        let el = queue.removeFirst()
        seen += 1
        let n = Node(el: el, role: str(el, kAXRoleAttribute), subrole: str(el, kAXSubroleAttribute), label: label(of: el), frame: frame(el))
        // Windows are reachable both as AXWindows and as app children: walk each once.
        if n.role == "AXWindow" {
            let key = "\(n.label)|\(n.frame.map { "\($0)" } ?? "")"
            if !seenKeys.insert(key).inserted { continue }
        }
        out.append(n)
        queue.append(contentsOf: children(el))
    }
    return out
}

struct Filter { var subrole: String?; var role: String?; var title: String?; var contains: String?; var nth = 0; var all = false; var limit = 400 }
func parseFilter(_ args: ArraySlice<String>) -> Filter {
    var f = Filter(); var i = args.startIndex
    while i < args.endIndex {
        let a = args[i]; let v = i + 1 < args.endIndex ? args[i + 1] : ""
        switch a {
        case "--role": f.role = v; i += 2
        case "--subrole": f.subrole = v; i += 2
        case "--title": f.title = v; i += 2
        case "--contains": f.contains = v; i += 2
        case "--nth": f.nth = Int(v) ?? 0; i += 2
        case "--limit": f.limit = Int(v) ?? 400; i += 2
        case "--all": f.all = true; i += 1
        default: i += 1
        }
    }
    return f
}
func matches(_ n: Node, _ f: Filter) -> Bool {
    if let r = f.role, n.role != r { return false }
    if let r = f.subrole, n.subrole != r { return false }
    if let t = f.title {
        let parts = n.label.components(separatedBy: " | ")
        if !parts.contains(where: { $0.caseInsensitiveCompare(t) == .orderedSame }) { return false }
    }
    if let c = f.contains, n.label.range(of: c, options: .caseInsensitive) == nil { return false }
    guard let fr = n.frame, fr.width > 0, fr.height > 0 else { return false }
    return true
}
func describe(_ n: Node) -> [String: Any] {
    let fr = n.frame ?? .zero
    return ["role": n.role, "label": String(n.label.prefix(200)), "x": Int(fr.minX), "y": Int(fr.minY), "w": Int(fr.width), "h": Int(fr.height)]
}

// MARK: - Physical input (human pace)

let src = CGEventSource(stateID: .hidSystemState)
func post(_ e: CGEvent?) { e?.post(tap: .cghidEventTap) }
func sleepMs(_ ms: Int) { usleep(useconds_t(ms * 1000)) }

func physicalClick(_ p: CGPoint) {
    post(CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left))
    sleepMs(40)
    let down = CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: p, mouseButton: .left)
    down?.setIntegerValueField(.mouseEventClickState, value: 1)
    post(down); sleepMs(60)
    let up = CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left)
    up?.setIntegerValueField(.mouseEventClickState, value: 1)
    post(up); sleepMs(80)
}

// US ANSI key codes; the Unicode string is set too, so any layout gets the right character.
let KEYS: [Character: (CGKeyCode, Bool)] = {
    var t: [Character: (CGKeyCode, Bool)] = [:]
    let base: [Character: CGKeyCode] = ["a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46,
        "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29,
        "=": 24, "-": 27, "]": 30, "[": 33, "'": 39, ";": 41, "\\": 42, ",": 43, "/": 44, ".": 47, "`": 50, " ": 49, "\t": 48, "\n": 36]
    for (ch, code) in base {
        t[ch] = (code, false)
        if ch.isLetter { t[Character(ch.uppercased())] = (code, true) }
    }
    let shifted: [Character: Character] = ["!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0", "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "<": ",", ">": ".", "?": "/", "~": "`"]
    for (ch, of) in shifted { if let c = base[of] { t[ch] = (c, true) } }
    return t
}()

func typeText(_ s: String) {
    for ch in s {
        let (code, shift) = KEYS[ch] ?? (0, false)
        var utf16 = Array(String(ch).utf16)
        for isDown in [true, false] {
            let e = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: isDown)
            if shift { e?.flags = .maskShift }
            e?.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: &utf16)
            post(e)
            sleepMs(isDown ? 15 : 35)
        }
    }
}

let NAMED: [String: CGKeyCode] = ["return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51, "escape": 53, "esc": 53,
    "left": 123, "right": 124, "down": 125, "up": 126, "home": 115, "end": 119, "pageup": 116, "pagedown": 121, "forwarddelete": 117, ",": 43, ".": 47, "/": 44,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111]
/// The key code for a combo's main key, or nil when the name is unknown (item 6: never key code 0, which is "a").
func keyCode(for main: String) -> CGKeyCode? {
    if let c = NAMED[main] { return c }
    if main.count == 1, let k = KEYS[Character(main)] { return k.0 }
    return nil
}
func pressCombo(_ combo: String) {
    var flags: CGEventFlags = []
    var main = ""
    for part in combo.lowercased().split(separator: "+").map(String.init) {
        switch part {
        case "cmd", "command": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "alt", "option": flags.insert(.maskAlternate)
        case "ctrl", "control": flags.insert(.maskControl)
        default: main = part
        }
    }
    guard !main.isEmpty else { fail("no key in combo: \(combo)") }
    guard let code = keyCode(for: main) else { fail("unknown key: \(main)") }
    for isDown in [true, false] {
        let e = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: isDown)
        e?.flags = flags
        post(e)
        sleepMs(isDown ? 40 : 60)
    }
}

/// On-screen window rectangles of an app's processes (CGWindowList, normal layer).
func windowRects(_ bundleId: String) -> [[String: Any]] {
    let pids = Set(NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).map { $0.processIdentifier })
    let info = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
    return info.compactMap { w in
        guard let pid = w[kCGWindowOwnerPID as String] as? Int32, pids.contains(pid), (w[kCGWindowLayer as String] as? Int) == 0,
              let b = w[kCGWindowBounds as String] as? [String: Any] else { return nil }
        return ["id": w[kCGWindowNumber as String] as? Int ?? 0, "x": b["X"] ?? 0, "y": b["Y"] ?? 0, "w": b["Width"] ?? 0, "h": b["Height"] ?? 0]
    }
}
/// Item 12: a click lands only inside one of the app's own windows; an element whose frame is off every window
/// (scrolled away, behind another app, a stale tree) is reported, never clicked blind.
func insideAppWindow(_ p: CGPoint, _ bundleId: String) -> Bool {
    for w in windowRects(bundleId) {
        let x = (w["x"] as? NSNumber)?.doubleValue ?? 0, y = (w["y"] as? NSNumber)?.doubleValue ?? 0
        let wd = (w["w"] as? NSNumber)?.doubleValue ?? 0, ht = (w["h"] as? NSNumber)?.doubleValue ?? 0
        if CGRect(x: x, y: y, width: wd, height: ht).contains(p) { return true }
    }
    return false
}
/// Item 5: keystrokes go to whatever app is in front, so type and key refuse unless the target is.
func requireFront(_ bundleId: String) {
    let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""
    if front != bundleId { fail("another app is in front: \(front.isEmpty ? "(none)" : front) (wanted \(bundleId)); nothing was typed") }
}

// MARK: - Commands

let argv = CommandLine.arguments
guard argv.count >= 2 else { fail("usage: akron-drive <command> …") }
let cmd = argv[1]
let rest = argv.dropFirst(2)

switch cmd {
case "trusted":
    emit(["ok": true, "trusted": AXIsProcessTrusted()])
case "front":
    emit(["ok": true, "bundleId": NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""])
case "activate":
    guard let b = rest.first else { fail("activate needs a bundle id") }
    let (_, ra) = app(b)
    ra.activate(options: [.activateAllWindows])
    sleepMs(400)
    emit(["ok": true, "front": NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""])
case "find", "click", "texts":
    guard let b = rest.first else { fail("\(cmd) needs a bundle id") }
    if !AXIsProcessTrusted() { fail("this process is not trusted for Accessibility (System Settings › Privacy & Security › Accessibility)") }
    let (root, ra) = app(b)
    let f = parseFilter(rest.dropFirst())
    let nodes = walk(root)
    if cmd == "texts" {
        let texts = nodes.filter { ($0.role == "AXStaticText" || $0.role == "AXTextArea" || $0.role == "AXHeading") && !$0.label.isEmpty }.map { $0.label }
        emit(["ok": true, "count": texts.count, "texts": Array(texts.suffix(f.limit))])
    }
    var hitKeys = Set<String>()
    let hits = nodes.filter { matches($0, f) }.filter { n in
        hitKeys.insert("\(n.role)|\(n.label)|\(n.frame.map { "\($0)" } ?? "")").inserted
    }
    if cmd == "find" {
        emit(["ok": true, "count": hits.count, "matches": (f.all ? hits : Array(hits.prefix(25))).map(describe)])
    }
    guard f.nth < hits.count, let fr = hits[f.nth].frame else { fail("no element matches \(Array(rest.dropFirst()))") }
    if NSWorkspace.shared.frontmostApplication?.processIdentifier != ra.processIdentifier {
        ra.activate(options: [.activateAllWindows]); sleepMs(350)
    }
    let p = CGPoint(x: fr.midX, y: fr.midY)
    if !insideAppWindow(p, b) { fail("element centre (\(Int(p.x)), \(Int(p.y))) is outside every window of \(b): not clicked") }
    physicalClick(p)
    emit(["ok": true, "clicked": describe(hits[f.nth])])
case "setvalue":
    // Sets a text field's value through Accessibility (password fields refuse synthetic
    // typing under macOS Secure Input). The value comes from AKRON_DRIVE_VALUE so it never
    // shows in the process list or logs.
    guard let b = rest.first else { fail("setvalue needs a bundle id") }
    let value = ProcessInfo.processInfo.environment["AKRON_DRIVE_VALUE"] ?? ""
    let (root, _) = app(b)
    let f = parseFilter(rest.dropFirst())
    let hits = walk(root).filter { matches($0, f) }
    guard f.nth < hits.count else { fail("no element matches \(Array(rest.dropFirst()))") }
    AXUIElementSetAttributeValue(hits[f.nth].el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    let r = AXUIElementSetAttributeValue(hits[f.nth].el, kAXValueAttribute as CFString, value as CFString)
    if r != .success { fail("could not set value (AX error \(r.rawValue))") }
    emit(["ok": true])
case "windows":
    guard let b = rest.first else { fail("windows needs a bundle id") }
    emit(["ok": true, "windows": windowRects(b)])
case "clickxy":
    let xs = Array(rest)
    guard xs.count >= 2, let x = Double(xs[0]), let y = Double(xs[1]) else { fail("clickxy needs x y") }
    physicalClick(CGPoint(x: x, y: y))
    emit(["ok": true])
case "type":
    guard let b = rest.first else { fail("type needs a bundle id and the text") }
    requireFront(b)
    typeText(rest.dropFirst().joined(separator: " "))
    emit(["ok": true])
case "key":
    guard rest.count >= 2 else { fail("key needs a bundle id and a combo") }
    requireFront(rest[rest.startIndex])
    pressCombo(rest[rest.startIndex + 1])
    emit(["ok": true])
default:
    fail("unknown command \(cmd)")
}
