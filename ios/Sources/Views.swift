import SwiftUI
import AVFoundation
import UIKit

@main
struct TCLoggerApp: App {
    @StateObject private var store = Store()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            Group {
                if store.pairing == nil { PairView() } else { MainView() }
            }
            .environmentObject(store)
            .preferredColorScheme(.dark)
        }
        .onChange(of: phase) { p in if p == .active { store.appBecameActive() } }
    }
}

// MARK: - Colours

extension Color {
    static let tcGreen = Color(red: 0.24, green: 1.0, blue: 0.54)
    static let rec = Color(red: 1.0, green: 0.23, blue: 0.19)
    static let panel = Color(red: 0.10, green: 0.11, blue: 0.14)
    static let panel2 = Color(red: 0.16, green: 0.19, blue: 0.25)
    static let tag = Color(red: 1.0, green: 0.84, blue: 0.04)
    static let bg = Color(red: 0.07, green: 0.075, blue: 0.09)
}

// MARK: - Pairing

struct PairView: View {
    @EnvironmentObject var store: Store
    @State private var scanning = false
    @State private var pasted = ""
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text("TC Logger").font(.largeTitle.bold())
                Text("Spoločník k aplikácii Timecode Logger na Macu. Zapisujte timecode a poznámky z iPhonu – na Wi‑Fi priamo, inak cez internet.")
                    .foregroundColor(.secondary)
                VStack(alignment: .leading, spacing: 8) {
                    Label("Na Macu kliknite na **📱 iPhone**.", systemImage: "1.circle.fill")
                    Label("Ťuknite nižšie a naskenujte QR kód.", systemImage: "2.circle.fill")
                    Label("Pri prvom pripojení povoľte **Lokálnu sieť**.", systemImage: "3.circle.fill")
                }.font(.body)
                Button { scanning = true } label: {
                    Label("Spárovať s Macom (QR kód)", systemImage: "qrcode.viewfinder")
                        .font(.title3.bold()).frame(maxWidth: .infinity, minHeight: 60)
                }
                .buttonStyle(.borderedProminent).tint(.blue)

                Divider()
                Text("Alebo vložte odkaz z Macu:").font(.footnote).foregroundColor(.secondary)
                TextField("http://…", text: $pasted, axis: .vertical)
                    .textFieldStyle(.roundedBorder).autocorrectionDisabled().textInputAutocapitalization(.never)
                Button("Spárovať z odkazu") { pair(pasted) }.disabled(pasted.isEmpty)
                if let e = error { Text(e).foregroundColor(.orange).font(.footnote) }
            }
            .padding(22)
        }
        .background(Color.bg.ignoresSafeArea())
        .sheet(isPresented: $scanning) {
            ScannerSheet { code in scanning = false; pair(code) }
        }
    }

    private func pair(_ text: String) {
        if let p = Pairing.parse(text) { error = nil; store.pairing = p }
        else { error = "Toto nie je QR kód z aplikácie Timecode Logger (verzia 1.4 alebo novšia)." }
    }
}

struct ScannerSheet: View {
    var onCode: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var denied = false
    var body: some View {
        NavigationView {
            ZStack {
                if denied {
                    Text("Povoľte fotoaparát v Nastaveniach → TC Logger.").padding()
                } else {
                    QRScanner(onCode: onCode).ignoresSafeArea()
                    RoundedRectangle(cornerRadius: 20).stroke(Color.tcGreen, lineWidth: 3).frame(width: 250, height: 250)
                }
            }
            .navigationTitle("Naskenujte QR z Macu").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Zrušiť") { dismiss() } } }
        }
        .onAppear {
            AVCaptureDevice.requestAccess(for: .video) { ok in DispatchQueue.main.async { denied = !ok } }
        }
    }
}

struct QRScanner: UIViewControllerRepresentable {
    var onCode: (String) -> Void
    func makeUIViewController(context: Context) -> ScannerVC { let v = ScannerVC(); v.onCode = onCode; return v }
    func updateUIViewController(_ vc: ScannerVC, context: Context) {}
}

final class ScannerVC: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onCode: ((String) -> Void)?
    private let session = AVCaptureSession()
    private var preview: AVCaptureVideoPreviewLayer?
    private var done = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        guard let dev = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: dev),
              session.canAddInput(input) else { return }
        session.addInput(input)
        let out = AVCaptureMetadataOutput()
        guard session.canAddOutput(out) else { return }
        session.addOutput(out)
        out.setMetadataObjectsDelegate(self, queue: .main)
        out.metadataObjectTypes = [.qr]
        let p = AVCaptureVideoPreviewLayer(session: session)
        p.videoGravity = .resizeAspectFill
        view.layer.addSublayer(p)
        preview = p
        DispatchQueue.global(qos: .userInitiated).async { [session] in session.startRunning() }
    }
    override func viewDidLayoutSubviews() { super.viewDidLayoutSubviews(); preview?.frame = view.bounds }
    override func viewWillDisappear(_ animated: Bool) { super.viewWillDisappear(animated); session.stopRunning() }
    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objs: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard !done, let s = (objs.first as? AVMetadataMachineReadableCodeObject)?.stringValue else { return }
        done = true
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        onCode?(s)
    }
}

// MARK: - Main screen

struct EditTarget: Identifiable { let id: String; let isNew: Bool }

struct MainView: View {
    @EnvironmentObject var store: Store
    @State private var editing: EditTarget?
    @State private var flashID = UUID()
    @State private var confirmUnpair = false
    @State private var toDelete: Entry?

    private let cols = [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)]

    var body: some View {
        VStack(spacing: 10) {
            header
            tcBox
            Button {
                let uid = store.log(label: "")
                editing = EditTarget(id: uid, isNew: true)
            } label: {
                Text("ZAPÍSAŤ TC").font(.system(size: 26, weight: .heavy)).frame(maxWidth: .infinity, minHeight: 74)
            }
            .buttonStyle(BigButton(color: .rec))

            LazyVGrid(columns: cols, spacing: 8) {
                ForEach(Array(store.labels.enumerated()), id: \.offset) { _, l in
                    Button {
                        let uid = store.log(label: l)
                        editing = EditTarget(id: uid, isNew: true)
                    } label: {
                        Text(l).font(.system(size: 17, weight: .bold)).lineLimit(1).minimumScaleFactor(0.6)
                            .frame(maxWidth: .infinity, minHeight: 56)
                    }
                    .buttonStyle(BigButton(color: .panel2))
                }
            }

            list
        }
        .padding(.horizontal, 12)
        .background(Color.bg.ignoresSafeArea())
        .sheet(item: $editing) { t in EditSheet(target: t).environmentObject(store) }
        .confirmationDialog("Zrušiť spárovanie s Macom?", isPresented: $confirmUnpair, titleVisibility: .visible) {
            Button("Zrušiť spárovanie", role: .destructive) { store.pairing = nil }
        }
        .confirmationDialog(toDelete.map { "Vymazať zápis \($0.tc)?" } ?? "", isPresented: Binding(get: { toDelete != nil }, set: { if !$0 { toDelete = nil } }), titleVisibility: .visible) {
            Button("Vymazať", role: .destructive) { if let e = toDelete { store.delete(uid: e.uid) }; toDelete = nil }
        } message: { Text("Zápis sa vymaže aj na Macu.") }
    }

    private var header: some View {
        HStack(spacing: 6) {
            Text([store.sequence, store.day, store.project].filter { !$0.isEmpty }.joined(separator: " · ").ifEmpty("TC Logger"))
                .font(.subheadline.bold()).lineLimit(1)
            Spacer()
            pill(store.lanOnline ? "Wi‑Fi" : "Wi‑Fi", on: store.lanOnline, icon: "wifi")
            pill("Internet", on: store.relayOnline, icon: "globe")
            Menu {
                Toggle("Obrazovka nezhasína", isOn: $store.keepAwake)
                Button("Vymazať odoslané zo zoznamu") { store.clearHistory() }
                Button("Spárovať znova / iný Mac", role: .destructive) { confirmUnpair = true }
            } label: { Image(systemName: "ellipsis.circle").font(.title3) }
        }
        .padding(.top, 4)
    }

    private func pill(_ t: String, on: Bool, icon: String) -> some View {
        HStack(spacing: 3) { Image(systemName: icon); Text(t) }
            .font(.caption2.bold())
            .padding(.horizontal, 7).padding(.vertical, 4)
            .background((on ? Color.green : Color.gray).opacity(0.18))
            .foregroundColor(on ? .green : .gray)
            .clipShape(Capsule())
    }

    private var tcBox: some View {
        VStack(spacing: 0) {
            Text("PAL 25 fps · \(store.syncText)").font(.caption2).foregroundColor(.secondary).textCase(.uppercase).lineLimit(1)
            TimelineView(.periodic(from: .now, by: 0.02)) { _ in
                Text(TC.string(store.currentFrames()))
                    .font(.system(size: 64, weight: .bold, design: .monospaced))
                    .minimumScaleFactor(0.4).lineLimit(1)
                    .foregroundColor(.tcGreen)
                    .shadow(color: .tcGreen.opacity(0.35), radius: 10)
            }
        }
        .padding(.vertical, 8).padding(.horizontal, 10)
        .frame(maxWidth: .infinity)
        .background(Color.black)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color.white.opacity(0.1)))
    }

    private var list: some View {
        let items = store.allEntries
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("ZÁPISY").font(.caption.bold()).foregroundColor(.secondary)
                Spacer()
                if !store.queue.isEmpty {
                    Text("⏳ čaká na odoslanie: \(store.queue.count)").font(.caption.bold()).foregroundColor(.orange)
                } else {
                    Text("\(items.count)").font(.caption).foregroundColor(.secondary)
                }
            }
            ScrollView {
                LazyVStack(spacing: 6) {
                    if items.isEmpty {
                        Text("Zatiaľ žiadne zápisy. Ťuknite na ZAPÍSAŤ TC alebo na tlačidlo kamery.")
                            .font(.footnote).foregroundColor(.secondary).multilineTextAlignment(.center).padding(24)
                    }
                    ForEach(items.prefix(400)) { e in
                        Button { editing = EditTarget(id: e.uid, isNew: false) } label: { Row(e: e) }
                            .buttonStyle(.plain)
                            .contextMenu {
                                Button { editing = EditTarget(id: e.uid, isNew: false) } label: { Label("Upraviť", systemImage: "pencil") }
                                Button(role: .destructive) { toDelete = e } label: { Label("Vymazať", systemImage: "trash") }
                            }
                    }
                }
            }
        }
        .padding(.top, 6)
    }
}

struct Row: View {
    let e: Entry
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text(e.tc).font(.system(size: 17, weight: .semibold, design: .monospaced)).foregroundColor(.tcGreen)
                Image(systemName: "pencil").font(.caption).foregroundColor(.secondary)
                Spacer()
                Text(e.label).font(.subheadline.bold()).foregroundColor(.tag)
            }
            Text(e.note.isEmpty ? "ťuknite pre poznámku" : e.note)
                .font(.body).foregroundColor(e.note.isEmpty ? .secondary : .primary).italic(e.note.isEmpty)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let s = status { Text(s).font(.caption2).foregroundColor(e.delivery == "pending" ? .orange : .secondary) }
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .background(Color.panel)
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(e.delivery == "pending" ? Color.orange : .clear, style: StrokeStyle(lineWidth: 1, dash: [4])))
    }
    private var status: String? {
        switch e.delivery {
        case "pending": return "⏳ čaká na odoslanie do Macu"
        case "wifi": return "📱 odoslané cez Wi‑Fi"
        case "internet": return "🌐 odoslané cez internet"
        default: return e.src == "phone" ? "📱 z iPhonu" : nil
        }
    }
}

struct BigButton: ButtonStyle {
    var color: Color
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundColor(.white)
            .background(color.brightness(configuration.isPressed ? 0.15 : 0))
            .clipShape(RoundedRectangle(cornerRadius: 14))
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
    }
}

// MARK: - Note editor

struct EditSheet: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    let target: EditTarget
    @State private var note = ""
    @State private var label = ""
    @State private var tcText = ""
    @State private var loaded = false
    @State private var askDelete = false
    struct Nudge { let step: Int; let title: String }
    static let nudges = [Nudge(step: -25, title: "−1 s"), Nudge(step: -1, title: "−1 fr"), Nudge(step: 1, title: "+1 fr"), Nudge(step: 25, title: "+1 s")]
    @FocusState private var focused: Bool

    var body: some View {
        NavigationView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(spacing: 6) {
                    TextField("HH:MM:SS:FF", text: $tcText)
                        .font(.system(size: 30, weight: .bold, design: .monospaced))
                        .foregroundColor(TC.parse(tcText) == nil ? .rec : .tcGreen)
                        .multilineTextAlignment(.center)
                        .keyboardType(.numbersAndPunctuation)
                        .autocorrectionDisabled()
                        .padding(.vertical, 6)
                        .background(Color.black)
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                    HStack(spacing: 6) {
                        ForEach(EditSheet.nudges, id: \.step) { item in
                            Button(item.title) { if let f = TC.parse(tcText) { tcText = TC.string(f + item.step) } }
                                .font(.subheadline.bold()).frame(maxWidth: .infinity, minHeight: 36)
                                .background(Color.panel2).foregroundColor(.white)
                                .clipShape(RoundedRectangle(cornerRadius: 9))
                        }
                    }
                }
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach([""] + store.labels, id: \.self) { l in
                            Button(l.isEmpty ? "bez štítka" : l) { label = l }
                                .font(.subheadline.bold())
                                .padding(.horizontal, 12).padding(.vertical, 8)
                                .background(label == l ? Color.tag : Color.panel2)
                                .foregroundColor(label == l ? .black : .white)
                                .clipShape(RoundedRectangle(cornerRadius: 10))
                        }
                    }
                }
                TextField("Poznámka…", text: $note, axis: .vertical)
                    .lineLimit(3...8)
                    .font(.title3)
                    .padding(12)
                    .background(Color.black.opacity(0.4))
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .focused($focused)
                    .submitLabel(.done)
                    .onSubmit(saveAndClose)
                Spacer()
                Button(role: .destructive) { askDelete = true } label: {
                    Label("Vymazať zápis", systemImage: "trash").frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered).tint(.red)
            }
            .padding()
            .background(Color.bg.ignoresSafeArea())
            .confirmationDialog("Vymazať tento zápis?", isPresented: $askDelete, titleVisibility: .visible) {
                Button("Vymazať", role: .destructive) { store.delete(uid: target.id); dismiss() }
            } message: { Text("Zápis sa vymaže aj na Macu.") }
            .navigationTitle(target.isNew ? "Nový zápis" : "Upraviť zápis")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Zavrieť") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Uložiť", action: saveAndClose).bold() }
            }
        }
        .onAppear {
            if !loaded, let e = store.entry(target.id) { note = e.note; label = e.label; tcText = e.tc; loaded = true }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { focused = true }
        }
    }

    private func saveAndClose() {
        let n = note.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let f = TC.parse(tcText) else { return }            // invalid timecode – stay open (field is red)
        let tc = TC.string(f)
        if let e = store.entry(target.id), n != e.note || label != e.label || tc != e.tc {
            store.edit(uid: target.id, note: n, label: label, tc: tc != e.tc ? tc : nil)
        }
        dismiss()
    }
}

extension String {
    func ifEmpty(_ s: String) -> String { isEmpty ? s : self }
}
