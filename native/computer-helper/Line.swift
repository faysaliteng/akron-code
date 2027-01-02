// The way of SwoopDive's own voice into a call: the command `line`.
//
// Programs that make calls take out of their microphone whatever any program of the Mac plays, through whichever loudspeaker. So the voice is not played: it is handed
// over as data to "SwoopDive Voice" (native/voice-mac), a microphone made of software, and that is the microphone of the Mac while the call goes on.
//
// line { do: "state", pid }: { there, on, mic, uses } – whether that microphone is installed, which one the Mac uses, and which ones the program with this pid has open
// line { do: "mics" }: the names of all microphones that hear; nothing is opened
// line { do: "open" }: from now on it is the microphone of the Mac; the one before is remembered. line { do: "say", pcm, rate }: 16-bit samples, one channel, base64
// line { do: "hush" }: silence at once. line { do: "close" }: the microphone from before is there again.
// The microphone of a phone is never taken: when the one from before is gone, it is the Mac's own or another one that is plugged in.
import AppKit
import CoreAudio
import Foundation

let VOICE_UID = "com.swoopdive.voice.device"

final class Line {
    static let one = Line()
    private let lock = NSRecursiveLock(), queue = DispatchQueue(label: "swoopdive.line")
    private var on = false, listens = false; private let rate = 48000.0, SAY: AudioObjectPropertySelector = 0x7377_7379 /* 'swsy' */, KIND: AudioObjectPropertySelector = 0x7377_6B64 // 'swkd'
    private let kept = UserDefaults(suiteName: "com.swoopdive.voice")

    private func address(_ s: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress { AudioObjectPropertyAddress(mSelector: s, mScope: scope, mElement: 0) }
    private func number(_ o: AudioObjectID, _ s: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> UInt32? { var a = address(s, scope), v: UInt32 = 0, n: UInt32 = 4; return AudioObjectGetPropertyData(o, &a, 0, nil, &n, &v) == 0 ? v : nil }
    private func text(_ o: AudioObjectID, _ s: AudioObjectPropertySelector) -> String { var a = address(s), v: Unmanaged<CFString>?, n = UInt32(MemoryLayout<CFString?>.size); return AudioObjectGetPropertyData(o, &a, 0, nil, &n, &v) == 0 ? (v?.takeRetainedValue() as String? ?? "") : "" }
    private func list(_ o: AudioObjectID, _ s: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> [AudioObjectID] {
        var a = address(s, scope), n: UInt32 = 0; guard AudioObjectGetPropertyDataSize(o, &a, 0, nil, &n) == 0, n >= 4 else { return [] }
        var l = [AudioObjectID](repeating: 0, count: Int(n) / 4); return AudioObjectGetPropertyData(o, &a, 0, nil, &n, &l) == 0 ? Array(l.prefix(Int(n) / 4)) : []
    }
    private let system = AudioObjectID(kAudioObjectSystemObject)
    private func devices() -> [AudioObjectID] { list(system, kAudioHardwarePropertyDevices) }
    private func uid(_ d: AudioObjectID) -> String { text(d, kAudioDevicePropertyDeviceUID) }
    private func name(_ d: AudioObjectID) -> String { text(d, kAudioObjectPropertyName) }
    private func hears(_ d: AudioObjectID) -> Bool { !list(d, kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput).isEmpty }
    /// 'ccwd' and 'ccwl': the camera and microphone of an iPhone, with a cable and without.
    private func phone(_ d: AudioObjectID) -> Bool { let t = number(d, kAudioDevicePropertyTransportType) ?? 0; return t == 0x6363_7764 || t == 0x6363_776C || name(d).lowercased().contains("iphone") || name(d).lowercased().contains("ipad") }
    private func voice() -> AudioObjectID? { devices().first { var a = address(SAY); return uid($0) == VOICE_UID && AudioObjectHasProperty($0, &a) } }
    /// Samples for the microphone, said after what is still to be said; none of them: silence at once.
    private func hand(_ d: AudioObjectID, _ x: [Float]) -> Bool { var a = address(SAY), v = x.withUnsafeBufferPointer { Data(buffer: $0) } as CFData; return withUnsafePointer(to: &v) { AudioObjectSetPropertyData(d, &a, 0, nil, UInt32(MemoryLayout<CFData>.size), $0) } == 0 }
    func kind(_ k: UInt32) -> Bool { guard let d = voice() else { return false }; var a = address(KIND), v = NSNumber(value: k) as CFNumber; return withUnsafePointer(to: &v) { AudioObjectSetPropertyData(d, &a, 0, nil, UInt32(MemoryLayout<CFNumber>.size), $0) } == 0 }
    /// What the microphone says of itself: that it is made of software, or, when the user has ticked that, that it is one with a USB plug, because some programs leave out the ones made of software. Programs read
    /// that when the list of devices changes, so a group of devices comes and goes for a moment.
    func dress(usb: Bool) { guard let d = voice() else { return }; let want: UInt32 = usb ? kAudioDeviceTransportTypeUSB : kAudioDeviceTransportTypeVirtual; guard number(d, kAudioDevicePropertyTransportType) != want, kind(want), let m = devices().first(where: { hears($0) && uid($0) != VOICE_UID && !phone($0) }) else { return }
        let g: [String: Any] = [kAudioAggregateDeviceNameKey: "SwoopDive", kAudioAggregateDeviceUIDKey: "com.swoopdive.voice.group.\(getpid())", kAudioAggregateDeviceIsPrivateKey: 0, kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: uid(m)]]]; var o: AudioObjectID = 0; if AudioHardwareCreateAggregateDevice(g as CFDictionary, &o) == 0 { sleepMs(400); AudioHardwareDestroyAggregateDevice(o); sleepMs(200) } }
    private func current() -> AudioObjectID { number(system, kAudioHardwarePropertyDefaultInputDevice) ?? 0 }
    @discardableResult private func take(_ d: AudioObjectID) -> Bool { var a = address(kAudioHardwarePropertyDefaultInputDevice), v = d; return AudioObjectSetPropertyData(system, &a, 0, nil, 4, &v) == 0 }
    /// The microphone from before, else the Mac's own, else any that is no phone and not ours.
    private func usual() -> AudioObjectID? {
        let all = devices().filter { hears($0) && uid($0) != VOICE_UID && !phone($0) && number($0, kAudioDevicePropertyDeviceCanBeDefaultDevice, kAudioObjectPropertyScopeInput) != 0 }; let was = kept?.string(forKey: "microphone") ?? ""
        return all.first { uid($0) == was } ?? all.first { number($0, kAudioDevicePropertyTransportType) == kAudioDeviceTransportTypeBuiltIn } ?? all.first
    }
    /// After a crash the voice may still be the microphone of the Mac: nobody would hear the user any more. Put right whenever the helper looks.
    func mend() { lock.lock(); defer { lock.unlock() }; if !on, uid(current()) == VOICE_UID, !held(), let u = usual() { take(u) } }
    /// Another helper has the call: its process, and when that began, stand in the settings. Then its microphone is left alone.
    private func held() -> Bool { kept?.synchronize(); let p = pid_t(kept?.integer(forKey: "holder") ?? 0); return p > 0 && p != getpid() && kill(p, 0) == 0 && abs(beganAt(p) - (kept?.double(forKey: "holderSince") ?? 0)) < 1 }
    private func holds(_ yes: Bool) { if yes { kept?.set(Int(getpid()), forKey: "holder"); kept?.set(beganAt(getpid()), forKey: "holderSince") } else if kept?.integer(forKey: "holder") == Int(getpid()) { kept?.removeObject(forKey: "holder") }; kept?.synchronize() }

    /// The microphones that the program with this pid has open at the moment; nil when the Mac does not tell (before 14.2).
    private func used(_ pid: pid_t) -> [String]? {
        var a = address(0x6964_3270 /* 'id2p' */), p = pid, o: AudioObjectID = 0, n: UInt32 = 4; guard AudioObjectGetPropertyData(system, &a, UInt32(MemoryLayout<pid_t>.size), &p, &n, &o) == 0 else { return nil }
        if o == 0 { return [] }; return list(o, 0x7064_7623 /* 'pdv#' */, kAudioObjectPropertyScopeInput).filter(hears).map(name)
    }
    /// The names of all that hear, for the list in the settings. Nothing is opened, and the one for calls is left out.
    func mics() -> [String: Any] { let c = current(); return ["ok": true, "mics": devices().filter { hears($0) && uid($0) != VOICE_UID && number($0, kAudioDevicePropertyIsHidden) != 1 }.map { ["id": uid($0), "name": name($0), "usual": $0 == c] as [String: Any] }] }
    func state(_ pid: pid_t) -> [String: Any] { mend(); var r: [String: Any] = ["ok": true, "there": voice() != nil, "old": voice() == nil && devices().contains { uid($0) == VOICE_UID }, "on": on, "mic": name(current())]; if pid > 0 { if let u = used(pid) { r["uses"] = u }; r["older"] = older(pid) }; return r }
    /// Started before the microphone was put on this Mac: such a program may not know it.
    private func older(_ pid: pid_t) -> Bool { var s = stat(); let at = beganAt(pid); return at > 0 && stat("/Library/Audio/Plug-Ins/HAL/SwoopDive Voice.driver", &s) == 0 && at < Double(s.st_ctimespec.tv_sec) }
    /// The programs named in the order that are too old for that and in no call are ended the polite way and started again, behind whatever is in front.
    func fresh(_ order: String) -> [String] {
        guard voice() != nil else { return [] }; let words = order.lowercased(); var done: [String] = []
        for a in NSWorkspace.shared.runningApplications where a.activationPolicy == .regular { let n = appName(a); guard n.count >= 3, let url = a.bundleURL, a.processIdentifier != getppid(), words.range(of: "(?<![\\p{L}\\p{N}])" + NSRegularExpression.escapedPattern(for: n.lowercased()) + "(?![\\p{L}\\p{N}])", options: .regularExpression) != nil, older(a.processIdentifier), used(a.processIdentifier)?.isEmpty ?? true else { continue }
            let pid = a.processIdentifier; guard a.terminate() else { continue }; var t = 0.0; while kill(pid, 0) == 0, t < 40000 { sleepMs(50); t += 50 }; guard kill(pid, 0) != 0 else { continue } // it asks something first: left alone
            let c = NSWorkspace.OpenConfiguration(); c.activates = false; let sem = DispatchSemaphore(value: 0); NSWorkspace.shared.openApplication(at: url, configuration: c) { _, _ in sem.signal() }; _ = sem.wait(timeout: .now() + 10); done.append(n) }
        return done
    }

    /// The sound system of the Mac may have been started anew, or another microphone has been chosen meanwhile.
    private func ready() throws -> AudioObjectID { guard let d = voice() else { throw bad("line", "SwoopDive Voice is gone") }; if current() != d { take(d) }; return d }
    func open() throws -> [String: Any] {
        lock.lock(); defer { lock.unlock() }; guard let d = voice() else { return ["ok": false, "there": false] }; if on { _ = try ready(); return ["ok": true, "there": true] }
        let was = current(); if was != 0, was != d, !phone(was) { kept?.set(uid(was), forKey: "microphone") }
        on = true; holds(true)
        guard take(d) else { close(); throw bad("line", "the microphone of the Mac could not be changed") }
        if !listens { listens = true; var a = address(kAudioHardwarePropertyDefaultInputDevice); AudioObjectAddPropertyListenerBlock(system, &a, queue) { [weak self] _, _ in guard let s = self else { return }; s.lock.lock(); defer { s.lock.unlock() }; if s.on, let v = s.voice(), s.current() != v { s.take(v) } } } // headphones that come or go, or a phone that offers itself, do not take the call's microphone away
        return ["ok": true, "there": true, "was": name(was)]
    }
    func say(_ pcm: Data, _ from: Double) throws -> [String: Any] {
        lock.lock(); defer { lock.unlock() }; guard on else { throw bad("line", "the line is not open") }; let n = pcm.count / 2; guard n > 0, from >= 8000, from <= 192_000 else { throw bad("line", "no sound") }
        let d = try ready(), step = from / rate, m = max(1, Int(Double(n) / step)); var out = [Float](repeating: 0, count: m)
        pcm.withUnsafeBytes { raw in let x = raw.bindMemory(to: Int16.self); for i in 0..<m { let at = Double(i) * step, k = min(n - 1, Int(at)), t = Float(at - Double(k)); let u = Float(Int16(littleEndian: x[k])) / 32768, w = Float(Int16(littleEndian: x[min(n - 1, k + 1)])) / 32768; out[i] = u + (w - u) * t } }
        for i in stride(from: 0, to: m, by: 24000) { guard hand(d, Array(out[i..<min(m, i + 24000)])) else { throw bad("line", "the voice was not taken") } }
        return ["ok": true, "ms": Int(Double(m) / rate * 1000)]
    }
    /// Another process looks after this one: when it is gone without a goodbye, the user gets their microphone back all the same.
    private var mind: Process?
    func minded() { if let m = mind, m.isRunning { return }; let p = Process(); p.executableURL = URL(fileURLWithPath: CommandLine.arguments[0]); p.arguments = ["--line", String(getpid())]; p.standardInput = FileHandle.nullDevice; p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice; if (try? p.run()) != nil { mind = p } }
    func hush() { lock.lock(); defer { lock.unlock() }; if on, let d = voice() { _ = hand(d, []) } }
    func close() {
        lock.lock(); defer { lock.unlock() }; let was = on; hush(); on = false; if was { holds(false) }
        if was || (uid(current()) == VOICE_UID && !held()), uid(current()) == VOICE_UID || phone(current()), let u = usual() { take(u) }
    }
}

func lineFor(_ req: [String: Any]) throws -> [String: Any] {
    switch req["do"] as? String ?? "" {
    case "state": return Line.one.state(pid_t((req["pid"] as? NSNumber)?.int32Value ?? 0))
    case "mics": return Line.one.mics()
    case "dress": Line.one.dress(usb: req["usb"] as? Bool == true); return ["ok": true]
    case "open": atexit { Line.one.close() }; if let u = req["usb"] as? Bool { Line.one.dress(usb: u) }; let r = try Line.one.open(); Line.one.minded(); return r
    case "kind": return ["ok": Line.one.kind((req["kind"] as? NSNumber)?.uint32Value ?? 0)]
    case "fresh": return ["ok": true, "restarted": Line.one.fresh(text(req["text"]))]
    case "say": guard let s = req["pcm"] as? String, let d = Data(base64Encoded: s) else { throw bad("line", "no sound") }; return try Line.one.say(d, (req["rate"] as? NSNumber)?.doubleValue ?? 0)
    case "hush": Line.one.hush(); return ["ok": true]
    case "close": Line.one.close(); return ["ok": true]
    default: throw bad("line", "do: state, mics, open, fresh, say, hush or close") }
}
