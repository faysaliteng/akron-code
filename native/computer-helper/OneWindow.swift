// "One window only" and "Which screen": the two settings of SwoopDive that make the screen smaller.
//
// One window only. While the person has chosen a window, every request carries `onlyWindow` {id, pid, began}, and from then on this process
// knows no other: `windowsNow` gives the windows that belong and nothing else, so what a click is aimed at, which menus are open and what the
// picture shows all follow from one answer. The picture is made of these windows only, so nothing else is ever in it.
//
// What belongs: the window; what hangs on it (sheets, popovers, windows of its own); a menu or a list that pops up while it has the keyboard;
// a dialog or a panel that came up out of it; the window for opening and saving; what a service of macOS draws over it for this program; the
// next tab of the same window; the menu bar of its program, without the entries that lead to other windows. What does not: every other ordinary
// window of the same program, whatever it opens as one, all other programs, notices, the Dock, and the questions of macOS itself (permissions,
// passwords). In doubt a window does not belong.
//
// Which screen. A request may name a display by its key; the picture is then of that one, and it is said when it is not there any more.
import AppKit
import ApplicationServices
import ScreenCaptureKit

// MARK: - What belongs

struct WindowFact {
    let id: Int, pid: pid_t, layer: Int, box: CGRect
    var parent = 0       // the window it hangs on, by the window server's own word
    var kind = ""        // standard, dialog, panel, other; empty: the program does not say
    var modal = false
    var main = false     // a window that belongs was the program's main one when this one came up
    var first = false    // it was there before the job
    var service = false  // drawn by the service for opening and saving
    var helper = false   // of a service of macOS that works for this program
}

enum Belonging {
    /// Programs of macOS that draw a part of somebody else's window. Never those that ask for a password or a permission.
    static let services = ["com.apple.appkit.xpc.", "com.apple.webkit.", "com.apple.safari."]
    static func isService(_ bundle: String) -> Bool { let b = bundle.lowercased(); return services.contains { b.hasPrefix($0) } }

    static func of(_ chosen: Set<Int>, _ pid: pid_t, _ all: [WindowFact], parents: [Int: Int] = [:]) -> Set<Int> {
        var out = chosen, up = parents
        for w in all where w.parent > 0 { up[w.id] = w.parent }
        let boxes = { () -> [CGRect] in all.filter { out.contains($0.id) }.map { $0.box } }
        /// nil: it hangs on nothing.
        func hangs(_ id: Int) -> Bool? {
            guard var at = up[id], at > 0 else { return nil }
            for _ in 0..<20 { if out.contains(at) { return true }; guard let next = up[at], next > 0, next != at else { return false }; at = next }
            return false
        }
        func belongs(_ w: WindowFact) -> Bool {
            if w.pid != pid && !w.helper { return false }
            if let h = hangs(w.id) { return h }
            if w.pid != pid { return w.main && boxes().contains { $0.intersects(w.box) } }
            if w.layer >= 100 { return w.main }
            if w.kind == "standard" { return w.service && w.main }
            if w.kind.isEmpty { return false }
            return w.main && (!w.first || w.modal)
        }
        var grew = true
        while grew { grew = false; for w in all where !out.contains(w.id) && belongs(w) { out.insert(w.id); grew = true } }
        return out
    }
}

// MARK: - The chosen window

typealias SkyMain = @convention(c) () -> Int32
typealias SkyQuery = @convention(c) (Int32, CFArray, Int32) -> Unmanaged<CFTypeRef>?
typealias SkyCopy = @convention(c) (CFTypeRef) -> Unmanaged<CFTypeRef>?
typealias SkyNext = @convention(c) (CFTypeRef) -> Bool
typealias SkyNumber = @convention(c) (CFTypeRef) -> UInt32
typealias SkySpaces = @convention(c) (Int32, Int32, CFArray) -> Unmanaged<CFArray>?
let skyMain = symbol("SLSMainConnectionID", SkyMain.self), skyQuery = symbol("SLSWindowQueryWindows", SkyQuery.self), skyCopy = symbol("SLSWindowQueryResultCopyWindows", SkyCopy.self)
let skyNext = symbol("SLSWindowIteratorAdvance", SkyNext.self), skyParent = symbol("SLSWindowIteratorGetParentID", SkyNumber.self), skyId = symbol("SLSWindowIteratorGetWindowID", SkyNumber.self)
let skySpaces = symbol("SLSCopySpacesForWindows", SkySpaces.self)

/// The windows these hang on, and those in turn. Without the interface nothing hangs on anything: a sheet then does not belong, rather than too much.
func parentsOf(_ ids: [Int]) -> [Int: Int] {
    guard let main = skyMain, let query = skyQuery, let copy = skyCopy, let next = skyNext, let parent = skyParent, let id = skyId else { return [:] }
    var out: [Int: Int] = [:], ask = ids
    for _ in 0..<6 where !ask.isEmpty {
        guard let q = query(main(), ask.map { NSNumber(value: UInt32($0)) } as CFArray, Int32(ask.count))?.takeRetainedValue(), let it = copy(q)?.takeRetainedValue() else { break }
        var more: [Int] = []
        while next(it) { let w = Int(id(it)), p = Int(parent(it)); out[w] = p; if p > 0, out[p] == nil { more.append(p) } }
        ask = more
    }
    return out
}
func windowIdOf(_ el: AXUIElement) -> Int { var id: UInt32 = 0; return windowOfElement?(el, &id) == 0 ? Int(id) : 0 }
/// When this process was started: a number of a process is given again after its end.
func beganAt(_ pid: pid_t) -> Double {
    var i = proc_bsdinfo(); let n = Int32(MemoryLayout<proc_bsdinfo>.size)
    return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &i, n) == n ? Double(i.pbi_start_tvsec) + Double(i.pbi_start_tvusec) / 1e6 : 0
}
/// One window by its number, also one that is not on the screen.
func windowById(_ id: Int) -> [String: Any]? {
    var p: UnsafeRawPointer? = UnsafeRawPointer(bitPattern: id)
    guard id > 0, let a = withUnsafeMutablePointer(to: &p, { CFArrayCreate(nil, $0, 1, nil) }) else { return nil }
    return (CGWindowListCreateDescriptionFromArray(a) as? [[String: Any]])?.first
}

/// One look at the chosen window: on the screen, still known to macOS, the program answers, names it among its windows, is hidden, it lies on another desktop.
struct Look {
    var ended = false, seen = false, known = false, answers = false, listed = false, away = false, elsewhere = false
    var says: String {
        if ended { return "gone" }; if seen { return "there" }; if !known { return "gone" }
        // A program may keep a closed window for later: macOS still knows it then, but the program does not name it any more.
        return !answers || listed || away || elsewhere ? "hidden" : "gone"
    }
    static func settled(sure: Bool = false, wait: () -> Void, _ look: () -> Look) -> String {
        var l = look(); if sure { return l.says }
        for _ in 0..<4 where l.says == "gone" && !l.ended { wait(); l = look() }
        return l.says
    }
}

final class Kept {
    struct Seen { var kind = "", modal = false, main = false, first = false, service = false, at = Date.distantPast, since = Date() }
    let first: Int, pid: pid_t, began: Double
    private(set) var id: Int                    // another one after a change to the next tab
    private var former: Set<Int> = [], beside: Set<Int> = [], seen: [Int: Seen] = [:], last: Set<Int>, looked = false
    private var ours = false                // the main window of the program belonged when it was last looked at; a panel that has closed since then says nothing any more
    private var mainAt = Date.distantPast, title = "", focusAt = Date.distantPast, focusIs = false, panels: [Int: (Bool, Date)] = [:]
    private let lock = NSRecursiveLock()
    var lost = "", made: Set<Int>? = nil, madeFocus = 0 // `lost`: why nothing more of this request goes out; `made`: only in the tests
    init(id: Int, pid: pid_t, began: Double, title: String = "") { first = id; self.id = id; self.pid = pid; self.began = began; self.title = title; last = [id] }
    var running: NSRunningApplication? { NSRunningApplication(processIdentifier: pid) }
    var alive: Bool { if made != nil { return true }; guard let ra = running, !ra.isTerminated else { return false }; return began <= 0 || abs(beganAt(pid) - began) < 1 }
    private func app() -> AXUIElement { let el = AXUIElementCreateApplication(pid); AXUIElementSetMessagingTimeout(el, 0.3); return el }
    private func axWindow(_ name: String) -> Int { guard let w = axAttr(app(), name), CFGetTypeID(w) == AXUIElementGetTypeID() else { return 0 }; return windowIdOf(w as! AXUIElement) }
    private func axWindows() -> [AXUIElement] { (axAttr(app(), kAXWindowsAttribute) as? [AXUIElement]) ?? [] }

    /// Those of all the windows on the screen that belong. `all`: every one, the front one first.
    func family(_ all: [ScreenWindow]) -> Set<Int> {
        if let m = made { return m }
        lock.lock(); defer { lock.unlock() }
        guard alive else { return [] }
        hop(all)
        let here = all.filter { $0.pid == pid || Belonging.isService(bundle($0.pid)) && serves($0.pid) }, parents = parentsOf(here.map { $0.id }), there = Set(here.map { $0.id })
        // The frame of a question (NSAlert) stands nowhere on the screen: what is seen hangs on it. So those are asked about, too.
        let mine = here + parents.keys.filter { !there.contains($0) && $0 != id && !former.contains($0) }.compactMap { n -> ScreenWindow? in
            guard let d = windowById(n), (d[kCGWindowOwnerPID as String] as? Int) == Int(pid), let b = d[kCGWindowBounds as String], let box = CGRect(dictionaryRepresentation: b as! CFDictionary) else { return nil }
            return ScreenWindow(id: n, pid: pid, layer: (d[kCGWindowLayer as String] as? Int) ?? 0, box: box)
        }
        let fresh = mine.filter { seen[$0.id] == nil || (seen[$0.id]!.kind.isEmpty && $0.layer < 100 && (parents[$0.id] ?? 0) == 0 && -seen[$0.id]!.at.timeIntervalSinceNow > 0.08) || late(seen[$0.id]!) }
        let mains = { [self] (m: Int) in m == id || former.contains(m) || last.contains(m) }
        var now = 0
        if !fresh.isEmpty || -mainAt.timeIntervalSinceNow > 0.1 {
            now = axWindow(kAXMainWindowAttribute); let before = ours
            if !fresh.isEmpty {
                var kinds: [Int: (String, Bool)] = [:]
                for w in axWindows() { let s = axString(axAttr(w, kAXSubroleAttribute)); kinds[windowIdOf(w)] = (s == "AXStandardWindow" ? "standard" : s.hasSuffix("Dialog") ? "dialog" : s.hasSuffix("FloatingWindow") ? "panel" : "other", (axAttr(w, kAXModalAttribute) as? Bool) == true) }
                for w in fresh {
                    var s = seen[w.id] ?? Seen(kind: "", modal: false, main: now == w.id || now == 0 ? before : mains(now), first: !looked, service: false); s.at = Date()
                    if let k = kinds[w.id] { s.kind = k.0; s.modal = k.1; if k.0 == "standard", w.id != id { s.service = dialogService(w) != nil } }
                    seen[w.id] = s
                }
            }
            mainAt = Date()
            if let w = axWindows().first(where: { windowIdOf($0) == id }) { title = axString(axAttr(w, kAXTitleAttribute)) }
        }
        looked = true
        let facts = mine.map { w -> WindowFact in let s = seen[w.id] ?? Seen(); return WindowFact(id: w.id, pid: w.pid, layer: w.layer, box: w.box, parent: parents[w.id] ?? 0, kind: s.kind, modal: s.modal, main: s.main, first: s.first, service: s.service, helper: w.pid != pid) }
        last = Belonging.of(former.union([id]), pid, facts, parents: parents)
        if last.contains(now) { ours = true } else if there.contains(now) { ours = false } // one that has just closed is named for a moment longer
        return last
    }
    /// The window for opening or saving comes up before the service has drawn into it: for a moment it looks like any other new window, so it is asked about again.
    private func late(_ s: Seen) -> Bool { s.kind == "standard" && s.main && !s.first && !s.service && -s.since.timeIntervalSinceNow < 4 && -s.at.timeIntervalSinceNow > 0.08 }
    /// The next tab of the same window is another window to macOS: it takes the place of the one before, whose name then stands in the row of tabs.
    private func hop(_ all: [ScreenWindow]) {
        if all.contains(where: { $0.id == id }) { for w in all where w.pid == pid && w.layer == 0 && w.id != id { beside.insert(w.id) }; return }
        guard !title.isEmpty, let d = windowById(id), let b = d[kCGWindowBounds as String], let box = CGRect(dictionaryRepresentation: b as! CFDictionary) else { return }
        for w in all where w.pid == pid && w.layer == 0 && !beside.contains(w.id) && abs(w.box.minX - box.minX) < 2 && abs(w.box.minY - box.minY) < 2 && abs(w.box.width - box.width) < 2 && abs(w.box.height - box.height) < 60 {
            guard let el = axWindows().first(where: { windowIdOf($0) == w.id }) else { continue }
            let row = ((axAttr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []).first { axString(axAttr($0, kAXRoleAttribute)) == "AXTabGroup" }
            let tabs = row.map { ((axAttr($0, kAXChildrenAttribute) as? [AXUIElement]) ?? []).map { axString(axAttr($0, kAXTitleAttribute)) } } ?? []
            if tabs.contains(title) { former.insert(id); id = w.id; title = axString(axAttr(el, kAXTitleAttribute)); return }
        }
    }
    private func bundle(_ p: pid_t) -> String { NSRunningApplication(processIdentifier: p)?.bundleIdentifier ?? "" }
    private func serves(_ p: pid_t) -> Bool { guard let r = responsible else { return false }; let q = r(p); return q == pid || q == r(pid) }

    func has(_ id: Int) -> Bool { family(windowsNow(all: true)).contains(id) }
    /// Does this piece of a program stand in a window that belongs? The window for opening and saving is drawn by a service, in a window of its own in the same place.
    func has(_ el: AXUIElement) -> Bool {
        let n = windowIdOf(el); if n <= 0 { return false }
        if has(n) { return true }
        lock.lock(); defer { lock.unlock() }
        if let p = panels[n], -p.1.timeIntervalSinceNow < 0.5 { return p.0 }
        var yes = false
        if let d = windowById(n), let p = d[kCGWindowOwnerPID as String] as? Int, p != Int(pid), Belonging.isService(bundle(pid_t(p))), serves(pid_t(p)), let b = d[kCGWindowBounds as String], let box = CGRect(dictionaryRepresentation: b as! CFDictionary) {
            let raw = windowsNow(all: true), ids = family(raw); yes = raw.contains { ids.contains($0.id) && abs($0.box.minX - box.minX) < 2 && abs($0.box.minY - box.minY) < 2 && abs($0.box.width - box.width) < 2 && abs($0.box.height - box.height) < 2 }
        }
        panels[n] = (yes, Date()); return yes
    }

    // MARK: Keys
    /// Has a window that belongs the keyboard of its program?
    func focused(fresh: Bool = false) -> Bool {
        if made != nil { return made!.contains(madeFocus) }
        lock.lock(); defer { lock.unlock() }
        if !fresh, -focusAt.timeIntervalSinceNow < 0.03 { return focusIs }
        let n = axWindow(kAXFocusedWindowAttribute)
        // A program that does not say it is believed only when it has no other window here.
        focusIs = n > 0 ? has(n) : { let raw = windowsNow(all: true), ids = family(raw); return !raw.contains { $0.pid == pid && $0.layer < 100 && $0.box.width > 60 && $0.box.height > 40 && !ids.contains($0.id) } }()
        focusAt = Date(); return focusIs
    }
    /// The window that takes the keys: the one that has them, when it belongs, else the front one of those that do.
    func keyWindow() -> Int {
        if made != nil { return made!.contains(madeFocus) ? madeFocus : id }
        let n = axWindow(kAXFocusedWindowAttribute); if n > 0, has(n) { return n }
        return windowsNow().first { $0.pid == pid && $0.layer < 100 && $0.box.width > 60 && $0.box.height > 40 }?.id ?? id
    }
    /// Before a key is sent the keyboard of the program has to be in this window. The person may be writing in another one of the same program: they are not disturbed for a while.
    func takeKeys() throws {
        if focused(fresh: true) { return }
        let until = Date().addingTimeInterval(2.5)
        while isRealFront(pid), Swift.min(idleMs(.keyDown), idleMs(.leftMouseDown)) < 1000 {
            if Date() > until { throw bad("busy", "the person is working in another window of this program right now; nothing was typed") }
            sleepMs(100)
        }
        let to = keyWindow()
        if let w = axWindows().first(where: { windowIdOf($0) == to }) ?? axWindows().first(where: { windowIdOf($0) == id }) { AXUIElementSetAttributeValue(w, kAXMainAttribute as CFString, kCFBooleanTrue); AXUIElementPerformAction(w, kAXRaiseAction as CFString) }
        awake = nil; wake(pid, to)
        for _ in 0..<20 { if focused(fresh: true) { return }; sleepMs(25) }
        throw bad("no_keys", "another window of this program has the keyboard, and it did not come back to the chosen one; nothing was typed")
    }
    /// The last question before anything leaves this process other than to one window: is it for this program, and is its keyboard still where it belongs?
    func mayPost(_ e: CGEvent) -> Bool {
        if !lost.isEmpty { return false }
        guard let to = targetPid, to == pid || (made == nil && Belonging.isService(bundle(to)) && serves(to)) else { lost = "that would have gone to another window; it was not sent"; return false }
        if [.keyDown, .keyUp, .flagsChanged].contains(e.type), !focused() { lost = "another window of this program took the keyboard; the rest was not typed"; return false }
        return true
    }

    // MARK: Where the real arrow may go
    /// Is a window that belongs the one that is seen at this point?
    func open(_ p: CGPoint, _ raw: [ScreenWindow]? = nil) -> Bool {
        let all = raw ?? windowsNow(all: true), dock = made == nil ? dockPid() : 0, notices = made == nil ? noticePid() : 0
        guard let w = all.first(where: { $0.layer < 500 && $0.box.contains(p) && $0.pid != signPid && $0.pid != dock && ($0.pid != notices || $0.layer < 1) }) else { return false }
        return family(all).contains(w.id)
    }
    private var spot: CGPoint? = nil
    /// This point, or the last one that was free, or any free one of the window; nil: nothing of it is seen.
    func safe(_ p: CGPoint) -> CGPoint? {
        let raw = windowsNow(all: true)
        if open(p, raw) { spot = p; return p }
        if let s = spot, open(s, raw) { return s }
        guard let b = raw.first(where: { $0.id == id })?.box else { return nil }
        for y in stride(from: b.minY + 12, to: b.maxY - 4, by: Swift.max(12, b.height / 24)) { for x in stride(from: b.minX + 12, to: b.maxX - 4, by: Swift.max(12, b.width / 24)) { let q = CGPoint(x: x.rounded(), y: y.rounded()); if open(q, raw) { spot = q; return q } } }
        return nil
    }
    func raise() { if let w = axWindows().first(where: { windowIdOf($0) == id }) { AXUIElementPerformAction(w, kAXRaiseAction as CFString) } }

    // MARK: Is it there?
    /// "there", "hidden" (put away, or on another desktop) or "gone". Gone ends a job, so one look that misses it is not enough.
    func state() -> String {
        if made != nil { return "there" }
        let s = Look.settled(sure: sure, wait: { sleepMs(60) }) { self.look() }; sure = s == "gone"; return s
    }
    private var sure = false                    // found closed before: not looked at several times again
    private func look() -> Look {
        guard alive else { return Look(ended: true) }
        let raw = windowsNow(all: true); lock.lock(); defer { lock.unlock() }
        _ = family(raw); if raw.contains(where: { $0.id == id }) { return Look(seen: true) }
        guard let d = windowById(id), (d[kCGWindowOwnerPID as String] as? Int) == Int(pid) else { return Look() }
        let all = axAttr(app(), kAXWindowsAttribute) as? [AXUIElement]
        guard let f = skySpaces, let main = skyMain else { return Look(known: true, answers: all != nil, listed: (all ?? []).contains { windowIdOf($0) == id }, away: running?.isHidden == true) }
        let other = !((f(main(), 6, [NSNumber(value: UInt32(id))] as CFArray)?.takeRetainedValue() as? [Any]) ?? []).isEmpty // 6: on a desktop that is not in front
        return Look(known: true, answers: all != nil, listed: (all ?? []).contains { windowIdOf($0) == id }, away: running?.isHidden == true, elsewhere: other)
    }
    func name() -> String { if let w = axWindows().first(where: { windowIdOf($0) == id }) { title = axString(axAttr(w, kAXTitleAttribute)) }; return title }
    /// Brings it back when it was put away or lies on another desktop. Not while the person is typing or clicking.
    func show() -> Bool {
        if state() == "there" { return true }
        if Swift.min(idleMs(.keyDown), idleMs(.leftMouseDown)) < 1500 { return false }
        if running?.isHidden == true { running?.unhide() }
        if let w = axWindows().first(where: { windowIdOf($0) == id }) { AXUIElementSetAttributeValue(w, kAXMinimizedAttribute as CFString, kCFBooleanFalse); AXUIElementPerformAction(w, kAXRaiseAction as CFString) } else { running?.activate(options: []) }
        for _ in 0..<60 { if state() == "there" { return true }; sleepMs(25) }
        return false
    }

    // MARK: The menu bar
    static let away: Set<String> = ["makeKeyAndOrderFront:", "arrangeInFront:", "hide:", "hideOtherApplications:", "unhideAllApplications:", "terminate:", "NSAlternateQuitMenuItem", "performMiniaturize:", "miniaturizeAll:", "mergeAllWindows:"]
    /// May this entry be shown and chosen? `ownMenu`: it stands in the menu with the program's name; `others`: the names of the windows that do not belong.
    static func may(_ title: String, _ ident: String, bar: Int?, ownMenu: Bool, more: Bool, others: [String]) -> Bool {
        if let b = bar { return b > 0 } // the first one is that of macOS
        if away.contains(ident) || (ownMenu && more) { return false } // behind "Services" are other programs
        return !others.contains { $0.count >= 4 && title.contains($0) }
    }
    func others() -> [String] {
        let raw = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? [], ids = family(windowsNow(all: true)), own = name()
        var out = raw.compactMap { w -> String? in guard let n = w[kCGWindowNumber as String] as? Int, !ids.contains(n), let t = w[kCGWindowName as String] as? String, (w[kCGWindowLayer as String] as? Int) == 0 else { return nil }; return t }
        for w in axWindows() where !ids.contains(windowIdOf(w)) { out.append(axString(axAttr(w, kAXTitleAttribute))) }
        return out.filter { $0.count >= 4 && $0 != own && $0 != running?.localizedName }
    }
}
var kept: Kept? = nil

/// The windows that belong, of all those on the screen; all of them while no window is chosen.
func keptOnly(_ all: [ScreenWindow]) -> [ScreenWindow] { guard let k = kept else { return all }; let ids = k.family(all); return all.filter { ids.contains($0.id) } }
/// The entries of the menu bar without those that lead out of the window.
func keptMenu(_ all: [MenuPlace], _ k: Kept) -> [MenuPlace] {
    let bars = all.filter { $0.bar }, others = k.others(); let own = bars.count > 1 ? bars[1].box : .zero
    return all.filter { m in
        let at = m.bar ? bars.firstIndex { CFEqual($0.el, m.el) } : nil
        return Kept.may(m.title, m.bar ? "" : axString(axAttr(m.el, kAXIdentifierAttribute)), bar: at, ownMenu: !m.bar && ownMenu.count == 1 && bars.count > 1 && CFEqual(ownMenu[0], bars[1].el) && abs(m.box.minX - own.minX) < 1, more: m.more, others: others)
    }
}
/// The windows that a tree is made of. No menu bar in it: its entries come by `menus`, sorted.
func keptRoots(_ roots: [AXUIElement], _ bar: AnyObject?, _ k: Kept) -> [AXUIElement] { roots.filter { el in !(bar.map { CFEqual($0, el) } ?? false) && k.has(el) } }
/// What lies at a point when another window of the same program is in the way: the way down through the window that belongs.
func keptAt(_ found: AXUIElement?, _ p: CGPoint, _ k: Kept) -> AXUIElement? {
    guard let w = windowAt(p) else { return nil }
    if let f = found, windowIdOf(f) == w.id || (k.has(f) && w.layer < 100) || (w.layer >= 100 && windowIdOf(f) == 0) { return f }
    let app = AXUIElementCreateApplication(w.pid); AXUIElementSetMessagingTimeout(app, 0.5)
    guard var at = ((axAttr(app, kAXWindowsAttribute) as? [AXUIElement]) ?? []).first(where: { windowIdOf($0) == w.id }) else { return nil }
    let from = Date()
    for _ in 0..<40 where -from.timeIntervalSinceNow < 0.4 {
        guard let next = ((axAttr(at, kAXChildrenAttribute) as? [AXUIElement]) ?? []).prefix(200).last(where: { readNode($0).frame?.contains(p) == true }) else { break }
        at = next
    }
    return at
}
@available(macOS 12.3, *)
func keptFilter(_ c: SCShareableContent, _ d: SCDisplay) -> SCContentFilter { let ids = Set(windowsNow().map { $0.id }); return SCContentFilter(display: d, including: c.windows.filter { ids.contains(Int($0.windowID)) }) }
/// A menu or a sheet that has just opened is to be in the next picture: the stream is told at once, and its next picture awaited.
func keptPicture() {
    guard kept != nil, watchStream != nil, Set(windowsNow().map { $0.id }) != coveredBy else { return }
    watch.lock.lock(); let was = watch.frames; watch.lock.unlock(); recover()
    for _ in 0..<25 { watch.lock.lock(); let now = watch.frames; watch.lock.unlock(); if now > was { break }; sleepMs(10) }
}

// MARK: - The one door of the requests

let KEPT_CMDS: Set<String> = ["click", "drag", "down", "up", "move", "scroll", "type", "paste", "key", "ax_tree", "ax_node", "hit", "menus", "caret", "list_at", "activate", "front", "person", "activity", "ping", "trusted", "hush", "browser", "keymap",
                              "watch_start", "watch_stop", "watch_status", "diary", "patch", "ocr", "ocr_load", "frame", "shapes", "past", "moment", "react_start", "react_status", "react_stop", "spots_set", "spots_clear", "spots_hold", "spots_status"]
let KEPT_LOOKS: Set<String> = ["diary", "patch", "ocr", "frame", "shapes", "moment", "watch_status"], KEPT_IDLE: Set<String> = ["ping", "trusted", "watch_stop", "activity", "ocr_load", "react_status", "react_stop", "spots_status", "spots_clear", "spots_hold", "keymap"]

/// Every request comes through here. Without a chosen window, and none before, nothing happens but the call of `handle`.
func ruled(_ req: [String: Any]) throws -> [String: Any] {
    switch text(req["cmd"]) {
    case "windows": return try windowList(req)
    case "screens": return ["ok": true, "screens": screensNow()]
    case "to_screen": return try toScreen(req)
    default: break
    }
    guard let only = req["onlyWindow"] as? [String: Any] else {
        if kept != nil, text(req["cmd"]) == "ping" { return try handle(req) }
        if kept != nil { _ = watchStop(); snapshots = [:]; snapshotOrder = []; ownMenu = []; kept = nil }
        return try handle(req)
    }
    let id = Int(num(only["id"])), pid = pid_t(num(only["pid"])), began = num(only["began"]), cmd = text(req["cmd"])
    if kept == nil || kept!.first != id || kept!.pid != pid || kept!.began != began {
        _ = watchStop(); snapshots = [:]; snapshotOrder = []; ownMenu = []
        kept = Kept(id: id, pid: pid, began: began, title: text(only["title"]))
    }
    let k = kept!; k.lost = ""
    if cmd == "kept_state" || cmd == "kept_show" {
        if cmd == "kept_show" { _ = k.show() }
        let s = k.state(); return ["ok": true, "state": s, "title": s == "gone" ? "" : k.name(), "window": k.id, "app": appInfo(k.running)]
    }
    guard KEPT_CMDS.contains(cmd) else { throw bad("only_window", "only the chosen window may be used") }
    var r = req
    if !KEPT_IDLE.contains(cmd) {
        let s = k.state(); if s != "there" { throw bad(s == "gone" ? "window_gone" : "window_hidden", s == "gone" ? "the chosen window is closed" : "the chosen window is not on the screen right now") }
        // A pointer of its own, always: the other way presses whatever lies in front.
        r["beside"] = NSNumber(value: k.pid); if beside, ownApp != k.pid { ownApp = k.pid }
        r["app"] = cmd == "front" ? nil : String(k.pid); r["pid"] = cmd == "hit" || cmd == "list_at" || cmd == "react_start" ? NSNumber(value: k.pid) : nil
    }
    let here = CGPoint(x: num(req["x"]).rounded(), y: num(req["y"]).rounded())
    switch cmd {
    case "hush": return ["ok": true, "silent": false]
    case "browser": return ["ok": true, "name": ""]
    case "person": let f = realFront(); return ["ok": true, "front": f?.processIdentifier == k.pid ? appInfo(f) : [:] as [String: Any]]
    case "hit": if windowAt(here) == nil { return ["ok": true, "hit": false, "app": appInfo(k.running), "pid": Int(k.pid)] }
    case "type", "key": try k.takeKeys()
    case "drag":
        let raw = windowsNow(all: true)
        if (req["only"] as? Bool) != true, !k.open(here, raw) || !k.open(CGPoint(x: num(req["x2"]).rounded(), y: num(req["y2"]).rounded()), raw) { k.raise(); sleepMs(60) }
        if (req["only"] as? Bool) != true, k.safe(here) == nil { throw bad("covered", "other windows lie over all of the chosen one, so nothing can be dragged in it now") }
    case "click": // the bar is that of the program only while the person has it in front; its entries are chosen without the mouse either way
        if here.y < 38, windowAt(here) == nil { r["menu"] = true }
    default: break
    }
    if KEPT_LOOKS.contains(cmd) { keptPicture() }
    var out = try handle(r)
    if !k.lost.isEmpty, HANDS.contains(cmd) || cmd == "up" || cmd == "move" { throw bad("only_window", k.lost) }
    if let f = out["front"] as? [String: Any], Int(num(f["pid"])) != Int(k.pid) { out["front"] = appInfo(k.running) }
    if let f = out["app"] as? [String: Any], Int(num(f["pid"])) != Int(k.pid), !Belonging.isService(text(f["bundleId"])) { out["app"] = appInfo(k.running) }
    return out
}

// MARK: - The windows to choose from

/// The ordinary windows on the screen, the front one first: number, program, name, when the program began. `hide`: programs that are not told. `is`: whether this one, chosen before, is there, hidden or gone.
func windowList(_ req: [String: Any]) throws -> [String: Any] {
    let hide = ((req["hide"] as? [String]) ?? []).map { $0.lowercased() }.filter { !$0.isEmpty }, not = Set(((req["not"] as? [Any]) ?? []).map { pid_t(num($0)) } + [mother, getpid()])
    let raw = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []; turnRunLoop()
    var out: [[String: Any]] = [], names: [pid_t: [Int: (String, Bool)]] = [:]
    for w in raw {
        guard let id = w[kCGWindowNumber as String] as? Int, let p = w[kCGWindowOwnerPID as String] as? Int, (w[kCGWindowLayer as String] as? Int) == 0, ((w[kCGWindowAlpha as String] as? Double) ?? 1) > 0.02, let b = w[kCGWindowBounds as String], let box = CGRect(dictionaryRepresentation: b as! CFDictionary), box.width >= 100, box.height >= 60 else { continue }
        let pid = pid_t(p); guard !not.contains(pid), let ra = NSRunningApplication(processIdentifier: pid), ra.activationPolicy == .regular else { continue }
        let bundle = ra.bundleIdentifier ?? ""; if Veil.belongs(bundle, hide) || (!text(req["host"]).isEmpty && bundle == text(req["host"])) { continue }
        if names[pid] == nil {
            let el = AXUIElementCreateApplication(pid); AXUIElementSetMessagingTimeout(el, 0.4); var all: [Int: (String, Bool)] = [:]
            for x in (axAttr(el, kAXWindowsAttribute) as? [AXUIElement]) ?? [] { all[windowIdOf(x)] = (axString(axAttr(x, kAXTitleAttribute)), axString(axAttr(x, kAXSubroleAttribute)) == "AXStandardWindow") }
            names[pid] = all
        }
        // Only what the program itself calls a window of its own; a program that says nothing about its windows is believed.
        let known = names[pid]!; if !known.isEmpty, known[id]?.1 != true { continue }
        let title = known[id]?.0 ?? (w[kCGWindowName as String] as? String) ?? ""
        out.append(["id": id, "pid": p, "began": beganAt(pid), "app": ra.localizedName ?? "", "bundle": bundle, "title": String(title.prefix(200)), "x": Int(box.minX), "y": Int(box.minY), "w": Int(box.width), "h": Int(box.height)])
    }
    var res: [String: Any] = ["ok": true, "windows": out]
    if let w = req["is"] as? [String: Any] { res["is"] = Kept(id: Int(num(w["id"])), pid: pid_t(num(w["pid"])), began: num(w["began"]), title: text(w["title"])).state() }
    return res
}

// MARK: - Which screen

struct Display { let key: String; let box: CGRect; let main: Bool }
func keyOf(_ d: CGDirectDisplayID) -> String { CGDisplayCreateUUIDFromDisplayID(d).map { (CFUUIDCreateString(nil, $0.takeRetainedValue()) as String?) ?? "" } ?? "" }
func displaysNow() -> [(id: CGDirectDisplayID, at: Display)] {
    var ids = [CGDirectDisplayID](repeating: 0, count: 16), n: UInt32 = 0
    guard CGGetActiveDisplayList(16, &ids, &n) == .success else { return [] }
    return ids.prefix(Int(n)).map { ($0, Display(key: keyOf($0), box: CGDisplayBounds($0), main: $0 == CGMainDisplayID())) }
}
/// The place of the display with this key among those that are there; nil: not chosen, or not there any more.
func chosenDisplay(_ all: [Display], _ key: String) -> Int? { key.isEmpty ? nil : all.firstIndex { $0.key == key } }
func screensNow() -> [[String: Any]] {
    turnRunLoop(); let names = NSScreen.screens
    return displaysNow().map { d in
        let s = names.first { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == d.id }, wide = CGDisplayCopyDisplayMode(d.id).map { Double($0.pixelWidth) } ?? Double(d.at.box.width)
        return ["key": d.at.key, "name": s?.localizedName ?? "", "main": d.at.main, "x": Double(d.at.box.minX), "y": Double(d.at.box.minY), "w": Double(d.at.box.width), "h": Double(d.at.box.height), "scale": wide / Swift.max(1, Double(d.at.box.width))]
    }
}
/// The part of a display that a stream shows, counted from the display's own corner, and where that part begins among all displays.
func cropOn(_ d: CGRect, _ crop: CGRect?) -> (cut: CGRect, at: CGPoint) {
    guard let c = crop, c.width >= 40, c.height >= 40 else { return (CGRect(origin: .zero, size: d.size), d.origin) }
    let x = Swift.max(0, Swift.min(d.width - 40, c.minX - d.minX)), y = Swift.max(0, Swift.min(d.height - 40, c.minY - d.minY))
    return (CGRect(x: x, y: y, width: Swift.min(d.width - x, c.width), height: Swift.min(d.height - y, c.height)), CGPoint(x: d.minX + x, y: d.minY + y))
}
@available(macOS 12.3, *)
func askedDisplay(_ c: SCShareableContent, _ req: [String: Any]) -> SCDisplay? {
    if let k = kept, let w = windowsNow(all: true).first(where: { $0.id == k.id }) { let p = CGPoint(x: w.box.midX, y: w.box.midY); return c.displays.first { $0.frame.contains(p) } ?? c.displays.first { $0.frame.intersects(w.box) } }
    let all = displaysNow(); guard let i = chosenDisplay(all.map { $0.at }, text(req["display"])) else { return nil }
    return c.displays.first { $0.displayID == all[i].id }
}
/// Brings the front window of a program to a display: as large as it is, or as large as fits there. Says where it is then.
func toScreen(_ req: [String: Any]) throws -> [String: Any] {
    try requireTrust(); let all = displaysNow().map { $0.at }
    guard let i = chosenDisplay(all, text(req["display"])) else { throw bad("no_display", "that screen is not there any more") }
    let ra = try targetApp(req), el = AXUIElementCreateApplication(ra.processIdentifier); AXUIElementSetMessagingTimeout(el, 1)
    let w = axAttr(el, kAXFocusedWindowAttribute) ?? ((axAttr(el, kAXWindowsAttribute) as? [AXUIElement])?.first as AnyObject?)
    guard let v = w, CFGetTypeID(v) == AXUIElementGetTypeID() else { return ["ok": true, "moved": false, "there": false] }
    let win = v as! AXUIElement, to = all[i].box; guard let was = readNode(win).frame else { return ["ok": true, "moved": false, "there": false] }
    if to.contains(CGPoint(x: was.midX, y: was.midY)) { return ["ok": true, "moved": false, "there": true] }
    let top = all[i].main ? 30.0 : 26.0; var size = CGSize(width: Swift.min(was.width, to.width - 20), height: Swift.min(was.height, to.height - top - 10)), at = CGPoint(x: (to.midX - size.width / 2).rounded(), y: Swift.max(to.minY + top, (to.midY - size.height / 2).rounded()))
    if size != was.size, let s = AXValueCreate(.cgSize, &size) { AXUIElementSetAttributeValue(win, kAXSizeAttribute as CFString, s) }
    if let p = AXValueCreate(.cgPoint, &at) { AXUIElementSetAttributeValue(win, kAXPositionAttribute as CFString, p) }
    for _ in 0..<20 { if let f = readNode(win).frame, to.contains(CGPoint(x: f.midX, y: f.midY)) { return ["ok": true, "moved": true, "there": true] }; sleepMs(25) }
    return ["ok": true, "moved": false, "there": false]
}

// MARK: - Made-up windows for the tests

func playOneWindow(_ q: [String: Any], _ box: ([String: Any]) -> CGRect) -> [String: Any] {
    var res: [String: Any] = ["ok": true]
    switch text(q["play"]) {
    case "kept":
        let all = ((q["list"] as? [[String: Any]]) ?? []).map { d in WindowFact(id: Int(num(d["id"])), pid: pid_t(num(d["pid"])), layer: Int(num(d["layer"])), box: box(d), parent: Int(num(d["parent"])), kind: text(d["kind"]), modal: d["modal"] as? Bool ?? false, main: d["main"] as? Bool ?? false, first: d["first"] as? Bool ?? false, service: d["service"] as? Bool ?? false, helper: d["helper"] as? Bool ?? false) }
        res["is"] = Belonging.of(Set(((q["chosen"] as? [Any]) ?? []).map { Int(num($0)) }), pid_t(num(q["pid"])), all).sorted()
    case "keep": let k = Kept(id: Int(num(q["chosen"])), pid: pid_t(num(q["pid"])), began: 0); k.made = Set(((q["ids"] as? [Any]) ?? []).map { Int(num($0)) }); k.madeFocus = k.id; kept = k
    case "at": res["win"] = windowAt(point(q))?.id ?? 0
    case "safe": if let p = kept?.safe(point(q)) { res["x"] = Double(p.x); res["y"] = Double(p.y) }
    case "keyto": kept?.madeFocus = Int(num(q["focus"])); let to = pid_t(num(q["to"])); targetPid = to > 0 ? to : nil; if let e = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true) { postEvent(e) }
    case "there":
        let looks = ((q["looks"] as? [[String: Any]]) ?? []).map { d -> Look in let y = { (k: String) in d[k] as? Bool ?? false }; return Look(ended: y("ended"), seen: y("seen"), known: y("known"), answers: y("answers"), listed: y("listed"), away: y("away"), elsewhere: y("elsewhere")) }
        var n = 0; res["is"] = Look.settled(wait: {}) { n += 1; return looks[Swift.min(n, looks.count) - 1] }; res["looks"] = n
    case "entry": res["may"] = Kept.may(text(q["title"]), text(q["ident"]), bar: (q["bar"] as? NSNumber)?.intValue, ownMenu: q["ownMenu"] as? Bool ?? false, more: q["more"] as? Bool ?? false, others: (q["others"] as? [String]) ?? [])
    case "display": let all = ((q["all"] as? [[String: Any]]) ?? []).map { Display(key: text($0["key"]), box: box($0), main: $0["main"] as? Bool ?? false) }; res["is"] = chosenDisplay(all, text(q["key"])).map { all[$0].key } ?? ""
    case "crop": let c = cropOn(box((q["display"] as? [String: Any]) ?? [:]), (q["crop"] as? [String: Any]).map(box)); res = ["ok": true, "x": Double(c.cut.minX), "y": Double(c.cut.minY), "w": Double(c.cut.width), "h": Double(c.cut.height), "ox": Double(c.at.x), "oy": Double(c.at.y)]
    default: break
    }
    return res
}
