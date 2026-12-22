import SwiftUI
import UIKit
import AVFoundation
import MediaPlayer
import QuartzCore

// MARK: - Digital slate (klapka)
// Setup: sound takes A / B (auto +1 after each slate) and the cameras on set.
// Run (landscape): 3× one-frame white flash + one-frame 1000 Hz beep on whole timecode seconds, then the clap:
// white screen with the frozen timecode, takes and cameras for 2 s, clap sound, a "KLAPKA" log entry.

struct SlateCam: Codable, Equatable, Identifiable {
    var id = UUID().uuidString
    var name: String
    var on: Bool
}

struct SlateSettings: Codable, Equatable {
    var aOn = true
    var aTake = 1
    var bOn = false
    var bTake = 1
    var auto = true
    /// read out the ticked cameras / takes before the beeps (default on)
    var say: Bool?
    var sayOn: Bool { say ?? true }
    var cams: [SlateCam] = ["A", "B", "C", "D"].map { SlateCam(name: $0, on: true) }
    /// "slate" = set up, then the digital slate · "log" = write KLAPKA right away, then tick cameras / takes
    var mode: String?
    var logRightAway: Bool { mode == "log" }
    mutating func bumpTakes() { if auto { if aOn { aTake += 1 }; if bOn { bTake += 1 } } }

    static func load() -> SlateSettings {
        guard let d = UserDefaults.standard.data(forKey: "tcl.slate"),
              var s = try? JSONDecoder().decode(SlateSettings.self, from: d) else { return SlateSettings() }
        while s.cams.count < 4 { s.cams.append(SlateCam(name: String(UnicodeScalar(65 + s.cams.count)!), on: false)) }
        return s
    }
    func save() { if let d = try? JSONEncoder().encode(self) { UserDefaults.standard.set(d, forKey: "tcl.slate") } }

    var soundLine: [String] {
        var r: [String] = []
        if aOn { r.append(L("ZVUK A") + " \(aTake)") }
        if bOn { r.append(L("ZVUK B") + " \(bTake)") }
        return r
    }
    var camsOn: [String] { cams.filter { $0.on }.map { $0.name } }
    /// what the voice says: „Kamera A, B, C. Zvuk A, 7. Zvuk B, 4.“
    var announceText: String {
        var p: [String] = []
        let cs = camsOn.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if !cs.isEmpty { p.append(L("Kamera") + " " + cs.joined(separator: ", ")) }
        if aOn { p.append(L("Zvuk A") + ", \(aTake)") }
        if bOn { p.append(L("Zvuk B") + ", \(bTake)") }
        return p.joined(separator: ". ")
    }
    var note: String { noteText(approx: false) }
    /// logged by hand (no beeps / flashes) → approximate, the log says so
    var noteApprox: String { noteText(approx: true) }
    func noteText(approx: Bool) -> String {
        var p: [String] = []
        if aOn { p.append(L("Zvuk A") + ": take \(aTake)") }
        if bOn { p.append(L("Zvuk B") + ": take \(bTake)") }
        if !camsOn.isEmpty { p.append(L("Kamery") + ": " + camsOn.joined(separator: ", ")) }
        if approx { p.append(L("PRIBLIŽNÁ KLAPKA – BEZ SYNCU")) }
        return p.joined(separator: " · ").uppercased()
    }
}

// MARK: orientation (the app is portrait; the slate turns the phone to landscape)

final class AppDelegate: NSObject, UIApplicationDelegate {
    static var lock: UIInterfaceOrientationMask = .portrait
    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask { AppDelegate.lock }
}

enum Orientation {
    static func set(_ mask: UIInterfaceOrientationMask) {
        AppDelegate.lock = mask
        guard let scene = UIApplication.shared.connectedScenes.first(where: { $0 is UIWindowScene }) as? UIWindowScene else { return }
        for w in scene.windows { w.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations() }
        scene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { _ in }
    }
    /// mask of the orientation the screen is in right now (for the lock)
    static var currentMask: UIInterfaceOrientationMask {
        let scene = UIApplication.shared.connectedScenes.first(where: { $0 is UIWindowScene }) as? UIWindowScene
        switch scene?.interfaceOrientation {
        case .landscapeLeft: return .landscapeLeft
        case .landscapeRight: return .landscapeRight
        default: return .landscape
        }
    }
}

// MARK: setup screen

struct SlateLogged: Identifiable { let id: String; let tc: String }

struct SlateSetupView: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    @State private var s = SlateSettings.load()
    @State private var approx = true       // ticked by default: the slate was not synchronised (can be unticked)
    var logged: SlateLogged?
    var onGo: () -> Void
    init(logged: SlateLogged? = nil, onGo: @escaping () -> Void = {}) { self.logged = logged; self.onGo = onGo }

    var body: some View {
        NavigationView {
            GlassForm {
                if let l = logged {
                    Section {
                        HStack {
                            Image(systemName: "checkmark.circle.fill").foregroundColor(.green)
                            Text(LK("Klapka zapísaná")).bold()
                            Spacer()
                            Text(l.tc).font(.system(.title3, design: .monospaced).bold()).foregroundColor(.tcGreen)
                        }
                        Toggle(isOn: $approx) { Text(LK("Približná klapka – bez syncu")).bold().foregroundColor(.tag) }
                        Text(s.noteText(approx: approx)).font(.footnote.weight(.semibold)).foregroundColor(.secondary)
                    }
                }
                Section(header: Text(LK("Zvuk – číslo take"))) {
                    takeRow(L("Zvuk A"), on: $s.aOn, take: $s.aTake)
                    takeRow(L("Zvuk B"), on: $s.bOn, take: $s.bTake)
                    Toggle(LK("Po klapke zvýšiť take o 1"), isOn: $s.auto)
                    if logged == nil {
                        Toggle(LK("Pred klapkou nahlas povedať, čo je zakliknuté"), isOn: Binding(get: { s.sayOn }, set: { s.say = $0 }))
                    }
                }
                Section(header: Text(LK("Kamery na pľaci"))) {
                    ForEach($s.cams) { $c in
                        HStack(spacing: 10) {
                            Button { c.on.toggle() } label: {
                                Image(systemName: c.on ? "checkmark.circle.fill" : "circle")
                                    .font(.title2).foregroundColor(c.on ? .green : .secondary)
                            }.buttonStyle(.plain)
                            TextField(L("Kamera"), text: $c.name)
                                .font(.title3.bold()).autocorrectionDisabled().textInputAutocapitalization(.characters)
                        }
                    }
                    .onDelete { idx in if s.cams.count - idx.count >= 4 { s.cams.remove(atOffsets: idx) } }
                    Button {
                        s.cams.append(SlateCam(name: String(UnicodeScalar(65 + s.cams.count % 26)!), on: true))
                    } label: { Label(LK("Pridať kameru"), systemImage: "plus.circle") }
                }
                if let l = logged {
                    Section {
                        Button(role: .destructive) { persist(); store.delete(uid: l.id); dismiss() } label: {
                            Label(LK("Vymazať klapku"), systemImage: "trash").frame(maxWidth: .infinity)
                        }
                    }
                } else {
                    Section {
                        Button { go() } label: {
                            HStack(spacing: 10) {
                                Image(systemName: "movieclapper.fill").font(.title2)
                                Text(LK("KLAPKA")).font(.title2.weight(.heavy))
                            }.frame(maxWidth: .infinity, minHeight: 54)
                        }
                        .listRowBackground(Color.white).foregroundColor(.black)
                    }
                }
            }
            .navigationTitle(LK("Klapka")).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: logged != nil ? .confirmationAction : .cancellationAction) {
                    if logged != nil { Button(LK("Hotovo")) { finishLogged() }.font(.body.bold()) }
                    else { Button(LK("Zrušiť")) { persist(); dismiss() } }
                }
            }
            .onChange(of: approx) { a in if let l = logged { store.edit(uid: l.id, note: s.noteText(approx: a), label: L("KLAPKA")) } }
            // logged right away: every change updates the log entry at once
            .onChange(of: s) { new in
                if let l = logged { store.edit(uid: l.id, note: new.noteText(approx: approx), label: L("KLAPKA")) }
            }
        }
        .interactiveDismissDisabled(logged != nil)
    }

    private func finishLogged() {
        persist()
        if let l = logged { store.edit(uid: l.id, note: s.noteText(approx: approx), label: L("KLAPKA")) }
        s.bumpTakes(); s.save()
        dismiss()
    }

    private func takeRow(_ title: String, on: Binding<Bool>, take: Binding<Int>) -> some View {
        HStack {
            Toggle(title, isOn: on).fixedSize()
            Spacer()
            Button { take.wrappedValue = max(1, take.wrappedValue - 1) } label: { Image(systemName: "minus.circle").font(.title2) }.buttonStyle(.plain)
            TextField("1", value: take, format: .number)
                .keyboardType(.numberPad).multilineTextAlignment(.center)
                .font(.title2.bold().monospacedDigit()).frame(width: 64)
            Button { take.wrappedValue += 1 } label: { Image(systemName: "plus.circle").font(.title2) }.buttonStyle(.plain)
        }
        .opacity(on.wrappedValue ? 1 : 0.5)
    }

    private func persist() {
        s.aTake = max(1, s.aTake); s.bTake = max(1, s.bTake)
        for i in s.cams.indices where s.cams[i].name.trimmingCharacters(in: .whitespaces).isEmpty {
            s.cams[i].name = String(UnicodeScalar(65 + i % 26)!)
        }
        s.save()
    }
    private func go() { persist(); dismiss(); DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { onGo() } }
}

// MARK: run

final class SlateRunner: NSObject, ObservableObject, AVSpeechSynthesizerDelegate {
    enum Phase { case count, flash, clap }
    @Published var phase: Phase = .count
    @Published var tcText = ""
    @Published var left = 3
    @Published var announcing = false
    var clapTc = ""
    var onClap: ((String) -> Void)?
    var onDone: (() -> Void)?

    private var link: CADisplayLink?
    private var player: AVAudioPlayer?
    private var t0: CFTimeInterval = 0
    private var secT = 1.0, frameS = 0.04
    private var flashed = [false, false, false]
    private var flashOff: CFTimeInterval = 0
    private var frames: () -> Double = { 0 }
    private var clapped = false

    private var synth: AVSpeechSynthesizer?
    private var afterSpeech: (() -> Void)?
    private var speechTimer: Timer?

    /// the voice reads what is ticked, then `then` starts the beeps (cancel() cuts it short)
    func announce(_ text: String, then: @escaping () -> Void) {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio, options: [])
        try? session.setActive(true)
        let u = AVSpeechUtterance(string: text)
        let langs = ["sk": "sk-SK", "hu": "hu-HU", "pl": "pl-PL", "de": "de-DE", "cs": "cs-CZ", "en": "en-US"]
        u.voice = AVSpeechSynthesisVoice(language: langs[Lang.code] ?? "en-US")
        u.volume = 1; u.rate = AVSpeechUtteranceDefaultSpeechRate * 0.95
        let s = AVSpeechSynthesizer(); s.delegate = self; synth = s
        announcing = true
        afterSpeech = then
        // a voice that never reports the end must not block the slate
        speechTimer = Timer.scheduledTimer(withTimeInterval: min(20, 2.5 + Double(text.count) * 0.12), repeats: false) { [weak self] _ in self?.speechEnded() }
        s.speak(u)
    }
    private func speechEnded() {
        speechTimer?.invalidate(); speechTimer = nil
        guard let f = afterSpeech else { return }
        afterSpeech = nil; announcing = false
        f()
    }
    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { DispatchQueue.main.async { self.speechEnded() } }
    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) { }

    func start(exactFrames: @escaping () -> Double) {
        frames = exactFrames
        secT = Double(TC.fps) / TC.realFps
        frameS = 1 / TC.realFps
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .default, options: [])
        try? session.setActive(true)
        // first beep on the next whole timecode second that is at least 0.8 s away
        let p0 = CACurrentMediaTime(), f0 = exactFrames()
        let fps = Double(TC.fps)
        let b = (ceil((f0 + 0.8 * TC.realFps) / fps) * fps)
        let c = b + 3 * fps
        t0 = p0 + (b - f0) / TC.realFps
        clapTc = TC.string(Int(c))
        if let p = try? AVAudioPlayer(data: SlateRunner.wav(secT: secT, frameS: frameS)) {
            p.volume = 1; p.prepareToPlay()
            let delay = max(0.05, t0 - CACurrentMediaTime() - session.outputLatency)
            p.play(atTime: p.deviceCurrentTime + delay)
            player = p
        }
        tcText = TC.string(Int(floor(f0)))
        let l = CADisplayLink(target: self, selector: #selector(tick))
        if #available(iOS 15.0, *) { l.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120) }
        l.add(to: .main, forMode: .common)
        link = l
    }

    func cancel() {
        afterSpeech = nil; speechTimer?.invalidate(); speechTimer = nil; announcing = false
        synth?.stopSpeaking(at: .immediate)
        link?.invalidate(); link = nil
        if !clapped { player?.stop() }
    }

    @objc private func tick() {
        let now = CACurrentMediaTime(), e = now - t0
        if e < 3 * secT {
            let t = TC.string(Int(floor(frames())))
            if t != tcText { tcText = t }
            let l = max(0, Int(ceil(3 * secT - e)))
            if l != left { left = l }
            for k in 0..<3 where !flashed[k] && e >= Double(k) * secT {
                flashed[k] = true
                phase = .flash
                flashOff = max(t0 + Double(k) * secT + frameS, now + 0.001)
            }
            if phase == .flash && now >= flashOff { phase = .count }
        } else if !clapped {
            clapped = true
            tcText = clapTc
            phase = .clap
            onClap?(clapTc)
            link?.invalidate(); link = nil
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.onDone?() }
        }
    }

    /// 3 × one frame of 1000 Hz (one timecode second apart) and the clap one second after the last beep.
    static func wav(secT: Double, frameS: Double) -> Data {
        let sr = 48000.0
        let n = Int(sr * (3 * secT + 0.6))
        var s = [Float](repeating: 0, count: n)
        // as loud as digital audio allows: full-scale square waves (sharp edges, no fade)
        func sq(_ i: Int, _ hz: Double) -> Float { Int(Double(i) * 2 * hz / sr) % 2 == 0 ? 1 : -1 }
        for k in 0..<3 {                                              // beeps: exactly 1 frame of 1000 Hz
            let s0 = Int((Double(k) * secT * sr).rounded()), len = Int((frameS * sr).rounded())
            for i in 0..<len where s0 + i < n { s[s0 + i] = sq(i, 1000) }
        }
        // clap: full-scale 3 kHz square (where a phone speaker is loudest), 3 frames long;
        // its first sample is the sync point – exactly where the screen turns white
        let c0 = Int((3 * secT * sr).rounded()), cn = Int((3 * frameS * sr).rounded())
        for i in 0..<cn where c0 + i < n { s[c0 + i] = sq(i, 3000) }
        var d = Data()
        func u32(_ v: UInt32) { var x = v.littleEndian; d.append(Data(bytes: &x, count: 4)) }
        func u16(_ v: UInt16) { var x = v.littleEndian; d.append(Data(bytes: &x, count: 2)) }
        d.append("RIFF".data(using: .ascii)!); u32(UInt32(36 + n * 2)); d.append("WAVE".data(using: .ascii)!)
        d.append("fmt ".data(using: .ascii)!); u32(16); u16(1); u16(1); u32(UInt32(sr)); u32(UInt32(sr) * 2); u16(2); u16(16)
        d.append("data".data(using: .ascii)!); u32(UInt32(n * 2))
        var pcm = [Int16](repeating: 0, count: n)
        for i in 0..<n { pcm[i] = Int16(max(-1, min(1, s[i])) * 32767) }
        pcm.withUnsafeBufferPointer { d.append(Data(buffer: $0)) }
        return d
    }
}

/// Hidden system volume slider: the only way an app can set the phone volume (shows the volume HUD).
struct VolumeSetter: UIViewRepresentable {
    let level: Float?
    func makeUIView(context: Context) -> MPVolumeView {
        let v = MPVolumeView(frame: CGRect(x: -200, y: -200, width: 10, height: 10))
        v.alpha = 0.01
        return v
    }
    func updateUIView(_ v: MPVolumeView, context: Context) {
        guard let level = level else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
            if let s = v.subviews.compactMap({ $0 as? UISlider }).first { s.setValue(level, animated: false); s.sendActions(for: .valueChanged) }
        }
    }
}

struct SlateRunView: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    @StateObject private var runner = SlateRunner()
    @State private var settings = SlateSettings.load()
    @State private var prevVolume: Float = AVAudioSession.sharedInstance().outputVolume
    @State private var volume: Float?
    @State private var finished = false
    @State private var rotLocked = false

    var body: some View {
        let white = runner.phase != .count
        ZStack {
            (white ? Color.white : Color.black).ignoresSafeArea()
            if runner.phase != .flash {
                VStack(spacing: 10) {
                    VStack(spacing: 2) {
                        if !store.project.isEmpty {
                            Text(store.project).font(.system(size: 26, weight: .heavy)).lineLimit(1).minimumScaleFactor(0.5)
                        }
                        let sub = [store.sequence, store.day, Fmt.day(store.date)].filter { !$0.isEmpty }.joined(separator: "  ·  ")
                        if !sub.isEmpty {
                            Text(sub).font(.system(size: 18, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.5)
                                .foregroundColor(runner.phase == .clap ? Color(white: 0.2) : .gray)
                        }
                    }
                    .foregroundColor(runner.phase == .clap ? .black : Color(white: 0.85))
                    if runner.announcing {
                        Text(L("Hlásim…")).font(.title3.weight(.semibold)).foregroundColor(.gray)
                    } else if runner.phase == .count {
                        Text(L("Klapka o") + " \(runner.left) s").font(.title3.weight(.semibold)).foregroundColor(.gray)
                    }
                    Text(runner.tcText)
                        .font(.system(size: 120, weight: .bold, design: .monospaced))
                        .minimumScaleFactor(0.2).lineLimit(1)
                        .foregroundColor(runner.phase == .clap ? .black : .tcGreen)
                    if !settings.soundLine.isEmpty {
                        Text(settings.soundLine.joined(separator: "     "))
                            .font(.system(size: 30, weight: .heavy)).minimumScaleFactor(0.4).lineLimit(1)
                            .foregroundColor(runner.phase == .clap ? .black : Color(white: 0.8))
                    }
                    if !settings.camsOn.isEmpty {
                        Text(L("KAMERY") + "  " + settings.camsOn.joined(separator: " · "))
                            .font(.system(size: 22, weight: .bold)).minimumScaleFactor(0.4).lineLimit(1)
                            .foregroundColor(runner.phase == .clap ? Color(white: 0.25) : .gray)
                    }
                }
                .padding(.horizontal, 24)
            }
            VolumeSetter(level: volume).frame(width: 1, height: 1)
            VStack {
                HStack {
                    Spacer()
                    Button {
                        rotLocked.toggle()
                        Orientation.set(rotLocked ? Orientation.currentMask : .landscape)
                    } label: {
                        Image(systemName: rotLocked ? "lock.rotation" : "lock.open.rotation")
                            .font(.system(size: 20, weight: .semibold))
                            .foregroundColor(runner.phase == .clap ? .black : Color(white: 0.7))
                            .padding(12)
                    }
                    .accessibilityLabel(L("Zamknúť otočenie"))
                }
                Spacer()
            }
        }
        .statusBarHidden(true)
        .persistentSystemOverlays(.hidden)
        .contentShape(Rectangle())
        .onTapGesture { if runner.phase != .clap { finish() } }      // tap = cancel before the clap
        .onAppear {
            UIApplication.shared.isIdleTimerDisabled = true
            Orientation.set(.landscape)
            prevVolume = AVAudioSession.sharedInstance().outputVolume
            volume = 1.0                                                  // phone volume to 100 %
            runner.onClap = { tc in
                var s = SlateSettings.load()
                store.log(label: L("KLAPKA"), note: s.note, tc: tc)
                if s.auto { if s.aOn { s.aTake += 1 }; if s.bOn { s.bTake += 1 }; s.save() }
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            }
            runner.onDone = { finish() }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                let go = { runner.start(exactFrames: { store.exactFrames() }) }
                let text = settings.announceText
                if settings.sayOn && !text.isEmpty { runner.announce(text, then: go) } else { go() }
            }
        }
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        runner.cancel()
        volume = prevVolume                                               // back to the volume before the slate
        UIApplication.shared.isIdleTimerDisabled = store.keepAwake
        Orientation.set(.portrait)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { dismiss() }
    }
}
