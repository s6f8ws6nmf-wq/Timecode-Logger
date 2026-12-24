import SwiftUI
import AVFoundation
import UIKit
import UniformTypeIdentifiers

@main
struct TCLoggerApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var store = Store()
    init() { GlassLook.bars() }
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            Group {
                MainView()
            }
            .id(store.lang)            // rebuild all texts when the language changes
            .environmentObject(store)
            .themed()
            .onOpenURL { RundownStore.shared.receive($0) }
        }
        .onChange(of: phase) { p in if p == .active { store.appBecameActive() } }
    }
}

// MARK: - Colours

extension Color {
    /// colour that follows the light / dark appearance (Nastavenia › Vzhľad: automaticky / svetlý / tmavý)
    static func dyn(light: (Double, Double, Double), dark: (Double, Double, Double)) -> Color {
        Color(UIColor { t in
            let c = t.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: c.0, green: c.1, blue: c.2, alpha: 1)
        })
    }
    static let tcBright = Color(red: 0.24, green: 1.0, blue: 0.54)                 // on black displays (always bright)
    static let tcGreen = dyn(light: (0.04, 0.56, 0.29), dark: (0.24, 1.0, 0.54))    // as text on the background
    static let tclAccent = Color(red: 44.0/255, green: 196.0/255, blue: 185.0/255)   // akcent (tyrkysová)
    static let onAccent = Color(red: 0.024, green: 0.196, blue: 0.184)             // text na akcente
    static let rec = Color(red: 1.0, green: 0.23, blue: 0.19)
    static let panel = dyn(light: (1, 1, 1), dark: (0.10, 0.11, 0.14))
    static let panel2 = dyn(light: (0.89, 0.91, 0.94), dark: (0.16, 0.19, 0.25))
    static let tagFill = Color(red: 1.0, green: 0.84, blue: 0.04)                   // yellow fill (selected label, slate border)
    static let tag = dyn(light: (0.60, 0.40, 0.0), dark: (1.0, 0.84, 0.04))         // as text on the background
    static let bg = dyn(light: (0.96, 0.965, 0.973), dark: (0.07, 0.075, 0.09))
}

/// Applies the chosen appearance (auto = follow the system)
struct ThemedModifier: ViewModifier {
    @AppStorage("tcl.theme") private var theme = "auto"
    func body(content: Content) -> some View {
        content.preferredColorScheme(theme == "light" ? .light : theme == "dark" ? .dark : nil).tint(Color.tclAccent)
    }
}
extension View { func themed() -> some View { modifier(ThemedModifier()) } }

// MARK: - Pairing

struct PairView: View {
    @EnvironmentObject var store: Store
    var onDone: (() -> Void)? = nil
    @State private var scanning = false
    @State private var pasted = ""
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text(LK("TC Logger")).font(.largeTitle.bold())
                Text(LK("Spoločník k aplikácii Timecode Logger na Macu. Zapisujte timecode a poznámky z iPhonu – na Wi‑Fi priamo, inak cez internet."))
                    .foregroundColor(.secondary)
                FoundMacsSection(finder: store.finder, onDone: onDone)
                Divider()
                CodePairSection(onDone: onDone)
                Divider()
                Text(LK("Alebo naskenujte QR kód:")).font(.footnote).foregroundColor(.secondary)
                VStack(alignment: .leading, spacing: 8) {
                    Label(LK("Na Macu kliknite na **iPhone**."), systemImage: "1.circle.fill")
                    Label(LK("Ťuknite nižšie a naskenujte QR kód."), systemImage: "2.circle.fill")
                    Label(LK("Pri prvom pripojení povoľte **Lokálnu sieť**."), systemImage: "3.circle.fill")
                }.font(.body)
                Button { scanning = true } label: {
                    Label(LK("Spárovať s Macom (QR kód)"), systemImage: "qrcode.viewfinder")
                        .font(.title3.bold()).frame(maxWidth: .infinity, minHeight: 60)
                }
                .buttonStyle(.borderedProminent).tint(Color.tclAccent)

                Divider()
                Text(LK("Alebo vložte odkaz z Macu – aj odkaz Zdieľať (funguje odkiaľkoľvek):")).font(.footnote).foregroundColor(.secondary)
                TextField(LK("http://… alebo https://….trycloudflare.com/m?t=…"), text: $pasted, axis: .vertical)
                    .textFieldStyle(.roundedBorder).autocorrectionDisabled().textInputAutocapitalization(.never)
                Button(LK("Pripojiť z odkazu")) { pair(pasted) }.disabled(pasted.isEmpty)
                    .onAppear { if let s = UIPasteboard.general.string, Connection.parse(s) != nil { pasted = s } }
                if let e = error { Text(e).foregroundColor(.orange).font(.footnote) }
            }
            .padding(22)
        }
        .background(GlassBackdrop())
        .sheet(isPresented: $scanning) {
            ScannerSheet { code in scanning = false; pair(code) }
        }
    }

    private func pair(_ text: String) {
        if store.add(text) { error = nil; onDone?() }
        else { error = L("Toto nie je QR kód ani odkaz z aplikácie Timecode Logger.") }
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
                    Text(LK("Povoľte fotoaparát v Nastaveniach → TC Logger.")).padding()
                } else {
                    QRScanner(onCode: onCode).ignoresSafeArea()
                    RoundedRectangle(cornerRadius: 20).stroke(Color.tcBright, lineWidth: 3).frame(width: 250, height: 250)
                }
            }
            .navigationTitle(LK("Naskenujte QR z Macu")).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(LK("Zrušiť")) { dismiss() } } }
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
    @State private var showConnections = false
    @State private var showProjects = false
    @State private var showSettings = false
    @State private var showCamTC = false
    @State private var order: [String] = []
    @State private var dragging: String?
    @State private var askSetTc = false
    @State private var setTcText = ""
    @State private var tcError: String?
    @State private var toDelete: Entry?
    @State private var shareURL: ShareItem?
    @State private var askName = false
    @State private var nameDraft = ""
    @State private var showSlateSetup = false
    @State private var showSlateRun = false
    @State private var showAbout = false
    @State private var showRundownPick = false
    @State private var showCloud = false
    @ObservedObject private var rdStore = RundownStore.shared
    @State private var slateLogged: SlateLogged?

    private let cols = Array(repeating: GridItem(.flexible(), spacing: 6), count: 4)

    private var mainStack: some View {
        VStack(spacing: 10) {
            header
            UpdateBanner()
            tcBox
            HStack(spacing: 8) {
                Button {
                    let uid = store.log(label: "")
                    editing = EditTarget(id: uid, isNew: true)
                } label: {
                    Text(LK("ZAPÍSAŤ TC")).font(.system(size: 26, weight: .heavy)).frame(maxWidth: .infinity, minHeight: 74)
                }
                .buttonStyle(BigButton(color: .rec))
                Button {
                    let s = SlateSettings.load()
                    if s.logRightAway {                       // KLAPKA into the log now (TC of the tap), cameras afterwards
                        let tc = TC.string(store.currentFrames())
                        let uid = store.log(label: L("KLAPKA"), note: s.noteApprox, tc: tc)
                        slateLogged = SlateLogged(id: uid, tc: tc)
                    } else { showSlateSetup = true }
                } label: {
                    Image(systemName: "movieclapper").font(.system(size: 34, weight: .medium))
                        .foregroundColor(.black).frame(width: 74, height: 74)
                        .background(Color(white: 0.95)).clipShape(RoundedRectangle(cornerRadius: 14))
                }
                .accessibilityLabel(LK("Klapka"))
            }

            quickGrid

            SceneBar()
            LocalSceneBar()

            list
        }
        .padding(.horizontal, 12)
        .background(GlassBackdrop())
        .overlay(alignment: .bottom) { undoBanner }
    }

    private var withSheets: some View {
        mainStack
        .sheet(item: $editing) { t in EditSheet(target: t).environmentObject(store) }
        .sheet(isPresented: $showConnections) { ConnectionsView().environmentObject(store) }
        .sheet(isPresented: $showProjects) { ProjectsView().environmentObject(store) }
        .sheet(isPresented: $showSettings) { SettingsView(onOpen: openFromSettings).environmentObject(store) }
        .sheet(isPresented: $showAbout) { AboutView() }
        .sheet(isPresented: $showCloud) {
            CloudBrowserView { title, data, path in
                let n = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any]).map { ($0["days"] as? [[String: Any]] ?? []).reduce(0) { $0 + (($1["blocks"] as? [Any]) ?? []).count } } ?? 0
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { rdStore.incoming = RIncoming(title: title, data: data, scenes: n, cloud: path) }
            }
        }
        .sheet(isPresented: $showRundownPick) {
            RundownPickerView { url in
                showRundownPick = false
                if let c = store.curIdx() { _ = rdStore.attach(url: url, seqId: store.libs[c.0].sequences[c.1].id) }
            }
        }
        .confirmationDialog(rdStore.incoming.map { L("Scenár z Rundown Companion") + ": " + $0.title } ?? "", isPresented: Binding(get: { rdStore.incoming != nil }, set: { if !$0 { rdStore.incoming = nil } }), titleVisibility: .visible, presenting: rdStore.incoming) { i in
            if let c = store.curIdx() {
                let q = store.libs[c.0].sequences[c.1]
                Button(L("Pripojiť k sekvencii") + " " + q.name) { attachIncoming(i, libId: store.libs[c.0].id, seq: q) }
            }
            Button(LK("Nová sekvencia s názvom scenára")) { acceptAsNew(i) }
            Button(LK("Zrušiť"), role: .cancel) { rdStore.incoming = nil }
        } message: { i in Text(L("Počet scén") + ": \(i.scenes)") }
        .alert(LK("Scenár"), isPresented: Binding(get: { !rdStore.message.isEmpty && rdStore.incoming == nil && store.curIdx().map({ rdStore.link(store.libs[$0.0].sequences[$0.1].id) == nil }) ?? true }, set: { if !$0 { rdStore.message = "" } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(rdStore.message) }
        .fullScreenCover(isPresented: $showCamTC) { CameraTCView().environmentObject(store) }
        .sheet(isPresented: $showSlateSetup) { SlateSetupView { showSlateRun = true }.environmentObject(store) }
        .sheet(item: $slateLogged) { l in SlateSetupView(logged: l).environmentObject(store) }
        .fullScreenCover(isPresented: $showSlateRun) { SlateRunView().environmentObject(store).preferredColorScheme(.dark) }
        .sheet(item: $shareURL) { item in ShareSheet(items: [item.url]) }
    }

    var body: some View {
        withSheets
        .alert(LK("Nastaviť TC"), isPresented: $askSetTc) {
            TextField("HH:MM:SS:FF", text: $setTcText).keyboardType(.numbersAndPunctuation)
            Button(LK("Nastaviť")) {
                if let f = TC.parse(setTcText) { tcAction { await store.sendTC(frames: f) } } else { tcError = L("Neplatný timecode.") }
            }
            Button(LK("Zrušiť"), role: .cancel) {}
        } message: { Text(LK("Timecode, ktorý má byť práve teraz – nastaví sa na Macu a všetkých zariadeniach.")) }
        .alert(LK("Timecode"), isPresented: Binding(get: { tcError != nil }, set: { if !$0 { tcError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(tcError ?? "") }
        .alert(LK("Vaše meno"), isPresented: $askName) {
            TextField(LK("napr. Peter"), text: $nameDraft)
            Button(LK("Uložiť")) { store.myName = nameDraft.trimmingCharacters(in: .whitespaces) }
            Button(LK("Zrušiť"), role: .cancel) {}
        } message: { Text(LK("Uvidia ho ostatní pri vašich zápisoch.")) }
        .confirmationDialog(toDelete.map { L("Vymazať zápis") + " \($0.tc)?" } ?? "", isPresented: Binding(get: { toDelete != nil }, set: { if !$0 { toDelete = nil } }), titleVisibility: .visible) {
            Button(LK("Vymazať"), role: .destructive) { if let e = toDelete { store.delete(uid: e.uid) }; toDelete = nil }
        } message: { Text(LK("Zápis sa vymaže aj na Macu.")) }
    }

    /// scenario from Rundown Companion → new sequence in the open iPhone library (or in the first one / a new library)
    private func acceptAsNew(_ i: RIncoming) {
        let libId: String, seqId: String, dayId: String
        if let l = store.localLib ?? store.libs.first {
            guard let n = store.addLocalSeq(libId: l.id, name: i.title, date: Date()) else { return }
            libId = l.id; seqId = n.0; dayId = n.1
        } else {
            libId = store.createLocalLib(name: L("Moja knižnica"), seqName: i.title, date: Date())
            guard let q = store.libs.first(where: { $0.id == libId })?.sequences.first, let d = q.days.first else { return }
            seqId = q.id; dayId = d.id
        }
        store.openLocal(libId: libId, seq: seqId, day: dayId)
        if let q = store.libs.first(where: { $0.id == libId })?.sequences.first(where: { $0.id == seqId }) { attachIncoming(i, libId: libId, seq: q) }
    }

    /// stores the scenario, creates the iPhone days from its production days and opens the right one
    private func attachIncoming(_ i: RIncoming, libId: String, seq q: LSeq) {
        rdStore.accept(i, seq: q)
        rdStore.syncDays(store: store, libId: libId, seqId: q.id)
        if let nq = store.libs.first(where: { $0.id == libId })?.sequences.first(where: { $0.id == q.id }), let d = rdStore.startDay(seqId: q.id, seq: nq) {
            store.openLocal(libId: libId, seq: q.id, day: d)
        }
    }

    // after a delete: "Vrátiť" brings the entry back (10 s; also in the … menu)
    @ViewBuilder private var undoBanner: some View {
        if let shown = store.undoShownAt, let e = store.undoStack.last {
            HStack(spacing: 12) {
                Image(systemName: "trash").foregroundColor(.secondary)
                Text(L("Vymazaný zápis") + " " + e.tc).font(.subheadline.weight(.semibold)).lineLimit(1)
                Spacer(minLength: 4)
                Button { store.undoDelete() } label: {
                    Label(LK("Vrátiť"), systemImage: "arrow.uturn.backward").font(.headline)
                        .padding(.horizontal, 14).padding(.vertical, 9)
                        .background(Color.tclAccent).foregroundColor(Color.onAccent).clipShape(Capsule())
                }
            }
            .padding(.leading, 16).padding(.trailing, 8).padding(.vertical, 8)
            .glass(16)
            .shadow(color: .black.opacity(0.5), radius: 12)
            .padding(.horizontal, 12).padding(.bottom, 10)
            .transition(.move(edge: .bottom).combined(with: .opacity))
            .task(id: shown) {
                try? await Task.sleep(nanoseconds: 10_000_000_000)
                if store.undoShownAt == shown { withAnimation { store.undoShownAt = nil } }
            }
        }
    }

    // top bar like Rundown Companion: sequence over day on the left, three icons on the right (no big "…" menu)
    private var header: some View {
        VStack(spacing: 6) {
            HStack(spacing: 8) {
                Button { showProjects = true } label: {
                    HStack(spacing: 6) {
                        VStack(alignment: .leading, spacing: 1) {
                            if !store.sequence.isEmpty {
                                Text(store.sequence).font(.system(size: 10.5, weight: .bold)).tracking(0.8).textCase(.uppercase)
                                    .foregroundColor(Color.tclAccent).lineLimit(1)
                            }
                            Text(([store.day].filter { !$0.isEmpty }.joined() + (store.date.isEmpty ? "" : " · " + Fmt.short(store.date))).ifEmpty(store.sequence.isEmpty ? (store.active?.name ?? "TC Logger") : ""))
                                .font(.system(size: 16, weight: .semibold)).lineLimit(1)
                        }
                        Image(systemName: "chevron.down").font(.caption2.bold()).foregroundColor(.secondary)
                    }.foregroundColor(.primary)
                }
                Spacer(minLength: 4)
                iconButton("books.vertical", label: L("Knižnica (sekvencie a dni)…")) { showProjects = true }
                Menu {
                    Picker(LK("Čo exportovať"), selection: $store.exportFilter) {
                        Text(LK("Všetko")).tag("all"); Text(LK("Iba klapky")).tag("slates"); Text(LK("Iba logy bez klapiek")).tag("logs")
                    }
                    Button(LK("Poznámky (TXT)")) { share("txt") }
                    Button(LK("Avid markery (TXT)")) { share("avid") }
                    Button(LK("Tabuľka (CSV / Excel)")) { share("csv") }
                    Button(LK("Adobe Premiere Pro (XML)")) { share("premiere") }
                    Button(LK("DaVinci Resolve (EDL)")) { share("resolve") }
                } label: { iconShape("square.and.arrow.up") }
                iconButton(Self.settingsSymbol, label: L("Nastavenia (meno, jazyk)…")) { showSettings = true }
            }
            HStack(spacing: 6) {
                if store.isLocal {
                    pill(L("iPhone"), on: true, icon: "iphone")
                    if store.localLib?.link != nil { pill("Mac", on: store.lanOnline || store.relayOnline, icon: store.lanOnline ? "wifi" : "globe") }
                } else if store.active?.isLink == true {
                    pill("Online", on: store.lanOnline, icon: "globe")
                } else {
                    pill("Wi‑Fi", on: store.lanOnline, icon: "wifi")
                    pill("Internet", on: store.relayOnline, icon: "globe")
                }
                Spacer()
            }
        }
        .padding(.top, 4)
    }

    private func iconShape(_ name: String) -> some View {
        Image(systemName: name).font(.system(size: 15, weight: .medium)).foregroundColor(.primary)
            .frame(width: 36, height: 36)
            .glass(10)
    }
    /// ikona Nastavení – tri posuvníky (ako v paneli Živý prepis na Macu)
    private static var settingsSymbol: String { "slider.horizontal.3" }
    private func iconButton(_ name: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { iconShape(name) }.accessibilityLabel(label)
    }

    /// things from Settings that open their own screen (the Settings sheet closes first)
    private func openFromSettings(_ what: String) {
        showSettings = false
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) {
            switch what {
            case "connections": showConnections = true
            case "camtc": showCamTC = true
            case "rundown": showRundownPick = true
            case "cloud": showCloud = true
            case "about": showAbout = true
            case "clear": store.clearHistory()
            case "undo": store.undoDelete()
            default: break
            }
        }
    }

    private func share(_ kind: String) {
        if let u = store.exportFile(kind) { shareURL = ShareItem(url: u) } else { tcError = L("Žiadne zápisy na export.") }
    }

    private func pill(_ t: String, on: Bool, icon: String) -> some View {
        HStack(spacing: 3) { Image(systemName: icon); Text(t) }
            .font(.caption2.bold())
            .padding(.horizontal, 7).padding(.vertical, 4)
            .background((on ? Color.green : Color.gray).opacity(0.18))
            .foregroundColor(on ? .green : .gray)
            .clipShape(Capsule())
            .overlay(Capsule().stroke(Color.primary.opacity(0.1)))
    }

    // quick buttons: tap = log with the label; hold and drag = change the order (sent to the Mac → everywhere)
    private var shownLabels: [String] { order.isEmpty ? store.labels : order }
    private var quickGrid: some View {
        LazyVGrid(columns: cols, spacing: 6) {
            ForEach(shownLabels, id: \.self) { l in
                QuickButton(label: l, dimmed: dragging == l) {
                    let uid = store.log(label: l)
                    editing = EditTarget(id: uid, isNew: true)
                }
                .onDrag {
                    if order.isEmpty { order = store.labels }
                    dragging = l
                    return NSItemProvider(object: l as NSString)
                }
                .onDrop(of: [UTType.text], delegate: LabelDropDelegate(item: l, items: $order, dragging: $dragging, onDone: saveOrder))
            }
        }
    }
    private func saveOrder() {
        let newOrder = order
        guard !newOrder.isEmpty, newOrder != store.labels else { order = []; return }
        store.labels = newOrder
        order = []
        Task {
            if let err = await store.sendLabels(newOrder) { tcError = err }
        }
    }

    private var tcBox: some View {
        Menu {
            Button { setTcText = TC.string(store.currentFrames()); askSetTc = true } label: { Label(LK("Nastaviť TC…"), systemImage: "scope") }
            Button { tcAction { await store.sendTimeOfDay() } } label: { Label(LK("Čas dňa"), systemImage: "clock") }
            Button { tcAction { await store.sendTC(frames: 0) } } label: { Label(LK("Od nuly"), systemImage: "arrow.counterclockwise") }
            Menu {
                ForEach(TCNudge.all, id: \.title) { n in
                    Button(n.title) { tcAction { await store.sendTC(frames: store.currentFrames() + n.frames) } }
                }
            } label: { Label(LK("Posunúť timecode"), systemImage: "plusminus") }
            Button { showCamTC = true } label: { Label(LK("TC z kamery…"), systemImage: "camera.viewfinder") }
        } label: { tcDisplay }
    }
    private func tcAction(_ f: @escaping () async -> String?) {
        Task { if let err = await f() { tcError = err } else { UINotificationFeedbackGenerator().notificationOccurred(.success) } }
    }

    private var tcDisplay: some View {
        VStack(spacing: 0) {
            Text(TC.label + " · " + Ltail(store.syncText)).font(.caption2).foregroundColor(.white.opacity(0.62)).textCase(.uppercase).lineLimit(1)
            TimelineView(.periodic(from: .now, by: 0.02)) { _ in
                Text(TC.string(store.currentFrames()))
                    .font(.system(size: 40, weight: .bold, design: .monospaced))
                    .minimumScaleFactor(0.4).lineLimit(1)
                    .foregroundColor(.tcBright)
                    .shadow(color: .tcBright.opacity(0.35), radius: 10)
            }
        }
        .padding(.vertical, 8).padding(.horizontal, 10)
        .frame(maxWidth: .infinity)
        .background(ZStack { Rectangle().fill(.ultraThinMaterial); Color.black.opacity(0.78) }.environment(\.colorScheme, .dark))      // displej TC ostáva tmavý – čitateľný aj na slnku
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Color.white.opacity(0.16)))
        .overlay(alignment: .topTrailing) { Image(systemName: "slider.horizontal.3").font(.caption).foregroundColor(.white.opacity(0.62)).padding(8) }
    }

    private var list: some View {
        let items = store.allEntries
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(LK("ZÁPISY")).font(.caption.bold()).foregroundColor(.secondary)
                Spacer()
                if !store.queue.isEmpty {
                    Label(L("čaká na odoslanie:") + " \(store.queue.count)", systemImage: "clock").font(.caption.bold()).foregroundColor(.orange)
                } else {
                    Text(LK("\(items.count)")).font(.caption).foregroundColor(.secondary)
                }
            }
            // swipe left = delete, swipe right = edit, long press = menu (edit / delete)
            List {
                if items.isEmpty {
                    Text(LK("Zatiaľ žiadne zápisy. Ťuknite na ZAPÍSAŤ TC alebo na tlačidlo kamery."))
                        .font(.footnote).foregroundColor(.secondary).multilineTextAlignment(.center).padding(24)
                        .frame(maxWidth: .infinity)
                        .listRowBackground(Color.clear).listRowSeparator(.hidden)
                }
                ForEach(Array(items.prefix(400))) { e in
                    EntryListRow(e: e, onEdit: { editing = EditTarget(id: e.uid, isNew: false) }, onDelete: { store.delete(uid: e.uid) }, onAskDelete: { toDelete = e })
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .environment(\.defaultMinListRowHeight, 10)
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
                if e.flag == true { Image(systemName: "flag.fill").font(.caption).foregroundColor(.red) }
                if let c = e.crew, !c.isEmpty { Text(c).font(.caption.bold()).padding(.horizontal, 7).padding(.vertical, 1).background(Color.crew(c)).foregroundColor(.black).clipShape(Capsule()) }
                Spacer()
                if e.isSlate { Image(systemName: "movieclapper.fill").foregroundColor(.tag) }
                Text(e.label).font(e.isSlate ? .headline.weight(.black) : .subheadline.bold()).foregroundColor(.tag)
            }
            Text(e.note.isEmpty ? L("ťuknite pre poznámku") : (e.isSlate ? e.note.uppercased() : e.note))
                .font(e.isSlate ? .body.weight(.heavy) : (e.flag == true ? .body.bold() : .body)).foregroundColor(e.note.isEmpty ? .secondary : (e.flag == true ? .red : .primary)).italic(e.note.isEmpty)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let s = status { Label(L(s.1), systemImage: s.0).font(.caption2).foregroundColor(e.delivery == "pending" ? .orange : .secondary) }
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .glass(14, tint: e.isSlate ? Color.tag.opacity(0.16) : (e.flag == true ? Color.red.opacity(0.14) : .clear))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(e.isSlate ? Color.tagFill : .clear, lineWidth: 2))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(e.delivery == "pending" ? Color.orange : .clear, style: StrokeStyle(lineWidth: 1, dash: [4])))
    }
    private var status: (String, String)? {
        switch e.delivery {
        case "pending": return ("clock", "čaká na odoslanie do Macu")
        case "wifi": return ("wifi", "odoslané cez Wi‑Fi")
        case "internet": return ("globe", "odoslané cez internet")
        default: return e.ctx == "local" ? nil : e.src == "phone" ? ("iphone", (e.by ?? "").isEmpty ? "z telefónu" : e.by!) : nil      // shown through L()
        }
    }
}

struct BigButton: ButtonStyle {
    var color: Color
    var textColor: Color = .white
    var clear = false            // bezfarebné sklo (rýchle tlačidlá)
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundColor(textColor)
            .glass(16, tint: clear ? Color.primary.opacity(configuration.isPressed ? 0.12 : 0) : color.opacity(configuration.isPressed ? 0.7 : 0.88))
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
    @State private var flagOn = false
    @State private var tcText = ""
    @State private var loaded = false
    @State private var askDelete = false
    struct Nudge { let step: Int; let secs: Bool; let title: String }
    static let nudges = [Nudge(step: -1, secs: true, title: "−1 s"), Nudge(step: -1, secs: false, title: "−1 fr"), Nudge(step: 1, secs: false, title: "+1 fr"), Nudge(step: 1, secs: true, title: "+1 s")]
    static let nudges2 = [Nudge(step: -3600, secs: true, title: "−1 h"), Nudge(step: -60, secs: true, title: "−1 min"), Nudge(step: 60, secs: true, title: "+1 min"), Nudge(step: 3600, secs: true, title: "+1 h")]
    @FocusState private var focused: Bool

    var body: some View {
        NavigationView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(spacing: 6) {
                    TextField(LK("HH:MM:SS:FF"), text: $tcText)
                        .font(.system(size: 30, weight: .bold, design: .monospaced))
                        .foregroundColor(TC.parse(tcText) == nil ? .rec : .tcBright)
                        .multilineTextAlignment(.center)
                        .keyboardType(.numbersAndPunctuation)
                        .autocorrectionDisabled()
                        .padding(.vertical, 6)
                        .background(Color.black)
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                    HStack(spacing: 6) {
                        ForEach(EditSheet.nudges, id: \.title) { item in
                            Button(item.title) { nudge(item) }
                                .font(.subheadline.bold()).frame(maxWidth: .infinity, minHeight: 36)
                                .foregroundColor(.primary).glass(10)
                        }
                    }
                    HStack(spacing: 6) {
                        ForEach(EditSheet.nudges2, id: \.title) { item in
                            Button(item.title) { nudge(item) }
                                .font(.subheadline.bold()).frame(maxWidth: .infinity, minHeight: 32)
                                .foregroundColor(.primary).glass(10)
                        }
                    }
                }
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach([""] + store.labels, id: \.self) { l in
                            Button(l.isEmpty ? L("bez štítka") : l) { label = l }
                                .font(.subheadline.bold())
                                .padding(.horizontal, 12).padding(.vertical, 8)
                                .foregroundColor(label == l ? .black : .primary).glass(11, tint: label == l ? Color.tagFill : .clear)
                        }
                    }
                }
                Toggle(isOn: $flagOn) { Label(LK("Vlajočko – červená poznámka v PDF"), systemImage: "flag.fill").foregroundColor(flagOn ? .red : .primary) }
                    .tint(.red)
                TextField(LK("Poznámka…"), text: $note, axis: .vertical)
                    .lineLimit(3...8)
                    .font(.title3)
                    .padding(12)
                    .glass(14)
                    .focused($focused)
                    .submitLabel(.done)
                    .onSubmit(saveAndClose)
                Spacer()
                Button(role: .destructive) { askDelete = true } label: {
                    Label(LK("Vymazať zápis"), systemImage: "trash").frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered).tint(.red)
            }
            .padding()
            .background(GlassBackdrop())
            .confirmationDialog(LK("Vymazať tento zápis?"), isPresented: $askDelete, titleVisibility: .visible) {
                Button(LK("Vymazať"), role: .destructive) { store.delete(uid: target.id); dismiss() }
            } message: { Text(LK("Zápis sa vymaže aj na Macu.")) }
            .navigationTitle(L(target.isNew ? "Nový zápis" : "Upraviť zápis"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(LK("Zavrieť")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button(LK("Uložiť"), action: saveAndClose).bold() }
            }
        }
        .onAppear {
            if !loaded, let e = store.entry(target.id) { note = e.note; label = e.label; tcText = e.tc; flagOn = e.flag == true; loaded = true }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { focused = true }
        }
    }

    private func nudge(_ item: Nudge) {
        guard let f = TC.parse(tcText) else { return }
        tcText = TC.string(f + (item.secs ? item.step * TC.fps : item.step))
    }

    private func saveAndClose() {
        let n = note.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let f = TC.parse(tcText) else { return }            // invalid timecode – stay open (field is red)
        let tc = TC.string(f)
        if let e = store.entry(target.id), n != e.note || label != e.label || tc != e.tc || flagOn != (e.flag == true) {
            store.edit(uid: target.id, note: n, label: label, tc: tc != e.tc ? tc : nil, flag: flagOn != (e.flag == true) ? flagOn : nil)
        }
        dismiss()
    }
}

extension String {
    func ifEmpty(_ s: String) -> String { isEmpty ? s : self }
}


// MARK: - Export (iOS share sheet: AirDrop, Mail, Files, WhatsApp…)

struct ShareItem: Identifiable { let url: URL; var id: String { url.path } }
struct ShareItems: Identifiable { let urls: [URL]; var id: String { urls.map { $0.path }.joined(separator: "|") } }

struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: items, applicationActivities: nil) }
    func updateUIViewController(_ vc: UIActivityViewController, context: Context) {}
}

// MARK: - Connections (several Macs / projects / share links)

struct ConnectionsView: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    @State private var adding = false

    var body: some View {
        NavigationView {
            GlassList {
                Section(footer: Text(LK("Ťuknutím prepnete. Potiahnutím doľava odstránite. Zápisy sa ukladajú zvlášť pre každý projekt."))) {
                    ForEach(store.connections) { c in
                        Button {
                            store.switchTo(c.id); dismiss()
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(c.project.isEmpty ? c.name : c.project).font(.body.bold()).foregroundColor(.primary)
                                    Label(L(c.isLink ? "odkaz · funguje odkiaľkoľvek" : "Mac · Wi‑Fi aj internet"), systemImage: c.isLink ? "globe" : "laptopcomputer").font(.caption).foregroundColor(.secondary)
                                }
                                Spacer()
                                if c.id == store.activeId { Image(systemName: "checkmark.circle.fill").foregroundColor(.green) }
                            }
                        }
                    }
                    .onDelete { idx in idx.map { store.connections[$0].id }.forEach { store.remove($0) } }
                }
                Section {
                    Button { adding = true } label: { Label(LK("Pridať – QR kód alebo odkaz"), systemImage: "plus.circle.fill") }
                }
            }
            .navigationTitle(LK("Pripojenia"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(LK("Hotovo")) { dismiss() } } }
            .sheet(isPresented: $adding) { PairView(onDone: { adding = false; dismiss() }).environmentObject(store) }
        }
        .themed()
    }
}

// MARK: - Settings (name, language, screen)

struct SettingsView: View {
    @EnvironmentObject var store: Store
    var onOpen: (String) -> Void = { _ in }
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var lang = "sk"
    @AppStorage("tcl.theme") private var theme = "auto"
    @State private var slateMode = SlateSettings.load().mode ?? "slate"
    @State private var fps = "25"
    @State private var fpsError: String?
    @State private var saving = false

    var body: some View {
        NavigationView {
            GlassForm {
                Section(footer: Text(LK("Vaše meno uvidia ostatní pri vašich zápisoch."))) {
                    TextField(LK("Meno"), text: $name).textInputAutocapitalization(.words)
                }
                Section {
                    Picker(LK("Jazyk"), selection: $lang) {
                        Text("Slovenčina").tag("sk")
                        Text("English").tag("en")
                        Text("Magyar").tag("hu")
                        Text("Polski").tag("pl")
                        Text("Deutsch").tag("de")
                        Text("Čeština").tag("cs")
                    }
                    Picker(LK("Vzhľad"), selection: $theme) {
                        Text(LK("Automaticky (podľa systému)")).tag("auto")
                        Text(LK("Svetlý")).tag("light")
                        Text(LK("Tmavý")).tag("dark")
                    }
                    Toggle(LK("Obrazovka nezhasína"), isOn: $store.keepAwake)
                }
                Section(header: Text(LK("Tlačidlo klapky")), footer: Text(LK("Digitálna klapka pípne 3× a blikne (so SYNC). Druhá možnosť hneď zapíše KLAPKA do logu, potom doplníte kamery, take a podľa potreby „Približná klapka – bez syncu“."))) {
                    Picker(LK("Tlačidlo klapky"), selection: $slateMode) {
                        Text(LK("Digitálna – so SYNC")).tag("slate")
                        Text(LK("Hneď zapísať do logu")).tag("log")
                    }
                    .pickerStyle(.segmented)
                }
                Section(header: Text(LK("Snímková frekvencia")),
                        footer: Text(LK(store.isLocal
                            ? "Platí pre celú knižnicu v iPhone (prepojená knižnica ju pošle aj do Macu). Zápisy si ponechajú svoje timecody. Rovnakú frekvenciu nastavte aj na kamerách a Tentacle."
                            : "Zmení frekvenciu knižnice otvorenej na Macu – platí pre Mac aj všetky telefóny. Zápisy si ponechajú svoje timecody. Rovnakú frekvenciu nastavte aj na kamerách a Tentacle."))) {
                    Picker(LK("Timecode"), selection: $fps) {
                        ForEach(TC.rateOrder, id: \.self) { id in Text(TC.pickerLabel(id)).tag(id) }
                    }
                    if let e = fpsError { Text(e).font(.footnote).foregroundColor(.orange) }
                }
                Section(header: Text(LK("Prepojenie"))) {
                    Button { onOpen("connections") } label: { Label(LK("Pripojenia…"), systemImage: "link") }
                    Button { onOpen("camtc") } label: { Label(LK("TC z kamery (pre celý projekt)…"), systemImage: "camera.viewfinder") }
                    if store.isLocal { Button { onOpen("rundown") } label: { Label(LK("Scenár (.rundown)…"), systemImage: "doc.text") } }
                    if store.isLocal { Button { onOpen("cloud") } label: { Label(LK("Scenár z cloudu (Rundown Companion)…"), systemImage: "cloud") } }
                }
                Section(header: Text(LK("Export"))) {
                    Picker(LK("Čo exportovať"), selection: $store.exportFilter) {
                        Text(LK("Všetko")).tag("all"); Text(LK("Iba klapky")).tag("slates"); Text(LK("Iba logy bez klapiek")).tag("logs")
                    }
                    if !store.undoStack.isEmpty {
                        Button { onOpen("undo") } label: { Label(L("Vrátiť vymazaný zápis") + " (\(store.undoStack.last!.tc))", systemImage: "arrow.uturn.backward") }
                    }
                    Button(role: .destructive) { onOpen("clear") } label: { Label(LK("Vymazať odoslané zo zoznamu"), systemImage: "trash") }
                }
                UpdateSection()
                Section {
                    Button { onOpen("about") } label: { Label(LK("O aplikácii"), systemImage: "info.circle") }
                }
            }
            .navigationTitle(LK("Nastavenia"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(LK("Zrušiť")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else {
                        Button(LK("Uložiť")) { Task { await save() } }.bold()
                    }
                }
            }
            .onAppear { name = store.myName; lang = store.lang; fps = store.fpsId.isEmpty ? "25" : store.fpsId }
        }
        .themed()
    }

    private func save() async {
        store.myName = name.trimmingCharacters(in: .whitespaces)
        var sl = SlateSettings.load(); sl.mode = slateMode; sl.save()
        if fps != store.fpsId {
            saving = true
            let err = await store.setFps(fps)
            saving = false
            if let e = err { fpsError = e; return }
        }
        store.lang = lang
        dismiss()
    }
}


// one entry in the list with swipe actions
struct EntryListRow: View {
    let e: Entry
    let onEdit: () -> Void
    let onDelete: () -> Void
    let onAskDelete: () -> Void

    var body: some View {
        Button(action: onEdit) { Row(e: e) }
            .buttonStyle(.plain)
            .listRowInsets(EdgeInsets(top: 3, leading: 0, bottom: 3, trailing: 0))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
            .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                Button(role: .destructive, action: onDelete) { Label(LK("Vymazať"), systemImage: "trash") }
            }
            .swipeActions(edge: .leading, allowsFullSwipe: true) {
                Button(action: onEdit) { Label(LK("Upraviť"), systemImage: "pencil") }.tint(Color.tclAccent)
            }
            .contextMenu {
                Button(action: onEdit) { Label(LK("Upraviť"), systemImage: "pencil") }
                Button(role: .destructive, action: onAskDelete) { Label(LK("Vymazať"), systemImage: "trash") }
            }
    }
}


// MARK: - Quick buttons (drag to reorder) and TC nudges

struct QuickButton: View {
    let label: String
    let dimmed: Bool
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Text(label).font(.system(size: 14, weight: .bold)).lineLimit(1).minimumScaleFactor(0.6)
                .frame(maxWidth: .infinity, minHeight: 38)
        }
        .buttonStyle(BigButton(color: .panel2, textColor: .primary, clear: true))
        .opacity(dimmed ? 0.35 : 1)
    }
}

struct LabelDropDelegate: DropDelegate {
    let item: String
    @Binding var items: [String]
    @Binding var dragging: String?
    let onDone: () -> Void

    func dropEntered(info: DropInfo) {
        guard let d = dragging, d != item, let from = items.firstIndex(of: d), let to = items.firstIndex(of: item) else { return }
        withAnimation(.easeInOut(duration: 0.15)) {
            items.move(fromOffsets: IndexSet(integer: from), toOffset: to > from ? to + 1 : to)
        }
    }
    func dropUpdated(info: DropInfo) -> DropProposal? { DropProposal(operation: .move) }
    func performDrop(info: DropInfo) -> Bool {
        dragging = nil
        onDone()
        return true
    }
}

struct TCNudge {
    let title: String
    let frames: Int
    static var all: [TCNudge] {
        [TCNudge(title: "+1 fr", frames: 1), TCNudge(title: "−1 fr", frames: -1),
         TCNudge(title: "+1 s", frames: TC.fps), TCNudge(title: "−1 s", frames: -TC.fps),
         TCNudge(title: "+1 min", frames: 60 * TC.fps), TCNudge(title: "−1 min", frames: -60 * TC.fps),
         TCNudge(title: "+1 h", frames: 3600 * TC.fps), TCNudge(title: "−1 h", frames: -3600 * TC.fps)]
    }
}


extension Color {
    /// farba štábu A–D (rovnaká ako v Rundown Companion)
    static func crew(_ id: String) -> Color {
        switch id {
        case "A": return Color(red: 0.647, green: 0.831, blue: 0.890)
        case "B": return Color(red: 0.976, green: 0.788, blue: 0.643)
        case "C": return Color(red: 0.776, green: 0.886, blue: 0.690)
        default: return Color(red: 0.890, green: 0.788, blue: 0.941)
        }
    }
}
