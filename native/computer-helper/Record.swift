import AppKit
import ApplicationServices
import Carbon

// MARK: - Showing a job once (`--record <pid,pid>`)
//
// A process of its own, like the input monitor, for as long as the person shows a job by hand. It listens only, sends nothing itself, and says on stdout what was done, one JSON line each:
//   {"evt":"start"|"app","app":…,"title":…,"url":…}                 the program in front, at the start and whenever it is another one
//   {"evt":"click","button":"left|right","count":1,"name":…,"role":…, "path":[…],"of":…,"nth":2,"on":true,"file":…,"x":…,"y":…}   a click, with the name of what was clicked; x and y count from the window's corner
//   {"evt":"drag","from":…,"to":…}  {"evt":"scroll","dy":…,"dx":…}  {"evt":"key","combo":"cmd+s"}
//   {"evt":"text","name":…,"role":…,"put":…,"keys":…,"whole":…}      what was typed into one field, once it is over
//   {"evt":"secret","name":…}                                         something was typed into a password field. What it was is not read, here or anywhere
//   {"evt":"page","url":…}                                            the address the browser went to
// The programs whose numbers are given (SwoopDive itself) are left out, and so is everything SwoopDive's own hands send.

let FIELDS: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"]
let HOLDS: Set<String> = ["AXButton", "AXLink", "AXMenuItem", "AXMenuBarItem", "AXPopUpButton", "AXMenuButton", "AXCheckBox", "AXRadioButton", "AXTextField", "AXTextArea", "AXComboBox", "AXTab", "AXDisclosureTriangle", "AXSwitch", "AXDockItem", "AXIncrementor", "AXSlider", "AXToggle"]
let NAMELESS: Set<String> = ["AXWindow", "AXApplication", "AXWebArea", "AXScrollArea", "AXSplitGroup", "AXGroup", "AXSheet", "AXToolbar", "AXTabGroup", "AXTable", "AXOutline", "AXList", "AXBrowser", "AXScrollBar", "AXSplitter", "AXMenu", "AXMenuBar", "AXUnknown", "AXLayoutArea"]
let SPECIAL: [Int: String] = [36: "return", 76: "return", 48: "tab", 53: "escape", 51: "backspace", 117: "delete", 123: "left", 124: "right", 125: "down", 126: "up", 115: "home", 119: "end", 116: "pageup", 121: "pagedown",
    122: "f1", 120: "f2", 99: "f3", 118: "f4", 96: "f5", 97: "f6", 98: "f7", 100: "f8", 101: "f9", 109: "f10", 103: "f11", 111: "f12"]

struct Seen {
    var pid: pid_t = 0, app = "", bundle = "", title = "", role = "", name = "", of = "", file = "", path: [String] = [], box: CGRect? = nil, win: CGRect? = nil, on: Bool? = nil, secure = false, el: AXUIElement? = nil
}

final class Recorder {
    let hand = DispatchQueue(label: "record", qos: .userInitiated) // in the order it was done
    let own: Set<pid_t>
    init(_ own: Set<pid_t>) { self.own = own }

    // ---- what stands at a place
    private func one(_ s: String, _ n: Int = 120) -> String { String(s.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ").prefix(n)) }
    private func up(_ el: AXUIElement) -> AXUIElement? { guard let p = axAttr(el, kAXParentAttribute), CFGetTypeID(p) == AXUIElementGetTypeID() else { return nil }; return (p as! AXUIElement) }
    private func words(_ el: AXUIElement, _ deep: Int = 4) -> String { // what is written on it, for a button that only holds a text
        var out: [String] = [], left = 24
        func go(_ e: AXUIElement, _ d: Int) { guard d > 0, left > 0 else { return }; left -= 1; let n = readNode(e); if n.role == "AXStaticText" { let t = one(n.value.isEmpty ? n.title : n.value); if !t.isEmpty { out.append(t) } } else if n.role == "AXImage", !n.desc.isEmpty { out.append(one(n.desc)) }; for c in n.children.prefix(12) { go(c, d - 1) } }
        for c in readNode(el).children.prefix(12) { go(c, deep) }; return one(out.joined(separator: " "))
    }
    private func label(_ n: AXNode) -> String {
        if !FIELDS.contains(n.role) { for t in [n.title, n.desc] where !one(t).isEmpty { return one(t) }; if n.role == "AXStaticText" { return one(n.value) }; let w = words(n.el); if !w.isEmpty { return w } }
        if let t = axAttr(n.el, kAXTitleUIElementAttribute), CFGetTypeID(t) == AXUIElementGetTypeID() { let m = readNode(t as! AXUIElement); let s = one(m.title.isEmpty ? m.value.isEmpty ? m.desc : m.value : m.title); if !s.isEmpty { return s } }
        for t in [n.title, n.desc, n.placeholder, n.help] where !one(t).isEmpty { return one(t) }
        return ""
    }
    private func owner(_ el: AXUIElement) -> pid_t { var p: pid_t = 0; return AXUIElementGetPid(el, &p) == .success ? p : 0 }
    private func about(_ el: AXUIElement, _ s: inout Seen) {
        s.pid = owner(el); let ra = NSRunningApplication(processIdentifier: s.pid); s.app = ra?.localizedName ?? ""; s.bundle = ra?.bundleIdentifier ?? ""
        if let w = axAttr(el, kAXWindowAttribute), CFGetTypeID(w) == AXUIElementGetTypeID() { let n = readNode(w as! AXUIElement); s.title = one(n.title); s.win = n.frame }
    }
    /// The control under a point: the nearest thing around it that one clicks, or the words themselves.
    func look(_ p: CGPoint) -> Seen? {
        if let w = windowAt(p), isBrittle(w.pid) { return nil }
        let sys = AXUIElementCreateSystemWide(); AXUIElementSetMessagingTimeout(sys, 0.4); var e: AXUIElement? = nil
        guard AXUIElementCopyElementAtPosition(sys, Float(p.x), Float(p.y), &e) == .success, let leaf = e else { return nil }
        return tell(leaf)
    }
    func tell(_ leaf: AXUIElement) -> Seen? {
        AXUIElementSetMessagingTimeout(leaf, 0.4); var s = Seen(); about(leaf, &s); let first = readNode(leaf); var n = first; var at: AXUIElement? = leaf; var hold: AXNode? = nil
        for _ in 0..<7 { guard let a = at else { break }; n = CFEqual(a, leaf) ? first : readNode(a); if HOLDS.contains(n.role) { hold = n; break }; if ["AXWindow", "AXWebArea", "AXRow", "AXApplication", "AXSheet"].contains(n.role) { break }; at = up(a) }
        let t = hold ?? first; s.role = t.role; s.el = t.el; s.box = t.frame; s.secure = t.subrole == "AXSecureTextField"; s.name = NAMELESS.contains(t.role) ? "" : label(t)
        if t.role == "AXCheckBox" || t.role == "AXSwitch" || t.role == "AXToggle" { s.on = t.value == "1" || t.value == "true" }
        if t.role == "AXMenuItem" || t.role == "AXMenuBarItem" { // the way to it: File > Export > PDF, or the field whose list it is
            var way: [String] = [s.name]; var q = up(t.el); for _ in 0..<12 { guard let x = q else { break }; let m = readNode(x); if m.role == "AXMenuItem" || m.role == "AXMenuBarItem" { way.insert(label(m), at: 0) } else if m.role == "AXPopUpButton" || m.role == "AXComboBox" { s.of = label(m); break } else if m.role == "AXMenuBar" || m.role == "AXWindow" { break }; q = up(x) }
            s.path = way.filter { !$0.isEmpty }
        }
        var f: AXUIElement? = leaf; for _ in 0..<4 { guard let x = f else { break }; if let u = axAttr(x, kAXURLAttribute) as? URL, u.isFileURL { s.file = u.path; break }; f = up(x) }
        return s
    }
    /// Which one of several with the same name, counted as one reads: from the top, then from the left. The only control among mere words is the only one: a display shows "7" as soon as the key "7" is pressed.
    private func nth(_ s: Seen) -> Int {
        guard !s.name.isEmpty, let el = s.el, let b = s.box, !["AXMenuItem", "AXMenuBarItem", "AXDockItem"].contains(s.role), let w = axAttr(el, kAXWindowAttribute), CFGetTypeID(w) == AXUIElementGetTypeID() else { return 0 }
        var queue = [w as! AXUIElement], head = 0, all: [CGRect] = [], works: [CGRect] = []; let end = Date().addingTimeInterval(0.25); let want = s.name.lowercased()
        while head < queue.count, head < 3000 { if Date() > end { return 0 }; let n = readNode(queue[head]); head += 1; queue.append(contentsOf: n.children.prefix(400)); guard let f = n.frame, f.width > 0, f.height > 0, [n.title, n.desc, n.role == "AXStaticText" ? n.value : ""].contains(where: { one($0).lowercased() == want }) else { continue }
            if !["AXStaticText", "AXGroup", "AXImage", "AXHeading"].contains(n.role) { works.append(f) }; if !all.contains(where: { abs($0.midX - f.midX) < 14 && abs($0.midY - f.midY) < 14 }) { all.append(f) } }
        guard all.count > 1, !(works.count == 1 && works[0].intersects(b)) else { return 0 }
        let l = all.sorted { a, c in let over = Swift.min(a.maxY, c.maxY) - Swift.max(a.minY, c.minY); return over >= Swift.min(a.height, c.height) * 0.5 ? a.minX < c.minX : a.minY < c.minY }
        return (l.firstIndex { $0.intersects(b) } ?? -1) + 1
    }

    // ---- the program in front
    private var front: pid_t = 0
    func mine(_ pid: pid_t) -> Bool { own.contains(pid) }
    private func page(_ pid: pid_t) -> String { // the address of the page in a browser
        guard let ra = NSRunningApplication(processIdentifier: pid) else { return "" }; let app = axApp(ra); guard let w = axAttr(app, kAXFocusedWindowAttribute), CFGetTypeID(w) == AXUIElementGetTypeID() else { return "" }
        var queue = [w as! AXUIElement], head = 0; let end = Date().addingTimeInterval(0.3)
        while head < queue.count, head < 600, Date() < end { let n = readNode(queue[head]); head += 1; if n.role == "AXWebArea" { return (axAttr(n.el, kAXURLAttribute) as? URL)?.absoluteString ?? "" }; queue.append(contentsOf: n.children.prefix(60)) }
        return ""
    }
    func came(_ pid: pid_t, _ evt: String = "app") {
        guard pid > 0, !mine(pid), pid != front || evt == "start" else { return }; endText(); front = pid; let ra = NSRunningApplication(processIdentifier: pid)
        send(["evt": evt, "app": ra?.localizedName ?? "", "bundle": ra?.bundleIdentifier ?? "", "title": one(frontTitle(pid)), "url": page(pid)])
    }

    // ---- the mouse
    private var rest = CGPoint.zero, over: (Seen, CGPoint)? = nil, down: (Seen?, CGPoint, Date)? = nil, wheel = (0.0, 0.0)
    /// While the pointer rests on something its name is read, because a click can make it go away at once.
    func moved(_ p: CGPoint) { rest = p; hand.asyncAfter(deadline: .now() + 0.09) { [self] in guard hypot(rest.x - p.x, rest.y - p.y) < 2, down == nil else { return }; if let s = look(p), !mine(s.pid) { over = (s, p) } } }
    func pressed(_ p: CGPoint, _ button: String, _ count: Int) {
        endWheel(); endText()
        var s = look(p); if let o = over, hypot(o.1.x - p.x, o.1.y - p.y) < 6, s == nil || s!.name.isEmpty || (s!.pid != o.0.pid && !mine(s!.pid)) || (o.0.role == "AXMenuItem" && s!.role != "AXMenuItem") { s = o.0 }
        if let o = over, let b = o.0.box, b.contains(p), let now = s, now.role == o.0.role, now.name == o.0.name, now.on != o.0.on { s!.on = o.0.on } // as it stood before the click
        down = (s, p, Date()); if let q = s, mine(q.pid) { return }
        clicked(s, p, button, count)
    }
    private func clicked(_ s: Seen?, _ p: CGPoint, _ button: String, _ count: Int) {
        var e: [String: Any] = ["evt": "click", "button": button, "count": count]
        if let s = s {
            if s.pid > 0, s.pid != front, !["com.apple.dock", "com.apple.controlcenter", "com.apple.systemuiserver", "com.apple.notificationcenterui", "com.apple.Spotlight", "com.apple.WindowManager"].contains(s.bundle), NSRunningApplication(processIdentifier: s.pid)?.activationPolicy == .regular { came(s.pid) }
            e["app"] = s.app; e["bundle"] = s.bundle; e["title"] = s.title; e["role"] = s.role; e["name"] = s.name; if !s.path.isEmpty { e["path"] = s.path }; if !s.of.isEmpty { e["of"] = s.of }; if !s.file.isEmpty { e["file"] = s.file }; if let o = s.on { e["on"] = o }; if s.secure { e["secure"] = true }
            let n = count == 1 ? nth(s) : 0; if n > 0 { e["nth"] = n }
        }
        let w = s?.win ?? windowAt(p)?.box; if let w = w { e["x"] = Int(p.x - w.minX); e["y"] = Int(p.y - w.minY) }
        send(e)
    }
    func lifted(_ p: CGPoint) {
        guard let d = down else { return }; down = nil; if let s = d.0, mine(s.pid) { return }
        if hypot(d.1.x - p.x, d.1.y - p.y) > 10 { let s = over?.0.role == "AXMenuItem" ? over?.0 : look(p)
            if let m = s, m.role == "AXMenuItem" { clicked(m, p, "left", 1); return } // held down through a menu
            send(["evt": "drag", "from": d.0?.name ?? "", "role": d.0?.role ?? "", "to": s?.name ?? "", "toRole": s?.role ?? "", "app": d.0?.app ?? ""]) }
        hand.asyncAfter(deadline: .now() + 0.12) { [self] in watch() }
    }
    func turned(_ dy: Double, _ dx: Double) { wheel.0 += dy; wheel.1 += dx }
    func endWheel() { if abs(wheel.0) + abs(wheel.1) > 40, !mine(front) { send(["evt": "scroll", "dy": Int(wheel.0), "dx": Int(wheel.1)]) }; wheel = (0, 0) }

    // ---- the keyboard
    private final class Field { var s = Seen(); var before: String? = nil; var now: String? = nil; var keys = "", after = "", loose = false, typed = false, secret = false }
    private var field: Field? = nil
    private func focused() -> AXUIElement? { let sys = AXUIElementCreateSystemWide(); AXUIElementSetMessagingTimeout(sys, 0.4); guard let f = axAttr(sys, kAXFocusedUIElementAttribute), CFGetTypeID(f) == AXUIElementGetTypeID() else { return nil }; return (f as! AXUIElement) }
    private func value(_ f: Field) -> String? { guard !f.secret, let el = f.s.el, FIELDS.contains(f.s.role) else { return nil }; return axAttr(el, kAXValueAttribute).map { String(axString($0).prefix(200000)) } }
    /// Looks which field has the keyboard. What stands in it is read before the first key, never in a password field.
    func watch() {
        guard let el = focused() else { return }; let pid = owner(el); if mine(pid) { return }
        if let f = field, let was = f.s.el, CFEqual(was, el) { if f.typed, !f.secret { read(f) } else if f.secret, !f.typed, IsSecureEventInputEnabled(), let n = axAttr(el, kAXNumberOfCharactersAttribute) as? Int, n > 0 { f.typed = true }; return }
        endText("left"); let f = Field(); f.s = tell(el) ?? Seen(); f.s.el = el; let r = readNode(el); f.s.role = r.role; f.s.secure = r.subrole == "AXSecureTextField"; f.secret = f.s.secure || IsSecureEventInputEnabled(); f.before = value(f); f.now = f.before; field = f
    }
    private func read(_ f: Field) { if let v = value(f) { f.now = v; f.after = "" } }
    func key(_ code: Int, _ flags: CGEventFlags, _ chars: String) {
        endWheel(); if front > 0, NSWorkspace.shared.frontmostApplication.map({ mine($0.processIdentifier) }) == true { return }
        let mods = [(CGEventFlags.maskCommand, "cmd"), (.maskControl, "ctrl"), (.maskAlternate, "alt"), (.maskShift, "shift")].filter { flags.contains($0.0) }.map { $0.1 }; let hard = flags.contains(.maskCommand) || flags.contains(.maskControl); let named = SPECIAL[code]
        if field == nil || field!.s.el == nil { watch() }; if field == nil { field = Field() }; let f = field!
        if f.secret { if named == "return" || named == "tab" { endText("key"); send(["evt": "key", "combo": named!]) } else if !hard { f.typed = true }; return }
        if !hard, named == nil, let c = chars.unicodeScalars.first, c.value >= 32, c.value != 127, !(0xF700...0xF8FF).contains(c.value) { f.typed = true; f.keys += chars; f.after += chars; later(f); return }
        if named == "backspace", f.typed, !hard, !f.keys.isEmpty { f.keys = flags.contains(.maskAlternate) ? "" : String(f.keys.dropLast()); if flags.contains(.maskAlternate) { f.loose = true }; if !f.after.isEmpty { f.after = String(f.after.dropLast()) }; later(f); return }
        if f.typed, !hard, ["left", "right", "up", "down", "home", "end", "delete"].contains(named ?? "") { f.loose = true; later(f); return }
        var combo = mods; if !hard, mods == ["shift"], named == nil { combo = [] }; guard let k = named ?? printed(code, chars) else { return }; combo.append(k); let c = combo.joined(separator: "+")
        if f.typed, ["cmd+v", "cmd+z", "cmd+shift+z"].contains(c), f.before != nil { f.loose = true; later(f); return } // a part of the typing: what it made of the field is read
        if c == "cmd+v", f.before != nil { hand.asyncAfter(deadline: .now() + 0.25) { [self] in var put = ""; if let v = value(f), let b = f.before, v != b { put = Recorder.differs(b, v).put; f.before = v; f.now = v }; send(["evt": "key", "combo": c, "put": String(put.prefix(4000)), "name": f.s.name, "role": f.s.role]) }; return }
        endText(c == "return" ? "return" : "key"); send(["evt": "key", "combo": c]); if named == "return", f.s.role == "AXTextField" || f.s.role == "AXComboBox" { address() }
        hand.asyncAfter(deadline: .now() + 0.15) { [self] in watch() }
    }
    private func printed(_ code: Int, _ chars: String) -> String? { if code == 49 { return "space" }; let c = chars.lowercased(); if let u = c.unicodeScalars.first, u.value >= 33, u.value < 127 { return String(u) }
        for (ch, s) in asciiMap() where Int(s.code) == code && ch.count == 1 && s.flags.isEmpty { return ch.lowercased() }; return c.isEmpty ? nil : c }
    private func later(_ f: Field) { hand.asyncAfter(deadline: .now() + 0.07) { [self] in if field === f { read(f) } } }
    private func address() { let pid = front; hand.asyncAfter(deadline: .now() + 1.2) { [self] in guard pid == front else { return }; let u = page(pid); if !u.isEmpty { send(["evt": "page", "url": u]) } } }
    static func differs(_ a: String, _ b: String) -> (put: String, cut: Int) { let x = Array(a), y = Array(b); var i = 0; while i < x.count, i < y.count, x[i] == y[i] { i += 1 }; var j = 0; while j < x.count - i, j < y.count - i, x[x.count - 1 - j] == y[y.count - 1 - j] { j += 1 }; return (String(y[i..<(y.count - j)]), x.count - i - j) }
    func endText(_ how: String = "click") {
        guard let f = field else { return }; field = nil; guard f.typed else { return }
        if f.secret { send(["evt": "secret", "name": f.s.name, "app": f.s.app, "by": how, "title": f.s.title]); return }
        var e: [String: Any] = ["evt": "text", "name": f.s.name, "role": f.s.role, "app": f.s.app, "title": f.s.title, "by": how, "keys": String(f.keys.prefix(20000))]
        if let b = f.before, let v = f.now { let d = Recorder.differs(b, v); e["put"] = String((d.put + f.after).prefix(20000)); e["cut"] = d.cut; if v.count <= 400 { e["whole"] = v + f.after }; e["empty"] = b.isEmpty }; if f.loose { e["loose"] = true }
        send(e)
    }
}

var recorder: Recorder! = nil
var recordTap: CFMachPort? = nil
func runRecord(_ pids: String) -> Never {
    setvbuf(stdout, nil, _IOLBF, 0)
    guard AXIsProcessTrusted() else { send(["evt": "error", "code": "no_access", "error": "Accessibility is not turned on"]); exit(2) }
    recorder = Recorder(Set(pids.split(separator: ",").compactMap { pid_t($0) })); let types: [CGEventType] = [.keyDown, .mouseMoved, .leftMouseDown, .leftMouseUp, .rightMouseDown, .scrollWheel]
    let cb: CGEventTapCallBack = { _, type, event, _ in
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput { if let t = recordTap { CGEvent.tapEnable(tap: t, enable: true) }; return Unmanaged.passUnretained(event) }
        if event.getIntegerValueField(.eventSourceUserData) == AKRON_MARK { return Unmanaged.passUnretained(event) }
        let p = event.location; let r = recorder!
        switch type {
        case .mouseMoved: r.moved(p)
        case .leftMouseDown, .rightMouseDown: let n = Int(event.getIntegerValueField(.mouseEventClickState)), b = type == .rightMouseDown || event.flags.contains(.maskControl) ? "right" : "left"; r.hand.async { r.pressed(p, b, Swift.max(1, n)) }
        case .leftMouseUp: r.hand.async { r.lifted(p) }
        case .scrollWheel: let y = event.getDoubleValueField(.scrollWheelEventPointDeltaAxis1), x = event.getDoubleValueField(.scrollWheelEventPointDeltaAxis2); r.hand.async { r.turned(y, x) }
        case .keyDown:
            var n = 0; var u = [UniChar](repeating: 0, count: 8); event.keyboardGetUnicodeString(maxStringLength: 8, actualStringLength: &n, unicodeString: &u); let s = String(utf16CodeUnits: u, count: n), code = Int(event.getIntegerValueField(.keyboardEventKeycode)), f = event.flags; r.hand.async { r.key(code, f, s) }
        default: break
        }
        return Unmanaged.passUnretained(event)
    }
    var mask: CGEventMask = 0; for t in types { mask |= 1 << t.rawValue }
    guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly, eventsOfInterest: mask, callback: cb, userInfo: nil) else { send(["evt": "error", "code": "no_tap", "error": "could not listen (Accessibility permission?)"]); exit(2) }
    recordTap = tap; CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0), .commonModes); CGEvent.tapEnable(tap: tap, enable: true); refreshLayout()
    NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { n in guard let a = n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }; let pid = a.processIdentifier; recorder.hand.asyncAfter(deadline: .now() + 0.2) { recorder.came(pid); recorder.watch() } }
    Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { _ in recorder.hand.async { recorder.watch() } }
    let web = URL(string: "https://example.com").flatMap { NSWorkspace.shared.urlForApplication(toOpen: $0) }?.deletingPathExtension().lastPathComponent ?? "" // the browser that opens an address by itself
    recorder.hand.async { send(["evt": "ready", "version": HELPER_VERSION, "pid": Int(getpid()), "browser": web]); if let f = realFront() { recorder.came(f.processIdentifier, "start") }; recorder.watch() }
    DispatchQueue.global().async { // the input is closed: what is still being typed is said, then it is over
        while readLine(strippingNewline: true) != nil {}
        recorder.hand.sync { recorder.endWheel(); recorder.endText("stop"); send(["evt": "end"]) }; exit(0)
    }
    CFRunLoopRun(); exit(0)
}
