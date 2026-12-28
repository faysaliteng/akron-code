// A picture or a short film of one part of the screen, for the user: the commands `shoot`, `shoot_end` and `shoot_cut`.
//
// shoot { film, seconds, area {x,y,w,h} in points of the screen, out, own [pids], badge, excludeBundle, hide [bundle ids], clip, board }: a picture
// is answered when it is there, a film with { going } as soon as its first picture is taken. `shoot_end` waits until the film is over, after `seconds`
// or at `shoot_cut`. What comes then: { ok, width, height, bytes, seconds, clip }. The file is a PNG or an MP4 without sound; with `clip` it lies in the
// clipboard too: the picture itself, the film as a file. SwoopDive's sign, pointer and windows and the windows of password managers are not in it;
// what it has drawn on the screen is. All of it beside the other commands, but in this process: a second one that records the screen breaks the
// picture this one watches, and gets none itself half of the time.
import AppKit
import AVFoundation
import CoreMedia
import Foundation
import ImageIO
import ScreenCaptureKit

/// The name of the windows that `draw` paints on: these alone of SwoopDive's own stay in a picture for the user.
let DRAWING = "SwoopDive drawing"

@available(macOS 12.3, *)
final class Shoot: NSObject, SCStreamOutput, SCStreamDelegate {
    /// The film that is being taken; what came of it, once `gone` says so.
    static var now: Shoot?; var result: Result<[String: Any], Error>?; let going = DispatchSemaphore(value: 0), gone = DispatchSemaphore(value: 0), over = DispatchSemaphore(value: 0)
    private let lock = NSLock(), came = DispatchSemaphore(value: 0)
    private var last: CVPixelBuffer?, began = CMTime.invalid, at = CMTime.zero, failed = "", done = false
    private var writer: AVAssetWriter?, input: AVAssetWriterInput?, frames: AVAssetWriterInputPixelBufferAdaptor?

    func stream(_ stream: SCStream, didStopWithError error: Error) { lock.lock(); failed = error.localizedDescription; lock.unlock(); came.signal(); over.signal() }
    func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, let pb = CMSampleBufferGetImageBuffer(sb) else { return }
        if let all = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]], let st = all.first?[.status] as? Int, st != SCFrameStatus.complete.rawValue { return }
        lock.lock(); defer { lock.unlock() }
        if done { return }
        let t = CMSampleBufferGetPresentationTimeStamp(sb), first = !began.isValid; if first { began = t }
        let when = CMTimeSubtract(t, began); last = pb
        if let f = frames, let i = input, i.isReadyForMoreMediaData, first || when > at { if f.append(pb, withPresentationTime: when) { at = when } else { failed = writer?.error?.localizedDescription ?? "the film cannot be written" } }
        if first { came.signal() }
    }

    /// Ends a stream and waits until it has ended: a program that goes away before that leaves macOS with one that hangs, and the next one gets no picture.
    static func end(_ s: SCStream?) { guard let s = s else { return }; let gone = DispatchSemaphore(value: 0); s.stopCapture { _ in gone.signal() }; _ = gone.wait(timeout: .now() + 1) }
    static func image(_ pb: CVPixelBuffer) throws -> CGImage {
        CVPixelBufferLockBaseAddress(pb, .readOnly); defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
        let w = CVPixelBufferGetWidth(pb), h = CVPixelBufferGetHeight(pb), row = CVPixelBufferGetBytesPerRow(pb)
        guard let base = CVPixelBufferGetBaseAddress(pb), let from = CGDataProvider(data: Data(bytes: base, count: row * h) as CFData), let space = CGColorSpace(name: CGColorSpace.sRGB),
              let image = CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: row, space: space, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue), provider: from, decode: nil, shouldInterpolate: false, intent: .defaultIntent) else { throw bad("capture", "the picture cannot be made") }
        return image
    }
    static func png(_ image: CGImage, scale: Double, to url: URL) throws -> Data {
        let out = NSMutableData(); guard let into = CGImageDestinationCreateWithData(out, "public.png" as CFString, 1, nil) else { throw bad("capture", "the picture cannot be made") }
        // As many dots to the inch as the screen has: a program that pastes it shows it in the size it had there.
        CGImageDestinationAddImage(into, image, [kCGImagePropertyDPIWidth: 72 * scale, kCGImagePropertyDPIHeight: 72 * scale] as CFDictionary)
        guard CGImageDestinationFinalize(into) else { throw bad("capture", "the picture cannot be made") }
        let data = out as Data; do { try data.write(to: url, options: .atomic) } catch { throw bad("file", "the picture cannot be saved: \(error.localizedDescription)") }; return data
    }

    func take(_ r: [String: Any]) throws -> [String: Any] {
        guard let a = r["area"] as? [String: Any], num(a["w"]) >= 4, num(a["h"]) >= 4 else { throw bad("area", "which part of the screen?") }
        let film = r["film"] as? Bool == true, want = CGRect(x: num(a["x"]), y: num(a["y"]), width: num(a["w"]), height: num(a["h"])), url = URL(fileURLWithPath: text(r["out"]))
        let desk = FileManager.default.temporaryDirectory.appendingPathComponent("swoopdive-film-\(UUID().uuidString)"); defer { if film { try? FileManager.default.removeItem(at: desk) } }
        let got = DispatchSemaphore(value: 0); var content: SCShareableContent?, why: Error?
        SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) { c, e in content = c; why = e; got.signal() }
        if got.wait(timeout: .now() + 6) == .timedOut { throw bad("timeout", "macOS gives no picture of the screen (Screen Recording permission?)") }
        guard let c = content else { throw bad("sck", why?.localizedDescription ?? "macOS gives no picture of the screen") }
        guard let display = c.displays.first(where: { $0.frame.contains(CGPoint(x: want.midX, y: want.midY)) }) ?? c.displays.first(where: { $0.frame.intersects(want) }) else { throw bad("area", "that part is on no screen") }
        let part = want.intersection(display.frame).integral; if part.width < 4 || part.height < 4 { throw bad("area", "that part is on no screen") }

        let mine = Set(((r["own"] as? [Any]) ?? []).map { pid_t(Int(num($0))) }.filter { $0 > 0 }), badge = pid_t(Int(num(r["badge"]))), host = text(r["excludeBundle"])
        let hide = ((r["hide"] as? [String]) ?? []).map { $0.lowercased() }.filter { !$0.isEmpty }
        let left: (SCRunningApplication) -> Bool = { p in mine.contains(p.processID) || (badge > 0 && p.processID == badge) || (!host.isEmpty && p.bundleIdentifier == host) || Veil.belongs(p.bundleIdentifier, hide) }
        // Whole programs are left out, so that a window they open while it films does not come into it; what has been drawn is the exception.
        let drawn = c.windows.filter { badge > 0 && $0.owningApplication?.processID == badge && $0.title == DRAWING }
        // With one window chosen for the AI, that window alone is in it, whatever lies over it.
        let only = Int(num(r["only"])), one = only > 0 ? c.windows.first { Int($0.windowID) == only } : nil; if only > 0 && one == nil { throw bad("only_window", "the chosen window is not on the screen") }
        let filter = one.map { SCContentFilter(display: display, including: [$0] + drawn) } ?? SCContentFilter(display: display, excludingApplications: c.applications.filter(left), exceptingWindows: drawn)

        let mode = CGDisplayCopyDisplayMode(display.displayID), dots = mode.map { Double($0.pixelWidth) / Double(Swift.max(1, $0.width)) } ?? 1
        var scale = Swift.max(1, Swift.min(3, dots)); if film { scale = Swift.min(scale, 1920 / Double(Swift.max(part.width, part.height))) }
        let cfg = SCStreamConfiguration(), even = { (n: Double) -> Int in film ? Swift.max(16, Int(n.rounded()) / 2 * 2) : Swift.max(1, Int(n.rounded())) }
        cfg.sourceRect = CGRect(x: part.minX - display.frame.minX, y: part.minY - display.frame.minY, width: part.width, height: part.height)
        cfg.width = even(Double(part.width) * scale); cfg.height = even(Double(part.height) * scale); cfg.pixelFormat = kCVPixelFormatType_32BGRA; cfg.showsCursor = false
        cfg.colorSpaceName = CGColorSpace.sRGB; cfg.queueDepth = 6; cfg.minimumFrameInterval = CMTime(value: 1, timescale: 30)

        if film {
            // Written in a folder of its own and brought to its place whole: AVFoundation leaves a second file beside it.
            try FileManager.default.createDirectory(at: desk, withIntermediateDirectories: true); let w = try AVAssetWriter(outputURL: desk.appendingPathComponent("film.mp4"), fileType: .mp4)
            let i = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: cfg.width, AVVideoHeightKey: cfg.height,
                AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: Int(Swift.min(12e6, Swift.max(1.5e6, Double(cfg.width * cfg.height) * 5))), AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel, AVVideoMaxKeyFrameIntervalDurationKey: 2] as [String: Any]])
            i.expectsMediaDataInRealTime = true; w.shouldOptimizeForNetworkUse = true; guard w.canAdd(i) else { throw bad("film", "this Mac writes no such film") }
            w.add(i); frames = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: i, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
            guard w.startWriting() else { throw bad("film", w.error?.localizedDescription ?? "the film cannot be written") }
            w.startSession(atSourceTime: .zero); writer = w; input = i
        }
        // One picture is asked for by itself where macOS can do that (14 and later): no stream has to begin and end for it.
        var one1: CGImage?
        if !film, #available(macOS 14.0, *) {
            let there = DispatchSemaphore(value: 0); var shot: CGImage?; SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg) { i, _ in shot = i; there.signal() }
            if there.wait(timeout: .now() + 3) == .success { one1 = shot }
        }
        // A stream that is started right after another one ended sometimes never answers: then a fresh one.
        var stream: SCStream?
        if one1 == nil { for patience in [2.0, 3.0, 4.0] {
            let s = SCStream(filter: filter, configuration: cfg, delegate: self); try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: DispatchQueue(label: "swoopdive.shoot"))
            s.startCapture { e in if let e = e { self.lock.lock(); self.failed = e.localizedDescription; self.lock.unlock(); self.came.signal() } }
            if came.wait(timeout: .now() + patience) == .success { stream = s; break }
            Shoot.end(s)
        }
        if stream == nil { throw bad("timeout", "macOS gives no picture of the screen") } }
        lock.lock(); let bad0 = began.isValid ? "" : failed; lock.unlock(); if !bad0.isEmpty { throw bad("sck", bad0) }

        var res: [String: Any] = ["ok": true, "width": cfg.width, "height": cfg.height]; var item: NSPasteboardWriting?
        if film, let w = writer, let i = input {
            let long = Swift.max(0.5, Swift.min(120, num(r["seconds"], 3))); going.signal()
            _ = over.wait(timeout: .now() + long)
            lock.lock(); done = true; let ran = CMTimeMinimum(CMTimeSubtract(CMClockGetTime(CMClockGetHostTimeClock()), began), CMTime(seconds: long, preferredTimescale: 600)), pb = last, had = at; lock.unlock()
            Shoot.end(stream)
            // A screen that stood still sends nothing: its last picture stays until the end.
            let end = CMTimeSubtract(ran, CMTime(value: 1, timescale: 30)); if let pb = pb, end > had { for _ in 0..<100 where !i.isReadyForMoreMediaData { usleep(5000) }; if i.isReadyForMoreMediaData { frames?.append(pb, withPresentationTime: end) } }
            i.markAsFinished(); w.endSession(atSourceTime: CMTimeMaximum(ran, had)); let ready = DispatchSemaphore(value: 0); w.finishWriting { ready.signal() }
            guard ready.wait(timeout: .now() + 20) == .success, w.status == .completed else { throw bad("film", w.error?.localizedDescription ?? "the film was not finished") }
            try? FileManager.default.removeItem(at: url); do { try FileManager.default.moveItem(at: w.outputURL, to: url) } catch { throw bad("file", "the film cannot be saved: \(error.localizedDescription)") }
            res["seconds"] = (ran.seconds * 100).rounded() / 100; item = url as NSURL
        } else {
            lock.lock(); let pb = last; lock.unlock(); Shoot.end(stream); guard let p = try one1 ?? pb.map(Shoot.image) else { throw bad("capture", "macOS gives no picture of the screen") }
            let data = try Shoot.png(p, scale: Double(cfg.width) / Double(part.width), to: url), one = NSPasteboardItem(); one.setData(data, forType: .png); item = one
        }
        res["bytes"] = ((try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.intValue ?? 0
        if r["clip"] as? Bool == true, let i = item { let named = text(r["board"]), pb = named.isEmpty ? NSPasteboard.general : NSPasteboard(name: NSPasteboard.Name(named)); pb.clearContents(); res["clip"] = pb.writeObjects([i]) } else { res["clip"] = false }
        return res
    }
}

@available(macOS 12.3, *)
func shootFor(_ r: [String: Any]) throws -> [String: Any] {
    switch text(r["cmd"]) {
    case "shoot_cut": Shoot.now?.over.signal(); return ["ok": true]
    case "shoot_end": guard let s = Shoot.now else { throw bad("film", "nothing is being filmed") }; s.gone.wait(); s.gone.signal(); Shoot.now = nil; return try s.result!.get()
    default:
        if let s = Shoot.now, s.gone.wait(timeout: .now()) == .timedOut { _ = s; throw bad("busy", "a film is still being taken") }; Shoot.now = nil
        if darkNow() == "locked" { throw bad("locked", "the screen is locked") }
        let s = Shoot(); if r["film"] as? Bool != true { return try s.take(r) }
        Shoot.now = s; Thread.detachNewThread { let w = Result { try s.take(r) }; s.result = w; s.gone.signal(); s.going.signal() }
        s.going.wait(); if let w = s.result { s.gone.wait(); Shoot.now = nil; return try w.get() }; return ["ok": true, "going": true]
    }
}
