import AVFoundation
import Capacitor
import Speech
import UIKit

// Speaking a message (src/speech-ui.mjs). Apple's speech recognition turns the words into text, on the phone itself where
// the phone can do that for the language. The sound is not kept; the page gets the text only.

/// `AkronSpeech` in src/native.js: status(), ask(), start({ lang }), stop(), openSettings(), and the events
/// "partial" { text, done } and "end" { text, error? }.
@objc(AkronSpeechPlugin)
class AkronSpeechPlugin: CAPInstancePlugin, CAPBridgedPlugin {
    let identifier = "AkronSpeechPlugin"
    let jsName = "AkronSpeech"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ask", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise)
    ]

    private static let pause: TimeInterval = 3 // a silence this long ends the message
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var silence: DispatchWorkItem?
    private var text = ""
    private var turn = 0
    private var ending = false

    // MARK: permission

    private static var permission: String {
        let microphone = AVCaptureDevice.authorizationStatus(for: .audio)
        let speech = SFSpeechRecognizer.authorizationStatus()
        if microphone == .denied || microphone == .restricted || speech == .denied || speech == .restricted { return "denied" }
        return microphone == .authorized && speech == .authorized ? "granted" : "prompt"
    }

    private static func state() -> [String: Any] {
        ["available": recognizer("") != nil, "permission": permission]
    }

    @objc func status(_ call: CAPPluginCall) { call.resolve(Self.state()) }

    /// The phone's two questions, one after the other; the second is not asked after a no to the first.
    @objc func ask(_ call: CAPPluginCall) {
        AVCaptureDevice.requestAccess(for: .audio) { granted in
            guard granted else { call.resolve(Self.state()); return }
            SFSpeechRecognizer.requestAuthorization { _ in call.resolve(Self.state()) }
        }
    }

    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let url = URL(string: UIApplication.openSettingsURLString) else { call.reject("The settings could not be opened."); return }
            UIApplication.shared.open(url) { opened in
                if opened { call.resolve() } else { call.reject("The settings could not be opened.") }
            }
        }
    }

    // MARK: listening

    private static func recognizer(_ language: String) -> SFSpeechRecognizer? {
        if !language.isEmpty, let asked = SFSpeechRecognizer(locale: Locale(identifier: language)) { return asked }
        return SFSpeechRecognizer() ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
    }

    @objc func start(_ call: CAPPluginCall) {
        let language = call.getString("lang") ?? ""
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.close(tell: nil)
            guard Self.permission == "granted" else { call.reject("Akron Remote may not use the microphone. Allow it in Settings, or type."); return }
            guard let recognizer = Self.recognizer(language), recognizer.isAvailable else {
                call.reject("Speech recognition is not available right now. Type your message.")
                return
            }
            do {
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.record, mode: .measurement, options: .duckOthers)
                try session.setActive(true, options: .notifyOthersOnDeactivation)
                let request = SFSpeechAudioBufferRecognitionRequest()
                request.shouldReportPartialResults = true
                request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
                if #available(iOS 16.0, *) { request.addsPunctuation = true }
                let input = self.engine.inputNode
                let format = input.outputFormat(forBus: 0)
                guard format.sampleRate > 0, format.channelCount > 0 else {
                    self.release()
                    call.reject("No microphone is available here. Type your message.")
                    return
                }
                input.removeTap(onBus: 0)
                input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
                self.engine.prepare()
                try self.engine.start()
                self.turn += 1
                let turn = self.turn
                self.text = ""
                self.ending = false
                self.request = request
                self.task = recognizer.recognitionTask(with: request) { [weak self] result, error in
                    DispatchQueue.main.async { self?.heard(turn, result, error) }
                }
                self.waitForSilence(after: 8) // longer before the first word
                call.resolve(["turn": turn, "onDevice": request.requiresOnDeviceRecognition])
            } catch {
                self.release()
                call.reject("The microphone could not be used. Another app may be using it.")
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.finish()
            call.resolve()
        }
    }

    private func heard(_ turn: Int, _ result: SFSpeechRecognitionResult?, _ error: Error?) {
        guard turn == self.turn, request != nil else { return }
        if let result {
            text = result.bestTranscription.formattedString
            // With the recogniser on the phone a pause can end one piece, and the next one starts with an empty text.
            notifyListeners("partial", data: ["turn": turn, "text": text, "done": result.speechRecognitionMetadata != nil])
            if result.isFinal { close(tell: ""); return }
            if !ending { waitForSilence(after: Self.pause) }
        }
        if error != nil { close(tell: text.isEmpty && !ending ? "Nothing was understood. Try again, or type." : "") }
    }

    private func waitForSilence(after seconds: TimeInterval) {
        silence?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.finish() }
        silence = work
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
    }

    /// No more sound; the last words may still come for a moment.
    private func finish() {
        guard request != nil, !ending else { return }
        ending = true
        silence?.cancel()
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
        let turn = self.turn
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
            guard let self, self.turn == turn else { return }
            self.close(tell: "")
        }
    }

    /// Everything off. `tell`: the "end" event goes out, with this as its error when it is not empty.
    private func close(tell error: String?) {
        let was = request != nil
        silence?.cancel()
        silence = nil
        if engine.isRunning { engine.stop() }
        if was { engine.inputNode.removeTap(onBus: 0) }
        request?.endAudio()
        request = nil
        task?.cancel()
        task = nil
        if was { release() }
        guard was, let error else { return }
        var data: [String: Any] = ["turn": turn]
        if !error.isEmpty { data["error"] = error }
        notifyListeners("end", data: data)
    }

    /// Other apps' sound goes on.
    private func release() {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
