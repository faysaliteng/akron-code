// A window of our own for test/typing-live.js: a page for text, a field, a password, six boxes for a code and a page of the web. It says what stands in them, and in the moment
// a certain number of letters has arrived it does what happens to people in the middle of typing: a question comes up, another window opens, another program comes to the front.
//   {"do":"page|field|secret|boxes|web"}  empties everything and puts the keyboard there      {"do":"read"}      {"do":"at","n":40,"what":"sheet|alert|window|web|front|stop"}
import AppKit
import WebKit

func say(_ o: [String: Any]) { FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: o) + Data("\n".utf8)) }
final class Desk: NSObject, NSApplicationDelegate, NSTextViewDelegate, NSTextFieldDelegate, WKScriptMessageHandler {
    let name = CommandLine.arguments.dropFirst().first ?? "SwoopDive typing test"
    var win: NSWindow!, page: NSTextView!, field: NSTextField!, secret: NSSecureTextField!, boxes: [NSTextField] = [], web: WKWebView!, other: NSTextField!, extra: [NSWindow] = [], sheet: NSWindow?
    var at = Int.max, had = 0, what = "", began = Date(), last = Date()
    func applicationDidFinishLaunching(_ n: Notification) {
        win = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 640, height: 640), styleMask: [.titled, .closable], backing: .buffered, defer: false); win.title = name; win.isReleasedWhenClosed = false; win.center()
        let v = win.contentView!; let scroll = NSScrollView(frame: NSRect(x: 20, y: 360, width: 600, height: 260)); page = NSTextView(frame: scroll.bounds); page.isRichText = false; page.delegate = self; page.isAutomaticSpellingCorrectionEnabled = false; page.isAutomaticQuoteSubstitutionEnabled = false; page.isAutomaticDashSubstitutionEnabled = false; page.isAutomaticTextReplacementEnabled = false
        scroll.documentView = page; scroll.hasVerticalScroller = true; v.addSubview(scroll)
        field = NSTextField(frame: NSRect(x: 20, y: 320, width: 280, height: 24)); secret = NSSecureTextField(frame: NSRect(x: 320, y: 320, width: 300, height: 24)); for f in [field!, secret!] { f.delegate = self; v.addSubview(f) }
        for i in 0..<6 { let b = NSTextField(frame: NSRect(x: 20 + i * 40, y: 280, width: 32, height: 24)); b.delegate = self; b.tag = i + 1; boxes.append(b); v.addSubview(b) }
        let c = WKWebViewConfiguration(); c.userContentController.add(self, name: "said"); web = WKWebView(frame: NSRect(x: 20, y: 20, width: 600, height: 240), configuration: c); v.addSubview(web)
        web.loadHTMLString("""
        <!doctype html><title>Page</title><textarea id=t rows=5 cols=60 autocomplete=off spellcheck=false></textarea><div id=q hidden style="position:fixed;inset:40px;background:#fff;border:2px solid">Our news?<input id=m><button id=b>Yes</button></div>
        <script>let at=1e9;const g=i=>document.getElementById(i);const tell=()=>webkit.messageHandlers.said.postMessage({t:g('t').value,m:g('m').value});g('t').oninput=()=>{if(g('t').value.length>=at){at=1e9;g('q').hidden=false;g('m').focus()}tell()};g('m').oninput=tell;
        const fresh=n=>{at=n;g('t').value='';g('m').value='';g('q').hidden=true;g('t').focus();tell()}</script>
        """, baseURL: nil)
        win.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true); say(["ready": Int(getpid()), "window": win.windowNumber])
    }
    var said: [String: String] = [:]
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) { said = (m.body as? [String: String]) ?? [:]; came((said["t"] ?? "").count) }
    func textDidChange(_ n: Notification) { came(page.string.count) }
    func controlTextDidChange(_ n: Notification) {
        guard let f = n.object as? NSTextField, f !== other else { last = Date(); return }
        if f.tag > 0 { if f.tag < 6, !f.stringValue.isEmpty { win.makeFirstResponder(boxes[f.tag]) }; came(boxes.map { $0.stringValue.count }.reduce(0, +)) } else { came(f.stringValue.count) }
    }
    func came(_ n: Int) { last = Date(); if had == 0 { began = last }; had = n; if n >= at { at = .max; happen() } }
    func happen() {
        if what == "stop" { say(["now": "stop"]); return }; if what == "front" { say(["now": "front"]); return }
        let w = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 320, height: 90), styleMask: [.titled, .closable], backing: .buffered, defer: false); w.isReleasedWhenClosed = false; w.title = "Just opened"
        other = NSTextField(frame: NSRect(x: 20, y: 30, width: 280, height: 24)); other.delegate = self; w.contentView!.addSubview(other)
        if what == "sheet" { sheet = w; win.beginSheet(w); w.makeFirstResponder(other) } else { extra.append(w); w.center(); w.makeKeyAndOrderFront(nil); w.makeFirstResponder(other) }; say(["now": what])
    }
    func order(_ o: [String: Any]) {
        switch o["do"] as? String ?? "" {
        case "page", "field", "secret", "boxes", "web":
            if let s = sheet { win.endSheet(s); s.orderOut(nil); sheet = nil }; for w in extra { w.close() }; extra = []; at = .max; had = 0; page.string = ""; field.stringValue = ""; secret.stringValue = ""; boxes.forEach { $0.stringValue = "" }; other = nil; said = [:]
            win.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true); let k = o["do"] as! String; win.makeFirstResponder(k == "page" ? page : k == "field" ? field : k == "secret" ? secret : k == "boxes" ? boxes[0] : web)
            if k == "web" { web.evaluateJavaScript("fresh(\(o["n"] as? Int ?? 1_000_000_000))") { _, _ in say(["ok": true]) } } else { say(["ok": true, "front": NSApp.isActive]) }
        case "at": at = o["n"] as? Int ?? .max; what = o["what"] as? String ?? ""; say(["ok": true])
        case "shut": if let s = sheet { win.endSheet(s); s.orderOut(nil); sheet = nil }; for w in extra { w.close() }; extra = []; win.makeKey(); say(["ok": true])
        case "come": NSApp.activate(ignoringOtherApps: true); win.makeKeyAndOrderFront(nil); win.makeFirstResponder(page); say(["ok": true])
        case "read": say(["page": page.string, "field": field.stringValue, "secret": secret.stringValue, "boxes": boxes.map { $0.stringValue }.joined(), "web": said["t"] ?? "", "asked": said["m"] ?? "", "other": other?.stringValue ?? "", "ms": last.timeIntervalSince(began) * 1000, "front": NSApp.isActive])
        default: say(["ok": false])
        }
    }
}
let desk = Desk(), app = NSApplication.shared; app.setActivationPolicy(.regular); app.delegate = desk
DispatchQueue.global().async { while let l = readLine() { if let o = (try? JSONSerialization.jsonObject(with: Data(l.utf8))) as? [String: Any] { DispatchQueue.main.async { desk.order(o) } } }; exit(0) }
app.run()
