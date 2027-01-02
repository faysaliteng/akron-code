import XCTest

// The real iPhone app in the simulator, tapped as a person would: the first start with a no and with a yes to everything, the
// demo, pairing with the one-time link of a stand-in computer on this Mac (mobile/e2e/standin.cjs), an order, an answer that
// grows, a question, Stop, a lost line, the app in the background, the menu, and forgetting the computer. Every step leaves a
// picture. .github/workflows/mobile.yml runs it.
final class Walk: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "dev.akroncode.remote")
    let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    var page: XCUIElement { app.webViews.firstMatch }
    var count = 0
    var faults: [String] = []

    override func setUp() { continueAfterFailure = true }
    override func tearDown() { print("WALK \(faults.isEmpty ? "ok" : "FAILED: " + faults.joined(separator: " | "))") }

    // MARK: small helpers

    func shot(_ name: String) {
        count += 1
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = String(format: "%@-%02d-%@", self.name.contains("No") ? "no" : self.name.contains("Pad") ? "ipad" : "yes", count, name)
        a.lifetime = .keepAlways
        add(a)
    }

    func step(_ name: String, _ run: () -> String?) {
        let t = Date()
        let why = run()
        shot(name.lowercased().replacingOccurrences(of: " ", with: "-"))
        print("WALK \(why == nil ? "ok  " : "FAIL") \(name) (\(Int(Date().timeIntervalSince(t) * 1000)) ms)\(why.map { ": " + $0 } ?? "")")
        if let why { faults.append(name); XCTFail("\(name): \(why)") }
    }

    func ask(_ path: String) -> String {
        guard let base = ProcessInfo.processInfo.environment["ASK"], let url = URL(string: base + path) else { return "no address" }
        var out = ""
        let done = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: url) { d, _, e in out = d.flatMap { String(data: $0, encoding: .utf8) } ?? "\(String(describing: e))"; done.signal() }.resume()
        _ = done.wait(timeout: .now() + 20)
        return out
    }

    func until(_ seconds: TimeInterval, _ ready: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { if ready() { return true }; usleep(250_000) }
        return ready()
    }

    func text(_ part: String) -> XCUIElement { page.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", part)).firstMatch } // also the words on a button
    func sees(_ part: String, _ seconds: TimeInterval = 20) -> Bool { text(part).waitForExistence(timeout: seconds) }
    func all() -> String { page.staticTexts.allElementsBoundByIndex.map { $0.label }.joined(separator: " ") }

    func button(_ name: String) -> XCUIElement { page.buttons.matching(NSPredicate(format: "label BEGINSWITH[c] %@", name)).firstMatch }

    func tap(_ name: String, _ seconds: TimeInterval = 20) -> Bool {
        let b = button(name)
        guard b.waitForExistence(timeout: seconds) else { return false }
        b.tap()
        return true
    }

    func type(_ field: XCUIElement, _ words: String) -> Bool {
        guard field.waitForExistence(timeout: 20) else { return false }
        field.tap()
        usleep(900_000)
        if app.buttons["Continue"].exists { app.buttons["Continue"].tap(); usleep(600_000) } // the keyboard's own hint at its first use covers the keys
        field.typeText(words)
        return true
    }

    var message: XCUIElement { page.textViews["Message"].firstMatch }

    /// Answers the phone's own questions until `done`; returns what was asked.
    func answer(_ yes: Bool, _ done: () -> Bool) -> [String] {
        var asked: [String] = []
        let end = Date().addingTimeInterval(150)
        while Date() < end && !done() {
            let a = board.alerts.firstMatch
            if a.exists {
                asked.append(a.label)
                shot("question-\(asked.count)")
                let names = yes ? ["Allow", "OK", "Allow While Using App"] : ["Don’t Allow", "Don't Allow"]
                if let b = names.map({ a.buttons[$0] }).first(where: { $0.exists }) { b.tap() } else { a.buttons.element(boundBy: yes ? a.buttons.count - 1 : 0).tap() }
                usleep(900_000)
            } else if !yes, board.buttons["Cancel"].exists {
                asked.append("Face ID or passcode: cancelled")
                board.buttons["Cancel"].tap()
            }
            usleep(400_000)
        }
        return asked
    }

    func open(fresh: Bool = false) { app.launch(); _ = page.waitForExistence(timeout: 60) }

    // MARK: the walks

    /// A no to everything: the app says what to use instead, and opens.
    func testNo() {
        open()
        step("first start") { self.sees("Before you start", 60) && self.page.buttons["Continue"].exists ? nil : "no page: \(self.all())" }
        step("a no to everything") {
            guard self.tap("Continue") else { return "no Continue" }
            let asked = self.answer(false) { self.page.buttons["Open the app"].exists || self.sees("Connect to your computer", 0.2) }
            print("WALK      asked: \(asked)")
            return self.sees("Paste the one-time link instead") ? nil : "it does not say what to use instead: \(self.all())"
        }
        step("the app opens all the same") { self.tap("Open the app") && self.sees("Connect to your computer") ? nil : self.all() }
    }

    /// An iPad: the first start and the demo.
    func testPad() {
        open()
        step("first start") { self.sees("Before you start", 60) ? nil : self.all() }
        step("a yes to everything in one go") {
            guard self.tap("Continue") else { return "no Continue" }
            let asked = self.answer(true) { self.sees("Connect to your computer", 0.2) || self.page.buttons["Open the app"].exists }
            print("WALK      asked: \(asked)")
            _ = self.tap("Open the app", 1)
            return self.sees("Connect to your computer") ? nil : self.all()
        }
        step("demo chats") { self.tap("Try the demo") && self.sees("Plan the vegetable garden") ? nil : self.all() }
        step("demo chat") { self.tap("Plan the vegetable garden") && self.sees("Tomatoes") ? nil : self.all() }
        step("demo question") { self.type(self.message, "Count the pots") && self.tap("Send") && self.button("Allow").waitForExistence(timeout: 60) ? nil : self.all() }
    }

    func testYes() {
        open()
        step("first start") { self.sees("Before you start", 60) && self.sees("Camera") && self.sees("Microphone and speech") && self.sees("Notifications") ? nil : self.all() }
        step("a yes to everything in one go") {
            guard self.tap("Continue") else { return "no Continue" }
            let asked = self.answer(true) { self.sees("Connect to your computer", 0.2) || self.page.buttons["Open the app"].exists }
            print("WALK      asked: \(asked)")
            if self.page.buttons["Open the app"].exists { let t = self.all(); _ = self.tap("Open the app"); return "something was refused: \(t)" }
            return self.sees("Connect to your computer") ? nil : self.all()
        }

        step("demo chats") { self.tap("Try the demo") && self.sees("Plan the vegetable garden") && self.sees("Demo: no computer is connected") ? nil : self.all() }
        step("demo chat") { _ = self.tap("Plan the vegetable garden"); return self.sees("Tomatoes") ? nil : self.all() }
        step("demo question") {
            guard self.type(self.message, "Count the pots"), self.tap("Send") else { return "no message box" }
            return self.sees("This is the demo", 30) && self.button("Allow").waitForExistence(timeout: 40) ? nil : self.all()
        }
        step("demo answer after a yes") { self.tap("Allow") && self.sees("You allowed it", 30) ? nil : self.all() }
        step("the demo is left") { self.tap("Leave the demo") && self.sees("Connect to your computer", 40) && !self.text("Demo: no computer").exists ? nil : self.all() }

        var paired = false
        step("a text that is no code is refused") { self.type(self.page.textFields.firstMatch, "hello there") && self.tap("Connect") && self.sees("not an Akron pairing link") ? nil : self.all() }
        step("typing does not zoom the page") { let b = self.button("Connect").frame; return b.maxX <= self.app.frame.maxX + 1 ? nil : "Connect ends at \(b.maxX) of \(self.app.frame.maxX)" }
        step("paired with a one-time link") {
            let link = self.ask("/invite")
            guard link.contains("#i=") else { return "no link" }
            self.app.terminate(); self.open() // an empty box
            guard self.type(self.page.textFields.firstMatch, link), self.tap("Connect"), self.sees("Connected to", 30) else { return self.all() }
            paired = true
            return nil
        }
        guard paired else { return } // without a computer every step below would only wait
        step("the chats of the computer") { self.sees("Water the garden") ? nil : self.all() }
        step("an old chat with a table") { _ = self.tap("Water the garden"); return self.sees("Litres") ? nil : self.all() }
        step("asked once before the first message") {
            guard self.type(self.message, "And tomatoes?"), self.tap("Send") else { return "no message box" }
            guard self.sees("Allow and send", 1) || self.page.buttons["Allow and send"].waitForExistence(timeout: 15) else { return "no question: \(self.all())" }
            return nil
        }
        step("the answer comes") { self.tap("Allow and send") && self.sees("six hours of sun", 40) ? nil : self.all() }
        step("a question: no") { self.type(self.message, "Run it") && self.tap("Send") && self.tap("Deny", 30) && self.sees("did not run", 20) && self.ask("/ran") == "0" ? nil : self.all() }
        step("a question: yes") { _ = self.until(20) { !self.page.buttons["Stop"].exists }; return self.type(self.message, "Run it again") && self.tap("Send") && self.tap("Allow", 30) && self.sees("The command ran", 20) && self.ask("/ran") == "1" ? nil : self.all() }
        step("stop") { _ = self.until(20) { !self.page.buttons["Stop"].exists }; return self.type(self.message, "Say it slow") && self.tap("Send") && self.button("Stop").waitForExistence(timeout: 30) && sleep(5) == 0 && self.tap("Stop") && self.sees("stopped by you", 20) ? nil : self.all() }
        step("the line is gone") { _ = self.ask("/shut"); return self.until(20) { !self.text("Connected to").exists } ? nil : self.all() }
        step("the line is back") { _ = self.ask("/open"); return self.sees("Connected to", 60) && self.ask("/count") == "1" ? nil : self.all() }
        step("in the background and back") {
            XCUIDevice.shared.press(.home)
            sleep(2); _ = self.ask("/drop"); sleep(8)
            self.app.activate()
            return self.sees("Connected to", 60) ? nil : self.all() // the simulator can be slow here; computer.txt says who was there when
        }
        step("the microphone") {
            let mic = self.page.descendants(matching: .any)["Speak instead of typing"].firstMatch // a button that stays pressed is a switch here
            guard mic.waitForExistence(timeout: 10) else { return self.page.buttons["Send"].exists ? nil : "neither a microphone nor Send" }
            mic.tap()
            sleep(2); self.shot("listening")
            return self.until(30) { mic.exists } && self.type(self.message, "typed") ? nil : self.all()
        }
        step("with the keyboard open the chat's name, Back and the menu stay in sight") {
            guard self.app.keyboards.firstMatch.exists else { return "no keyboard" }
            sleep(1); let keys = self.app.keyboards.firstMatch.frame.minY; let menu = self.button("Menu").frame; let box = self.message.frame
            return menu.minY > 30 && self.button("Menu").isHittable && box.maxY <= keys + 2 && keys - box.maxY < 140 ? nil : "menu \(menu), box \(box), keyboard from \(keys)"
        }
        step("permissions and app lock") { self.tap("Menu") && self.tap("Permissions and app lock") && self.sees("App lock") && self.page.switches.firstMatch.exists ? nil : self.all() }
        step("privacy and support") { self.tap("Done") && self.tap("Menu") && self.tap("Privacy and support") && self.sees("Privacy policy") ? nil : self.all() }
        step("the report form opens; nothing is sent from here") { self.tap("Report a harmful answer") && self.sees("Send report") && { self.shot("report-form"); return true }() ? nil : self.all() }
        step("the box of the report stays in sight above the keyboard") {
            let box = self.page.textViews["Your report"].firstMatch
            guard self.type(box, "typed"), self.app.keyboards.firstMatch.exists else { return self.all() }
            sleep(1); self.shot("report-typing"); let keys = self.app.keyboards.firstMatch.frame.minY; let f = box.frame
            return f.minY > 30 && f.maxY <= keys + 2 && self.tap("Close") ? nil : "box \(f), keyboard from \(keys)"
        }
        step("closed and opened again") { self.app.terminate(); self.open(); return self.sees("Connected to", 60) ? nil : self.all() }
        step("the computer saw sealed messages only") { let s = self.ask("/sealed"); return s.hasPrefix("sealed") ? nil : s }
        step("forget the computer") { self.tap("Menu") && self.tap("Forget this computer") && self.tap("Tap again") && self.sees("Connect to your computer", 40) && self.until(10) { self.ask("/count") == "0" } ? nil : self.all() }
    }
}
