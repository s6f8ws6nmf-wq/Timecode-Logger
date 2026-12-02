import SwiftUI
import AVFoundation
import Vision
import UIKit

// Timecode from the iPhone camera: point it at a Tentacle Timebar / slate / any TC display.
// Every recognised reading "frame F is shown at time t" gives a lower bound for the offset
// (a display always shows a slightly older frame), so the tightest bound over many readings is used.

struct TCReading { let frames: Int; let at: Date }

final class CameraOCRController: UIViewController, AVCaptureVideoDataOutputSampleBufferDelegate {
    var onReading: ((TCReading?, String) -> Void)?
    private let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "tc.ocr")
    private var preview: AVCaptureVideoPreviewLayer?
    private var busy = false
    private var frameCount = 0
    private let guide = CAShapeLayer()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        session.sessionPreset = .high
        guard let dev = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
              let input = try? AVCaptureDeviceInput(device: dev), session.canAddInput(input) else { return }
        session.addInput(input)
        let out = AVCaptureVideoDataOutput()
        out.alwaysDiscardsLateVideoFrames = true
        out.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
        out.setSampleBufferDelegate(self, queue: queue)
        guard session.canAddOutput(out) else { return }
        session.addOutput(out)
        if let c = out.connection(with: .video), c.isVideoOrientationSupported { c.videoOrientation = .portrait }
        let p = AVCaptureVideoPreviewLayer(session: session)
        p.videoGravity = .resizeAspectFill
        view.layer.addSublayer(p)
        preview = p
        guide.strokeColor = UIColor(red: 0.24, green: 1, blue: 0.54, alpha: 1).cgColor
        guide.fillColor = UIColor.clear.cgColor
        guide.lineWidth = 3
        view.layer.addSublayer(guide)
        DispatchQueue.global(qos: .userInitiated).async { [session] in session.startRunning() }
    }
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview?.frame = view.bounds
        let w = view.bounds.width * 0.86, h = view.bounds.height * 0.28
        guide.path = UIBezierPath(roundedRect: CGRect(x: (view.bounds.width - w) / 2, y: (view.bounds.height - h) / 2, width: w, height: h), cornerRadius: 14).cgPath
    }
    override func viewWillDisappear(_ animated: Bool) { super.viewWillDisappear(animated); session.stopRunning() }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        frameCount += 1
        guard !busy, frameCount % 2 == 0, let px = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        busy = true
        let at = Date()                                     // when this picture was taken (± a few ms)
        let req = VNRecognizeTextRequest { [weak self] r, _ in
            defer { self?.busy = false }
            let texts = (r.results as? [VNRecognizedTextObservation])?.compactMap { $0.topCandidates(1).first?.string } ?? []
            let joined = texts.joined(separator: " ")
            let reading = CameraOCRController.parse(joined).map { TCReading(frames: $0, at: at) }
            DispatchQueue.main.async { self?.onReading?(reading, joined) }
        }
        req.recognitionLevel = .fast
        req.usesLanguageCorrection = false
        req.regionOfInterest = CGRect(x: 0.07, y: 0.36, width: 0.86, height: 0.28)
        try? VNImageRequestHandler(cvPixelBuffer: px, orientation: .up).perform([req])
    }

    /// "10:00:05:12", "10 00 05 12", "10:00:05;12", OCR mistakes O→0, l→1
    static func parse(_ text: String) -> Int? {
        let t = text.replacingOccurrences(of: "O", with: "0").replacingOccurrences(of: "o", with: "0")
            .replacingOccurrences(of: "l", with: "1").replacingOccurrences(of: "I", with: "1")
        guard let re = try? NSRegularExpression(pattern: "(\\d{1,2})\\s*[:;.,]?\\s*(\\d{2})\\s*[:;.,]?\\s*(\\d{2})\\s*[:;.,]\\s*(\\d{2})") else { return nil }
        guard let m = re.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)) else { return nil }
        let g = (1...4).compactMap { Range(m.range(at: $0), in: t).flatMap { Int(t[$0]) } }
        guard g.count == 4, g[0] < 24, g[1] < 60, g[2] < 60, g[3] < TC.fps else { return nil }
        return TC.fromParts(g[0], g[1], g[2], g[3])
    }
}

struct CameraOCRView: UIViewControllerRepresentable {
    var onReading: (TCReading?, String) -> Void
    func makeUIViewController(context: Context) -> CameraOCRController { let v = CameraOCRController(); v.onReading = onReading; return v }
    func updateUIViewController(_ vc: CameraOCRController, context: Context) {}
}

struct CameraTCView: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    @State private var readings: [TCReading] = []
    @State private var lastText = ""
    @State private var denied = false
    @State private var busy = false
    @State private var error: String?

    private var frameMs: Double { 1000.0 / TC.realFps }
    /// offset of the timecode against the phone clock (ms): frames·frameMs − ms since midnight
    private func offset(_ r: TCReading) -> Double {
        let cal = Calendar.current
        let c = cal.dateComponents([.hour, .minute, .second, .nanosecond], from: r.at)
        let h: Int = c.hour ?? 0, mi: Int = c.minute ?? 0, se: Int = c.second ?? 0
        let secs: Int = (h * 60 + mi) * 60 + se
        let ms: Double = Double(secs) * 1000 + Double(c.nanosecond ?? 0) / 1e6
        return Double(r.frames) * frameMs - ms
    }
    /// robust estimate: drop misreads (far from the median), then the tightest lower bound + half a frame
    private var estimate: Double? {
        guard readings.count >= 8 else { return nil }
        let offs: [Double] = readings.map { offset($0) }.sorted()
        let med: Double = offs[offs.count / 2]
        let good: [Double] = offs.filter { abs($0 - med) < 1500 }
        guard good.count >= 6, let best = good.max() else { return nil }
        return best + frameMs / 2
    }
    private var progress: Double { min(1, Double(readings.count) / 20) }

    var body: some View {
        NavigationView {
            ZStack(alignment: .bottom) {
                cameraLayer
                panel
            }
            .navigationTitle(LK("TC z kamery"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(LK("Zrušiť")) { dismiss() } } }
            .onAppear { AVCaptureDevice.requestAccess(for: .video) { ok in DispatchQueue.main.async { denied = !ok } } }
        }
        .preferredColorScheme(.dark)
    }

    @ViewBuilder private var cameraLayer: some View {
        if denied {
            Text(LK("Povoľte fotoaparát v Nastaveniach → TC Logger.")).padding()
        } else {
            CameraOCRView(onReading: handle).ignoresSafeArea()
        }
    }

    private func handle(_ r: TCReading?, _ text: String) {
        lastText = text
        guard let r = r else { return }
        readings.append(r)
        if readings.count > 60 { readings.removeFirst() }
    }

    private var liveTc: String {
        guard let e = estimate else { return "" }
        let local = Date().timeIntervalSince1970 * 1000 + phoneTzMs()
        let f = Int(floor((local + e) / frameMs))
        return TC.string(f)
    }

    @ViewBuilder private var status: some View {
        if estimate != nil {
            Text(liveTc)
                .font(.system(size: 34, weight: .bold, design: .monospaced))
                .foregroundColor(.tcGreen)
        } else {
            ProgressView(value: progress).tint(.tcGreen)
            Text(lastText.isEmpty ? L("Hľadám timecode…") : lastText)
                .font(.caption.monospaced()).lineLimit(1).foregroundColor(.secondary)
        }
    }

    private var panel: some View {
        VStack(spacing: 10) {
            Text(LK("Namierte na displej s timecodom (Tentacle Timebar, klapka) tak, aby bol v zelenom rámčeku. Pár sekúnd držte pokojne."))
                .font(.footnote).multilineTextAlignment(.center)
            status
            if let err = error { Text(err).font(.footnote).foregroundColor(.orange) }
            Button { Task { await apply() } } label: {
                HStack {
                    if busy { ProgressView() }
                    Text(LK("Použiť pre celý projekt")).bold()
                }
                .frame(maxWidth: .infinity, minHeight: 48)
            }
            .buttonStyle(.borderedProminent).tint(.green)
            .disabled(estimate == nil || busy)
            Text(LK("Timecode sa nastaví na Macu a všetkých pripojených zariadeniach.")).font(.caption2).foregroundColor(.secondary)
        }
        .padding()
        .background(.ultraThinMaterial)
    }

    private func phoneTzMs() -> Double { Double(TimeZone.current.secondsFromGMT()) * 1000 }

    private func apply() async {
        guard let e = estimate else { return }
        busy = true
        defer { busy = false }
        // frame shown "now" on the phone clock, sent with the matching Mac time
        let nowPhone = Date().timeIntervalSince1970 * 1000
        let localMs = (nowPhone + phoneTzMs()).truncatingRemainder(dividingBy: 86_400_000)
        let frames = Int(floor((localMs + e) / frameMs))
        let dayF = TC.dayFrames
        let f = ((frames % dayF) + dayF) % dayF
        let macAt = nowPhone + store.macClockDelta
        if store.isLocal { store.setLocalTC(frames: f); UINotificationFeedbackGenerator().notificationOccurred(.success); dismiss(); return }
        do {
            let r: ActionResult = try await store.macAPI("POST", "/api/settc", body: ["frames": String(f), "at": String(Int(macAt)), "by": store.myName])
            if r.ok { UINotificationFeedbackGenerator().notificationOccurred(.success); dismiss() }
            else { error = r.error ?? L("Nepodarilo sa nastaviť timecode.") }
        } catch {
            self.error = error.localizedDescription
        }
    }
}
