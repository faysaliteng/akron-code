import AVFoundation
import Capacitor
import UIKit

// The app's own QR reader for iPhone and iPad. The plugin Android uses (@capacitor-mlkit/barcode-scanning)
// is CocoaPods only and this project uses Swift packages, so no scanner was in the iPhone build and
// "Scan the code" could only fail. AVFoundation reads the code on the device; no picture is kept or sent.

/// The app's bridge (Main.storyboard): Capacitor's own, plus the plugins that live in this target.
class AkronBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(AkronQrScannerPlugin())
        bridge?.registerPluginInstance(AkronSpeechPlugin())
    }
}

/// `AkronQrScanner.scan()` in src/native.js: resolves { value } with the code's text, or "" when it was closed.
@objc(AkronQrScannerPlugin)
class AkronQrScannerPlugin: CAPInstancePlugin, CAPBridgedPlugin {
    let identifier = "AkronQrScannerPlugin"
    let jsName = "AkronQrScanner"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ask", returnType: CAPPluginReturnPromise)
    ]

    /// { camera: "granted" | "denied" | "prompt" }, for the page at the first start (src/permissions-ui.mjs).
    @objc func status(_ call: CAPPluginCall) { call.resolve(["camera": Self.camera]) }

    @objc func ask(_ call: CAPPluginCall) {
        AVCaptureDevice.requestAccess(for: .video) { _ in call.resolve(["camera": Self.camera]) }
    }

    private static var camera: String {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return "granted"
        case .notDetermined: return "prompt"
        default: return "denied"
        }
    }

    @objc func scan(_ call: CAPPluginCall) {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            present(call)
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                if granted { self?.present(call) } else { Self.refuse(call) }
            }
        default:
            Self.refuse(call)
        }
    }

    private static func refuse(_ call: CAPPluginCall) {
        call.reject("Akron has no access to the camera. Paste the one-time link instead, or allow the camera in Settings.")
    }

    private func present(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let host = self?.bridge?.viewController, host.presentedViewController == nil else {
                call.reject("The scanner could not open. Try again.")
                return
            }
            guard let scanner = QrScannerViewController(onFinish: { value in call.resolve(["value": value]) }) else {
                call.reject("No camera is available here. Paste the one-time link instead.")
                return
            }
            scanner.modalPresentationStyle = .fullScreen
            host.present(scanner, animated: true)
        }
    }
}

final class QrScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    private let session = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "dev.akroncode.remote.qr")
    private let preview: AVCaptureVideoPreviewLayer
    private var onFinish: ((String) -> Void)?

    /// nil when there is no camera that can read a QR code.
    init?(onFinish: @escaping (String) -> Void) {
        guard let camera = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: camera),
              session.canAddInput(input) else { return nil }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { return nil }
        session.addOutput(output)
        guard output.availableMetadataObjectTypes.contains(.qr) else { return nil }
        output.metadataObjectTypes = [.qr]
        if #available(iOS 16.0, *), session.isMultitaskingCameraAccessSupported {
            session.isMultitaskingCameraAccessEnabled = true // iPad: also beside another app
        }
        preview = AVCaptureVideoPreviewLayer(session: session)
        self.onFinish = onFinish
        super.init(nibName: nil, bundle: nil)
        output.setMetadataObjectsDelegate(self, queue: .main)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("made in code only") }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        preview.videoGravity = .resizeAspectFill
        view.layer.addSublayer(preview)

        let hint = UILabel()
        hint.text = "Point the camera at the code Akron Code shows on your computer."
        hint.font = .preferredFont(forTextStyle: .headline)
        hint.adjustsFontForContentSizeCategory = true
        hint.textColor = .white
        hint.textAlignment = .center
        hint.numberOfLines = 0

        let cancel = UIButton(type: .system)
        cancel.setTitle("Cancel", for: .normal)
        cancel.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        cancel.titleLabel?.adjustsFontForContentSizeCategory = true
        cancel.setTitleColor(.white, for: .normal)
        cancel.addAction(UIAction { [weak self] _ in self?.finish("") }, for: .touchUpInside)

        let panel = UIStackView(arrangedSubviews: [hint, cancel])
        panel.axis = .vertical
        panel.spacing = 12
        panel.isLayoutMarginsRelativeArrangement = true
        panel.layoutMargins = UIEdgeInsets(top: 16, left: 20, bottom: 12, right: 20)
        panel.backgroundColor = UIColor.black.withAlphaComponent(0.6)
        panel.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(panel)
        NSLayoutConstraint.activate([
            panel.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            panel.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            panel.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            cancel.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
        ])
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        sessionQueue.async { [session] in if !session.isRunning { session.startRunning() } }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        sessionQueue.async { [session] in if session.isRunning { session.stopRunning() } }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview.frame = view.bounds
        turnPreview()
    }

    /// The picture follows the way the device is held.
    private func turnPreview() {
        guard let connection = preview.connection, let scene = view.window?.windowScene else { return }
        let held: UIInterfaceOrientation
        if #available(iOS 26.0, *) { held = scene.effectiveGeometry.interfaceOrientation } else { held = scene.interfaceOrientation }
        if #available(iOS 17.0, *) {
            let angle: CGFloat
            switch held {
            case .landscapeRight: angle = 0
            case .landscapeLeft: angle = 180
            case .portraitUpsideDown: angle = 270
            default: angle = 90
            }
            if connection.isVideoRotationAngleSupported(angle) { connection.videoRotationAngle = angle }
        } else if connection.isVideoOrientationSupported {
            switch held {
            case .landscapeRight: connection.videoOrientation = .landscapeRight
            case .landscapeLeft: connection.videoOrientation = .landscapeLeft
            case .portraitUpsideDown: connection.videoOrientation = .portraitUpsideDown
            default: connection.videoOrientation = .portrait
            }
        }
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
        for case let code as AVMetadataMachineReadableCodeObject in metadataObjects {
            if let text = code.stringValue, !text.isEmpty { finish(text); return }
        }
    }

    /// Answers once: the first code read, or "" for Cancel.
    private func finish(_ value: String) {
        guard let answer = onFinish else { return }
        onFinish = nil
        dismiss(animated: true) { answer(value) }
    }
}
