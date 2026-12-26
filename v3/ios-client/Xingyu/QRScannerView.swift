import SwiftUI
import AVFoundation

struct QRScannerView: UIViewControllerRepresentable {
    let onScanned: (String) -> Void
    let onDismiss: () -> Void

    func makeUIViewController(context: Context) -> ScannerController {
        let controller = ScannerController()
        controller.onScanned = onScanned
        controller.onDismiss = onDismiss
        return controller
    }

    func updateUIViewController(_ uiViewController: ScannerController, context: Context) {}

    final class ScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
        var onScanned: ((String) -> Void)?
        var onDismiss: (() -> Void)?
        private let session = AVCaptureSession()
        private let sessionQueue = DispatchQueue(label: "local.xingyu.qr.session")
        private var previewLayer: AVCaptureVideoPreviewLayer?
        private var didEmit = false

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .black

            switch AVCaptureDevice.authorizationStatus(for: .video) {
            case .authorized:
                configureCamera()
            case .notDetermined:
                AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                    DispatchQueue.main.async {
                        guard let self else { return }
                        if granted {
                            self.configureCamera()
                        } else {
                            self.showUnavailableLabel("未获得相机权限，请在系统设置中开启或返回手动粘贴链接。")
                        }
                    }
                }
            case .denied, .restricted:
                showUnavailableLabel("未获得相机权限，请在系统设置中开启或返回手动粘贴链接。")
            @unknown default:
                showUnavailableLabel("当前设备无法调用相机扫码，请返回手动粘贴链接。")
            }

            addCloseButton()
        }

        private func configureCamera() {
            guard let device = AVCaptureDevice.default(for: .video),
                  let input = try? AVCaptureDeviceInput(device: device),
                  session.canAddInput(input)
            else {
                showUnavailableLabel("当前设备无法调用相机扫码，请返回手动粘贴链接。")
                return
            }
            session.addInput(input)

            let output = AVCaptureMetadataOutput()
            guard session.canAddOutput(output) else {
                showUnavailableLabel("当前设备无法调用相机扫码，请返回手动粘贴链接。")
                return
            }
            session.addOutput(output)
            output.setMetadataObjectsDelegate(self, queue: .main)
            output.metadataObjectTypes = [.qr]

            let preview = AVCaptureVideoPreviewLayer(session: session)
            preview.videoGravity = .resizeAspectFill
            preview.frame = view.bounds
            view.layer.insertSublayer(preview, at: 0)
            previewLayer = preview

            let captureSession = session
            sessionQueue.async {
                if !captureSession.isRunning {
                    captureSession.startRunning()
                }
            }
        }

        private func addCloseButton() {
            let closeButton = UIButton(type: .system)
            closeButton.setTitle("关闭", for: .normal)
            closeButton.setTitleColor(.white, for: .normal)
            closeButton.backgroundColor = UIColor.black.withAlphaComponent(0.55)
            closeButton.layer.cornerRadius = 18
            closeButton.translatesAutoresizingMaskIntoConstraints = false
            closeButton.addTarget(self, action: #selector(handleClose), for: .touchUpInside)
            view.addSubview(closeButton)
            NSLayoutConstraint.activate([
                closeButton.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 16),
                closeButton.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
                closeButton.widthAnchor.constraint(equalToConstant: 72),
                closeButton.heightAnchor.constraint(equalToConstant: 36),
            ])
        }

        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews()
            previewLayer?.frame = view.bounds
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            let captureSession = session
            sessionQueue.async {
                if captureSession.isRunning {
                    captureSession.stopRunning()
                }
            }
        }

        @objc private func handleClose() {
            onDismiss?()
        }

        private func showUnavailableLabel(_ text: String) {
            let label = UILabel()
            label.text = text
            label.textColor = .white
            label.numberOfLines = 0
            label.textAlignment = .center
            label.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(label)
            NSLayoutConstraint.activate([
                label.centerXAnchor.constraint(equalTo: view.centerXAnchor),
                label.centerYAnchor.constraint(equalTo: view.centerYAnchor),
                label.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
                label.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
            ])
        }

        func metadataOutput(
            _ output: AVCaptureMetadataOutput,
            didOutput metadataObjects: [AVMetadataObject],
            from connection: AVCaptureConnection
        ) {
            guard !didEmit,
                  let obj = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
                  let code = obj.stringValue,
                  !code.isEmpty
            else { return }
            didEmit = true
            let captureSession = session
            sessionQueue.async {
                if captureSession.isRunning {
                    captureSession.stopRunning()
                }
            }
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            onScanned?(code)
        }
    }
}
