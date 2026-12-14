import Foundation
import CryptoKit
import SwiftUI
import UIKit

// MARK: - Data

struct Entry: Codable, Identifiable, Equatable {
    var uid: String
    var tc: String
    var label: String
    var note: String
    var src: String?
    var by: String?
    /// phone side only: "pending", "wifi", "internet"
    var delivery: String?
    /// phone side only: connection id + project name this entry belongs to
    var ctx: String?
    /// Vlajočko – zápis je v PDF červený a zvýraznený
    var flag: Bool?
    /// štáb (pri deleni štábu)
    var crew: String?
    var id: String { uid }
    var isSlate: Bool { ["KLAPKA", "SLATE"].contains(label.trimmingCharacters(in: .whitespaces).uppercased()) }
}

struct Op: Codable, Equatable {
    var type: String          // "log" | "update" | "delete"
    var uid: String
    var tc: String?
    var label: String?
    var note: String?
    var by: String?
    var cid: String?          // connection the op belongs to (ignored by the Mac)
    var flag: Bool?
}

struct MacState: Decodable {
    var from: String?
    var kind: String?
    var offsetMs: Double?
    var labels: [String]?
    var entries: [Entry]?
    var project: String?
    var sequence: String?
    var day: String?
    var date: String?
    var fps: String?
    var projectId: String?
    var scene: String?
    var tzOffsetMin: Int?
    var now: Double?
    var addrs: [String]?
}

/// One Mac / project the phone can connect to: a QR pairing (Wi‑Fi + encrypted internet relay)
/// or a "🌐 Zdieľať" link (https, works from anywhere).
struct Connection: Codable, Identifiable, Equatable {
    var id: String
    var name: String
    var bases: [String]       // "http://192.168.1.20:8765" or "https://abc.trycloudflare.com"
    var token: String
    var topic: String?        // relay (QR pairing only)
    var key: String?          // standard base64, 32 bytes
    var project: String = ""  // last seen "SEKVENCIA · DEŇ · PROJEKT" for the list
    var isLink: Bool { topic == nil && (bases.first ?? "").hasPrefix("https") }

    /// QR from the Mac:  http://IP:PORT/m?t=TOKEN#r=TOPIC&k=KEY
    /// Share link:       https://xyz.trycloudflare.com/m?t=SHAREKEY
    static func parse(_ text: String) -> Connection? {
        guard let c = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = c.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = c.host, !host.isEmpty,
              let token = c.queryItems?.first(where: { $0.name == "t" })?.value, !token.isEmpty else { return nil }
        let base = "\(scheme)://\(host)" + (c.port.map { ":\($0)" } ?? "")
        var r: String?, k: String?
        for part in (c.fragment ?? "").split(separator: "&") {
            let kv = part.split(separator: "=", maxSplits: 1).map(String.init)
            if kv.count == 2 { if kv[0] == "r" { r = kv[1] } else if kv[0] == "k" { k = kv[1] } }
        }
        var key: String?
        if var kk = k {
            kk = kk.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            while kk.count % 4 != 0 { kk += "=" }
            if let kd = Data(base64Encoded: kk), kd.count == 32 { key = kk }
        }
        let relay = (r != nil && key != nil)
        let name = scheme == "https" ? L("Zdieľaný odkaz") : "Mac \(host)"
        return Connection(id: relay ? r! : "\(host)|\(token)", name: name, bases: [base], token: token,
                          topic: relay ? r : nil, key: relay ? key : nil)
    }
}

/// The pre-1.2 single pairing (migrated to a Connection on first start).
struct LegacyPairing: Codable { var hosts: [String]; var token: String; var topic: String; var key: String }

// MARK: - Timecode (frame rate of the Mac library: 23.976 … 60, drop-frame for 29.97 / 59.94 DF)

enum TC {
    static var fps = 25                       // frames per timecode second
    static var realFps = 25.0                 // frames per wall-clock second
    static var drop = 0                       // frames dropped per minute (DF)
    static var label = "PAL 25 fps"
    static var dayFrames: Int { fps * 86400 - drop * (1440 - 144) }
    static let rates: [String: (Int, Double, Int, String)] = [
        "23.976": (24, 24000.0 / 1001, 0, "23,976 fps"), "24": (24, 24, 0, "24 fps"), "25": (25, 25, 0, "PAL 25 fps"),
        "29.97": (30, 30000.0 / 1001, 0, "29,97 fps NDF"), "29.97df": (30, 30000.0 / 1001, 2, "29,97 fps DF"), "30": (30, 30, 0, "30 fps"),
        "48": (48, 48, 0, "48 fps"), "50": (50, 50, 0, "50 fps"),
        "59.94": (60, 60000.0 / 1001, 0, "59,94 fps NDF"), "59.94df": (60, 60000.0 / 1001, 4, "59,94 fps DF"), "60": (60, 60, 0, "60 fps")
    ]
    /// PAL, NTSC, film … in the order of the picker
    static let rateOrder = ["23.976", "24", "25", "29.97", "29.97df", "30", "48", "50", "59.94", "59.94df", "60"]
    static func pickerLabel(_ id: String) -> String {
        let base = rates[id]?.3 ?? id
        switch id {
        case "29.97", "29.97df", "59.94", "59.94df": return base + " (NTSC)"
        case "23.976", "24": return base + " (" + L("film") + ")"
        default: return base
        }
    }
    static func setRate(_ id: String) {
        let r = rates[id] ?? rates["25"]!
        fps = r.0; realFps = r.1; drop = r.2; label = r.3
    }
    static func string(_ frames: Int) -> String {
        var f = ((frames % dayFrames) + dayFrames) % dayFrames
        if drop > 0 {
            let per10 = fps * 600 - 9 * drop, perMin = fps * 60 - drop
            let d = f / per10, m = f % per10
            f += 9 * drop * d + (m > drop ? drop * ((m - drop) / perMin) : 0)
        }
        let ff = f % fps, s = f / fps
        return String(format: "%02d:%02d:%02d", s / 3600, (s / 60) % 60, s % 60) + (drop > 0 ? ";" : ":") + String(format: "%02d", ff)
    }
    static func fromParts(_ h: Int, _ m: Int, _ s: Int, _ f: Int) -> Int {
        var ff = f
        if drop > 0 && s == 0 && ff < drop && m % 10 != 0 { ff = drop }
        let mins = h * 60 + m
        return (mins * 60 + s) * fps + ff - drop * (mins - mins / 10)
    }
    /// "10:00:05:12", "10:00:05;12", "10.00.05.12" or digits only "10000512"
    static func parse(_ s: String) -> Int? {
        let t = s.trimmingCharacters(in: .whitespaces)
        var p: [Int]
        if !t.isEmpty, t.count <= 8, t.allSatisfy({ $0.isNumber }) {
            let d = String(repeating: "0", count: 8 - t.count) + t
            let a = Array(d)
            p = stride(from: 0, to: 8, by: 2).compactMap { Int(String(a[$0...$0 + 1])) }
        } else {
            let parts = t.split(whereSeparator: { ":;., ".contains($0) })
            guard parts.count == 4, parts.allSatisfy({ $0.count <= 2 && $0.allSatisfy { $0.isNumber } }) else { return nil }
            p = parts.compactMap { Int($0) }
        }
        guard p.count == 4, p[0] < 24, p[1] < 60, p[2] < 60, p[3] < fps else { return nil }
        return fromParts(p[0], p[1], p[2], p[3])
    }
    static func frames(_ tc: String) -> Int {
        let p = tc.split(whereSeparator: { $0 == ":" || $0 == ";" }).compactMap { Int($0) }
        guard p.count == 4 else { return 0 }
        return fromParts(p[0], p[1], p[2], min(p[3], fps - 1))
    }
}

// MARK: - Crypto (same format as the Mac: base64(nonce12 | ciphertext | tag16))

enum Box {
    static func seal(_ data: Data, keyB64: String) -> String? {
        guard let kd = Data(base64Encoded: keyB64),
              let box = try? AES.GCM.seal(data, using: SymmetricKey(data: kd)),
              let combined = box.combined else { return nil }
        return combined.base64EncodedString()
    }
    static func open(_ b64: String, keyB64: String) -> Data? {
        guard let kd = Data(base64Encoded: keyB64),
              let d = Data(base64Encoded: b64),
              let box = try? AES.GCM.SealedBox(combined: d) else { return nil }
        return try? AES.GCM.open(box, using: SymmetricKey(data: kd))
    }
}

// MARK: - Store

@MainActor
final class Store: ObservableObject {
    static let relayBase = "https://ntfy.sh"

    @Published var connections: [Connection] = [] { didSet { save("connections", connections) } }
    @Published var activeId: String? { didSet { save("activeId", activeId) } }
    @Published var offsetMs: Double = 0
    @Published var tzOffsetMin: Int = TimeZone.current.secondsFromGMT() / -60
    @Published var labels: [String] = ["PTZ", "CAM A", "CAM B", "CAM C", "CAM D", "IBA ZVUK"]
    @Published var project = ""
    @Published var sequence = ""
    @Published var day = ""
    @Published var fpsId = "25"                      // frame rate of the Mac library
    @Published var date = ""                         // yyyy-MM-dd of the shoot day open on the Mac
    @Published var macScene = ""                   // scene selected on the Mac (Rundown Companion scenario)
    @Published var macProjectId = ""                 // id of the sequence open on the Mac (phone notes are kept per sequence)
    @Published var macEntries: [Entry] = []          // the Mac's table (direct connection)
    @Published var myEntries: [Entry] = []           // logged / edited on this phone (all projects, tagged by ctx)
    @Published var queue: [Op] = []
    @Published var deleted: [String] = []
    @Published var lanOnline = false                 // direct connection (Wi‑Fi or share link)
    @Published var relayOnline = false               // encrypted internet relay (QR pairing)
    @Published var syncText = "čas z hodín iPhonu"
    @Published var myName: String = "" { didSet { save("myName", myName) } }
    @Published var lang: String = Lang.code { didSet { Lang.code = lang; UserDefaults.standard.set(lang, forKey: "tcl.lang") } }
    @Published var keepAwake = true { didSet { UIApplication.shared.isIdleTimerDisabled = keepAwake; save("keepAwake", keepAwake) } }
    /// what the exports contain: "all", "slates" (only KLAPKA) or "logs" (without slates)
    @Published var exportFilter: String = UserDefaults.standard.string(forKey: "tcl.expflt") ?? "all" { didSet { UserDefaults.standard.set(exportFilter, forKey: "tcl.expflt") } }

    // MARK: libraries on this iPhone (work without the Mac; a library can be linked to a paired Mac and synced)
    @Published var libs: [LLib] = []
    @Published var localLibId: String? { didSet { save("localLibId", localLibId) } }
    @Published var syncStatus: String = ""
    // app updates (SideStore source)
    @Published var appUpdate: AppUpdate?
    @Published var updateInfo: String = ""
    @Published var hiddenUpdate: String? = UserDefaults.standard.string(forKey: "tcl.hiddenUpdate") { didSet { UserDefaults.standard.set(hiddenUpdate, forKey: "tcl.hiddenUpdate") } }
    var lastUpdateCheck: Date?
    let finder = MacFinder()
    var syncing = false
    var syncTick = 0
    var syncDue: Date?

    var active: Connection? { connections.first { $0.id == activeId } }
    /// entries of the phone belong to one connection + one sequence open on the Mac
    var currentCtx: String { "\(activeId ?? "")|" + (macProjectId.isEmpty ? project : "#" + macProjectId) }

    var clockDelta: Double = 0
    var macClockDelta: Double { clockDelta }        // Mac clock − iPhone clock (ms)
    private var activeHost: String?
    private var lastRelayIds: [String: String] = [:]
    private var lanTask: Task<Void, Never>?
    private var relayTask: Task<Void, Never>?
    private var flushing = false
    private var timer: Timer?
    // project browser: answers to requests sent over the internet relay, by request id
    var relayParts: [String: [Int: String]] = [:]
    var relayPartCount: [String: Int] = [:]
    var relayCode: [String: Int] = [:]

    let quick: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 6; c.timeoutIntervalForResource = 10
        c.waitsForConnectivity = false
        return URLSession(configuration: c)
    }()
    private let stream: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 70; c.timeoutIntervalForResource = 24 * 3600
        return URLSession(configuration: c)
    }()

    init() {
        connections = load("connections") ?? []
        activeId = load("activeId")
        if connections.isEmpty, let old: LegacyPairing = load("pairing") {          // migrate 1.0/1.1
            let c = Connection(id: old.topic, name: "Mac", bases: old.hosts.map { "http://\($0)" }, token: old.token, topic: old.topic, key: old.key)
            connections = [c]; activeId = c.id
        }
        if active == nil { activeId = connections.first?.id }
        myEntries = load("myEntries") ?? []
        // entries from 1.0/1.1 have no project tag – keep them with the migrated connection
        if myEntries.contains(where: { $0.ctx == nil }) {
            let old: SavedState? = load("macState")
            let ctx = "\(activeId ?? "")|\(old?.project ?? "")"
            for i in myEntries.indices where myEntries[i].ctx == nil { myEntries[i].ctx = ctx }
        }
        queue = (load("queue") as [Op]?)?.map { var o = $0; if o.cid == nil { o.cid = activeId }; return o } ?? []
        deleted = load("deleted") ?? []
        lastRelayIds = load("lastRelayIds") ?? [:]
        myName = load("myName") ?? ""
        keepAwake = load("keepAwake") ?? true
        loadLibs()
        localLibId = load("localLibId")
        if localLibId != nil && localLibIndex == nil { localLibId = nil }
        if connections.isEmpty && localLibId == nil { ensureLocalLibrary() }      // no Mac yet: start on the iPhone
        loadConnectionState()
        if isLocal { refreshLocal() }
        timer = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in
            Task { @MainActor in await self?.flush(); self?.localTick() }
        }
        restart()
        Task { await checkForUpdate() }
        finder.onFound = { [weak self] f in Task { @MainActor in self?.noteFound(f) } }
        finder.start()
    }

    // MARK: persistence
    func save<T: Encodable>(_ k: String, _ v: T) {
        if let d = try? JSONEncoder().encode(v) { UserDefaults.standard.set(d, forKey: "tcl." + k) }
    }
    private func load<T: Decodable>(_ k: String) -> T? {
        guard let d = UserDefaults.standard.data(forKey: "tcl." + k) else { return nil }
        return try? JSONDecoder().decode(T.self, from: d)
    }
    struct SavedState: Codable { var offsetMs: Double?; var labels: [String]?; var project: String?; var sequence: String?; var day: String?; var tzOffsetMin: Int?; var clockDelta: Double?; var projectId: String?; var fps: String? }

    func loadConnectionState() {
        let s: SavedState? = activeId.flatMap { load("macState." + $0) }
        offsetMs = s?.offsetMs ?? 0
        labels = s?.labels ?? ["PTZ", "CAM A", "CAM B", "CAM C", "CAM D", "IBA ZVUK"]
        project = s?.project ?? ""; sequence = s?.sequence ?? ""; day = s?.day ?? ""
        macProjectId = s?.projectId ?? ""
        fpsId = s?.fps ?? "25"; TC.setRate(fpsId)
        tzOffsetMin = s?.tzOffsetMin ?? TimeZone.current.secondsFromGMT() / -60
        clockDelta = s?.clockDelta ?? 0
        macEntries = []
        activeHost = nil
        syncText = "čas z hodín iPhonu"
    }
    func saveConnectionState() {
        guard let id = activeId else { return }
        save("macState." + id, SavedState(offsetMs: offsetMs, labels: labels, project: project, sequence: sequence, day: day, tzOffsetMin: tzOffsetMin, clockDelta: clockDelta, projectId: macProjectId, fps: fpsId))
    }

    // MARK: connections
    /// Adds (or refreshes) a connection from a QR code / link and makes it active.
    @discardableResult
    func add(_ text: String) -> Bool {
        guard var c = Connection.parse(text) else { return false }
        if let i = connections.firstIndex(where: { $0.id == c.id }) {
            c.project = connections[i].project
            connections[i] = c
        } else {
            connections.append(c)
        }
        switchTo(c.id)
        return true
    }
    func switchTo(_ id: String) {
        guard connections.contains(where: { $0.id == id }) else { return }
        if !isLocal { saveConnectionState() }
        localLibId = nil                                // a Mac chosen → log into the Mac again
        activeId = id
        loadConnectionState()
        restart()
    }
    func remove(_ id: String) {
        connections.removeAll { $0.id == id }
        for i in libs.indices where libs[i].link == id { libs[i].link = nil }
        saveLibs()
        queue.removeAll { $0.cid == id }
        myEntries.removeAll { ($0.ctx ?? "").hasPrefix(id + "|") }
        persistLocal()
        if activeId == id { activeId = connections.first?.id; loadConnectionState(); restart() }
    }

    // MARK: timecode
    func currentFrames() -> Int {
        let macNow = Date().timeIntervalSince1970 * 1000 + clockDelta
        let local = macNow - Double(tzOffsetMin) * 60000
        let day = 86400000.0
        let ms = (local.truncatingRemainder(dividingBy: day) + day).truncatingRemainder(dividingBy: day)
        let f = Int(floor((ms + offsetMs) * TC.realFps / 1000))
        return ((f % TC.dayFrames) + TC.dayFrames) % TC.dayFrames
    }

    /// fractional frames (not wrapped to the day) – the slate times its beeps from this
    func exactFrames() -> Double {
        let macNow = Date().timeIntervalSince1970 * 1000 + clockDelta
        let local = macNow - Double(tzOffsetMin) * 60000
        let day = 86400000.0
        let ms = (local.truncatingRemainder(dividingBy: day) + day).truncatingRemainder(dividingBy: day)
        return (ms + offsetMs) * TC.realFps / 1000
    }

    // MARK: actions
    @discardableResult
    func log(label: String, note: String = "", tc fixedTc: String? = nil) -> String {
        let tc = fixedTc ?? TC.string(currentFrames())    // capture first
        if isLocal { return localLog(label: label, note: note, tc: tc) }
        let uid = "i" + String(Int(Date().timeIntervalSince1970 * 1000), radix: 36) + String(Int.random(in: 0..<1_000_000), radix: 36)
        myEntries.append(Entry(uid: uid, tc: tc, label: label, note: note, src: "phone", by: myName, delivery: "pending", ctx: currentCtx))
        if myEntries.count > 3000 { myEntries.removeFirst(myEntries.count - 3000) }
        queue.append(Op(type: "log", uid: uid, tc: tc, label: label, note: note, by: myName, cid: activeId))
        persistLocal()
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        Task { await flush() }
        return uid
    }

    func edit(uid: String, note: String, label: String, tc: String? = nil, flag: Bool? = nil) {
        if isLocal { localEdit(uid: uid, note: note, label: label, tc: tc, flag: flag); return }
        if let i = queue.firstIndex(where: { $0.type == "log" && $0.uid == uid }) {
            queue[i].note = note; queue[i].label = label          // not delivered yet → amend
            if let f = flag { queue[i].flag = f }
            if let t = tc { queue[i].tc = t }
        } else {
            let prevTc = queue.last(where: { $0.type == "update" && $0.uid == uid })?.tc
            queue.removeAll { $0.type == "update" && $0.uid == uid }
            queue.append(Op(type: "update", uid: uid, tc: tc ?? prevTc, label: label, note: note, by: myName, cid: activeId, flag: flag))
        }
        if let i = myEntries.firstIndex(where: { $0.uid == uid }) {
            myEntries[i].note = note; myEntries[i].label = label; myEntries[i].delivery = "pending"
            if let f = flag { myEntries[i].flag = f ? true : nil }
            if let t = tc { myEntries[i].tc = t }
        } else if let e = macEntries.first(where: { $0.uid == uid }) {
            myEntries.append(Entry(uid: uid, tc: tc ?? e.tc, label: label, note: note, src: e.src, by: e.by, delivery: "pending", ctx: currentCtx, flag: flag == true ? true : nil, crew: e.crew))
        }
        if let i = macEntries.firstIndex(where: { $0.uid == uid }) {
            macEntries[i].note = note; macEntries[i].label = label
            if let f = flag { macEntries[i].flag = f ? true : nil }
            if let t = tc { macEntries[i].tc = t }
        }
        persistLocal()
        Task { await flush() }
    }

    /// deleted entries that can be brought back (newest last)
    @Published var undoStack: [Entry] = []
    @Published var undoShownAt: Date?
    func undoDelete() {
        guard let e = undoStack.popLast() else { return }
        log(label: e.label, note: e.note, tc: e.tc)          // comes back as a new entry (same TC, label, note)
        undoShownAt = undoStack.isEmpty ? nil : Date()
    }

    func delete(uid: String) {
        if let old = allEntries.first(where: { $0.uid == uid }) {
            undoStack.append(old); if undoStack.count > 100 { undoStack.removeFirst() }
            undoShownAt = Date()
        }
        if isLocal { localDelete(uid: uid); return }
        let neverSent = queue.contains { $0.type == "log" && $0.uid == uid }
        queue.removeAll { $0.uid == uid }
        if !neverSent { queue.append(Op(type: "delete", uid: uid, cid: activeId)) }
        myEntries.removeAll { $0.uid == uid }
        macEntries.removeAll { $0.uid == uid }
        deleted.append(uid); if deleted.count > 500 { deleted.removeFirst(deleted.count - 500) }
        save("deleted", deleted)
        persistLocal()
        UINotificationFeedbackGenerator().notificationOccurred(.warning)
        Task { await flush() }
    }

    func entry(_ uid: String) -> Entry? {
        if isLocal { return localEntries.first { $0.uid == uid } }
        return myEntries.first(where: { $0.uid == uid }) ?? macEntries.first(where: { $0.uid == uid })
    }

    /// Mac table (when connected) merged with this phone's entries of the CURRENT project, newest first.
    var allEntries: [Entry] {
        if isLocal { return localEntries }
        var map: [String: Entry] = [:]
        for e in macEntries { map[e.uid] = e }
        let ctx = currentCtx
        for e in myEntries where e.ctx == ctx {
            // with the Mac's table at hand, delivered notes it doesn't have belong elsewhere (or were deleted there)
            if map[e.uid] == nil && lanOnline && e.delivery != "pending" { continue }
            if var m = map[e.uid] {
                if e.delivery == "pending" { m.note = e.note; m.label = e.label; m.tc = e.tc }
                m.delivery = e.delivery
                map[e.uid] = m
            } else { map[e.uid] = e }
        }
        let gone = Set(deleted)
        return map.values.filter { !gone.contains($0.uid) }.sorted { TC.frames($0.tc) > TC.frames($1.tc) }
    }

    func clearHistory() {
        if isLocal { return }
        let ctx = currentCtx
        myEntries.removeAll { $0.ctx == ctx && $0.delivery != "pending" }
        persistLocal()
    }

    private func persistLocal() { save("myEntries", myEntries); save("queue", queue) }

    // MARK: export (TXT / Avid markers / CSV) – same formats as the Mac app
    var exportBase: String { Store.exportBase(sequence, day, project) }
    static func exportBase(_ sequence: String, _ day: String, _ project: String) -> String {
        let parts = [sequence, day, project].map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        let s = parts.isEmpty ? "TC Logger" : parts.joined(separator: "_")
        return s.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
    }
    /// Export of the current project, or (project browser) of any project given by its entries and names.
    func exportFile(_ kind: String, entries given: [Entry]? = nil, project pj: String? = nil, sequence sq: String? = nil, day dy: String? = nil, date dt: String? = nil) -> URL? {
        let project = pj ?? self.project, sequence = sq ?? self.sequence, day = dy ?? self.day, date = dt ?? self.date
        let list = (given ?? allEntries).sorted { TC.frames($0.tc) < TC.frames($1.tc) }
            .filter { exportFilter == "slates" ? $0.isSlate : exportFilter == "logs" ? !$0.isSlate : true }
            .map { e -> Entry in var x = e; if x.isSlate { x.note = x.note.uppercased() }; return x }
        if list.isEmpty { return nil }
        let clean = { (s: String) in s.replacingOccurrences(of: "\t", with: " ").replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces) }
        var text = "", name = Store.exportBase(sequence, day, project) + (exportFilter == "slates" ? "_KLAPKY" : exportFilter == "logs" ? "_BEZ-KLAPIEK" : ""), ext = "txt"
        switch kind {
        case "avid":
            let colors = ["red", "green", "blue", "cyan", "magenta", "yellow", "white", "black"]
            text = list.map { e -> String in
                let i = labels.firstIndex { $0.lowercased() == e.label.lowercased() }
                let color = i.map { colors[$0 % colors.count] } ?? "red"
                let comment = [clean(e.label), clean(e.note)].filter { !$0.isEmpty }.joined(separator: " - ")
                return ["TCLogger", e.tc, "V1", color, comment.isEmpty ? e.tc : comment, "1"].joined(separator: "\t")
            }.joined(separator: "\n") + "\n"
            name += "_AVID"
        case "premiere":
            text = Store.premiereXML(list, title: name)
            name += "_PREMIERE"; ext = "xml"
        case "resolve":
            text = Store.resolveEDL(list, title: name, labels: labels)
            name += "_RESOLVE"; ext = "edl"
        case "csv":
            let q = { (s: String) in "\"" + s.replacingOccurrences(of: "\"", with: "\"\"") + "\"" }
            text = "\u{FEFF}Timecode;" + L("Štítok") + ";" + L("Poznámka") + ";" + L("Zapísal") + "\n" + list.map { [q($0.tc), q($0.label), q($0.note), q($0.by ?? "")].joined(separator: ";") }.joined(separator: "\n") + "\n"
            ext = "csv"
        default:
            let f = DateFormatter(); f.dateFormat = "d.M.yyyy HH:mm"
            var lines: [String] = []
            if !date.isEmpty { lines.append(L("Dátum") + ": \(Fmt.day(date))") }
            lines += [L("Knižnica") + ": \(project)", L("Sekvencia") + ": \(sequence)", L("Výrobný deň") + ": \(day)"]
            lines += ["Export: \(f.string(from: Date())) (iPhone)", "Timecode: \(TC.label)", L("Počet záznamov") + ": \(list.count)", String(repeating: "-", count: 60)]
            let w = list.map { $0.label.count }.max() ?? 0
            for (i, e) in list.enumerated() {
                var parts = [String(format: "%03d", i + 1), e.tc]
                if w > 0 { parts.append(e.label.padding(toLength: w, withPad: " ", startingAt: 0)) }
                parts.append(clean(e.note))
                let line = parts.joined(separator: "  ").trimmingCharacters(in: .whitespaces)
                // slates stand out in the full log: a separator line above and below
                let sep = String(repeating: "=", count: 60)
                if e.isSlate && exportFilter == "all" { if lines.last != sep { lines.append(sep) }; lines += [line, sep] }
                else { lines.append(line) }
            }
            text = lines.joined(separator: "\n") + "\n"
        }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(name).\(ext)")
        do { try text.write(to: url, atomically: true, encoding: .utf8); return url } catch { return nil }
    }

    // MARK: delivery: direct (Wi‑Fi / share link) first, encrypted relay otherwise, keep queued when neither works
    func flush() async {
        guard !flushing, let c = active else { return }
        let mine = queue.filter { $0.cid == c.id }
        guard !mine.isEmpty else { return }
        flushing = true
        defer { flushing = false }
        var batch: [Op] = []
        for op in mine {
            batch.append(op)
            if let d = try? JSONEncoder().encode(batch), d.count > 2400 { batch.removeLast(); break }
        }
        if batch.isEmpty { batch = [mine[0]] }
        var via: String?
        if lanOnline, await postDirect(batch, c) { via = c.isLink ? "internet" : "wifi" }
        else if c.topic != nil, await postRelay(batch, c) { via = "internet" }
        else if !lanOnline, await postDirect(batch, c) { via = c.isLink ? "internet" : "wifi" }
        guard let v = via else { return }
        for op in batch {
            if let i = queue.firstIndex(of: op) { queue.remove(at: i) }
            if let i = myEntries.firstIndex(where: { $0.uid == op.uid }), !queue.contains(where: { $0.uid == op.uid }) {
                myEntries[i].delivery = v
            }
        }
        persistLocal()
        if queue.contains(where: { $0.cid == c.id }) { Task { await flush() } }
    }

    func basesToTry(_ c: Connection) -> [String] {
        var h = c.bases
        if let a = activeHost { h.removeAll { $0 == a }; h.insert(a, at: 0) }
        return Array(h.prefix(4))
    }

    private func postDirect(_ ops: [Op], _ c: Connection) async -> Bool {
        struct Body: Encodable { var ops: [Op] }
        guard let body = try? JSONEncoder().encode(Body(ops: ops)) else { return false }
        for base in basesToTry(c) {
            guard let url = URL(string: "\(base)/api/ops?t=\(c.token)") else { continue }
            var r = URLRequest(url: url); r.httpMethod = "POST"; r.httpBody = body
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            if let res = try? await quick.data(for: r), (res.1 as? HTTPURLResponse)?.statusCode == 200 {
                activeHost = base; return true
            }
        }
        return false
    }

    private func postRelay(_ ops: [Op], _ c: Connection) async -> Bool {
        struct Msg: Encodable { var from = "phone"; var kind = "ops"; var ops: [Op] }
        guard let topic = c.topic, let key = c.key,
              let plain = try? JSONEncoder().encode(Msg(ops: ops)),
              let sealed = Box.seal(plain, keyB64: key),
              let url = URL(string: "\(Store.relayBase)/\(topic)") else { return false }
        var r = URLRequest(url: url); r.httpMethod = "POST"; r.httpBody = Data(sealed.utf8)
        r.setValue("text/plain", forHTTPHeaderField: "Content-Type")
        guard let res = try? await quick.data(for: r) else { return false }
        let ok = (res.1 as? HTTPURLResponse)?.statusCode == 200
        if ok { relayOnline = true }
        return ok
    }

    // MARK: receiving
    func stopLoops() {
        lanTask?.cancel(); relayTask?.cancel(); lanTask = nil; relayTask = nil
        lanOnline = false; relayOnline = false
    }
    func restart() {
        lanTask?.cancel(); relayTask?.cancel()
        lanOnline = false; relayOnline = false
        if isLocal && localLib?.link == nil { lanTask = nil; relayTask = nil; return }      // iPhone library without a Mac
        guard let c = active else { return }
        lanTask = Task { await directLoop() }
        if c.topic != nil { relayTask = Task { await relayLoop() } }
    }

    /// Server-sent events from the Mac (Wi‑Fi or share link): full state incl. the whole table.
    private func directLoop() async {
        while !Task.isCancelled {
            guard let c = active else { return }
            for base in basesToTry(c) {
                if Task.isCancelled { return }
                guard let url = URL(string: "\(base)/api/events?t=\(c.token)") else { continue }
                do {
                    let (bytes, resp) = try await stream.bytes(from: url)
                    guard (resp as? HTTPURLResponse)?.statusCode == 200 else { continue }
                    activeHost = base
                    lanOnline = true
                    await syncTime(base: base, token: c.token)
                    await flush()
                    for try await line in bytes.lines {
                        if Task.isCancelled { break }
                        guard line.hasPrefix("data:") else { continue }
                        let json = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
                        if let s = try? JSONDecoder().decode(MacState.self, from: Data(json.utf8)) { apply(full: s) }
                    }
                } catch { }
                lanOnline = false
            }
            try? await Task.sleep(nanoseconds: 4_000_000_000)
        }
    }

    private func syncTime(base: String, token: String) async {
        if isLocal { return }                       // libraries on the iPhone run on the iPhone clock
        struct T: Decodable { var now: Double; var tzOffsetMin: Int }
        guard let url = URL(string: "\(base)/api/time?t=\(token)") else { return }
        var best: (rtt: Double, delta: Double, tz: Int)?
        for _ in 0..<6 {
            let t0 = Date().timeIntervalSince1970 * 1000
            guard let res = try? await quick.data(from: url), let t = try? JSONDecoder().decode(T.self, from: res.0) else { return }
            let t1 = Date().timeIntervalSince1970 * 1000
            let rtt = t1 - t0
            if best == nil || rtt < best!.rtt { best = (rtt, t.now - (t0 + t1) / 2, t.tzOffsetMin) }
        }
        if let b = best {
            clockDelta = b.delta; tzOffsetMin = b.tz; saveConnectionState()
            syncText = "zosynchronizované s Macom (±\(max(1, Int(b.rtt / 2))) ms)"
        }
    }

    /// Encrypted messages from the Mac via ntfy.sh (QR pairing only): TC offset, buttons, names, Mac addresses.
    private func relayLoop() async {
        var backoff: UInt64 = 2
        while !Task.isCancelled {
            guard let c = active, let topic = c.topic, let key = c.key else { return }
            let since = lastRelayIds[c.id] ?? "12h"
            guard let url = URL(string: "\(Store.relayBase)/\(topic)/json?since=\(since)") else { return }
            do {
                let (bytes, resp) = try await stream.bytes(from: url)
                if (resp as? HTTPURLResponse)?.statusCode == 200 {
                    relayOnline = true; backoff = 2
                    for try await line in bytes.lines {
                        if Task.isCancelled { break }
                        guard let d = line.data(using: .utf8),
                              let m = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                              (m["event"] as? String) == "message",
                              let id = m["id"] as? String, let body = m["message"] as? String else { continue }
                        lastRelayIds[c.id] = id; save("lastRelayIds", lastRelayIds)
                        guard let plain = Box.open(body, keyB64: key) else { continue }
                        if let r = try? JSONDecoder().decode(RelayAnswer.self, from: plain), r.from == "mac", r.kind == "res" {
                            var p = relayParts[r.id] ?? [:]
                            p[r.part] = r.data
                            relayParts[r.id] = p
                            relayPartCount[r.id] = r.parts
                            relayCode[r.id] = r.code
                            continue
                        }
                        guard let s = try? JSONDecoder().decode(MacState.self, from: plain),
                              s.from == "mac", s.kind == "state" else { continue }
                        apply(small: s)
                        if let a = s.addrs, !a.isEmpty, let i = connections.firstIndex(where: { $0.id == c.id }) {
                            let fresh = a.map { "http://\($0)" }
                            let merged = Array((fresh + connections[i].bases.filter { !fresh.contains($0) }).prefix(6))
                            if merged != connections[i].bases { connections[i].bases = merged }
                        }
                    }
                }
            } catch { }
            relayOnline = false
            try? await Task.sleep(nanoseconds: backoff * 1_000_000_000)
            backoff = min(backoff * 2, 60)
        }
    }

    private func apply(full s: MacState) {
        if isLocal { return }
        apply(small: s)
        if let e = s.entries { let gone = Set(deleted); macEntries = e.filter { !gone.contains($0.uid) } }
    }
    private func apply(small s: MacState) {
        if isLocal { return }                       // working in an iPhone library: the Mac's day is not ours
        if let v = s.offsetMs { offsetMs = v }
        if let v = s.labels { labels = v }
        if let v = s.project { project = v }
        if let v = s.sequence { sequence = v }
        if let v = s.day { day = v }
        if let v = s.date { date = v }
        if let v = s.fps, v != fpsId { fpsId = v; TC.setRate(v) }
        if let v = s.projectId { macProjectId = v }
        if let v = s.scene, v != macScene { macScene = v }
        if let v = s.tzOffsetMin { tzOffsetMin = v }
        saveConnectionState()
        let title = [project, sequence].filter { !$0.isEmpty }.joined(separator: " › ")
        if let i = connections.firstIndex(where: { $0.id == activeId }), connections[i].project != title { connections[i].project = title }
    }

    // MARK: markers for editing software (same as the Mac app)
    static func xmlEsc(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;")
    }
    static func oneLine(_ s: String) -> String {
        s.replacingOccurrences(of: "\t", with: " ").replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces)
    }
    /// Adobe Premiere Pro: FCP7 XML sequence with sequence markers
    static func premiereXML(_ list: [Entry], title: String) -> String {
        let frames: [Int] = list.map { TC.frames($0.tc) }
        let hourF: Int = 3600 * TC.fps
        let first: Int = frames.first ?? 0
        let last: Int = frames.last ?? 0
        let start: Int = (first / hourF) * hourF
        let dur: Int = last - start + 60 * TC.fps
        let ntsc: String = abs(TC.realFps - Double(TC.fps)) > 0.001 ? "TRUE" : "FALSE"
        let rate: String = "<rate><timebase>\(TC.fps)</timebase><ntsc>\(ntsc)</ntsc></rate>"
        var markers: [String] = []
        for (i, e) in list.enumerated() {
            let lab = oneLine(e.label), note = oneLine(e.note)
            let mname = lab.isEmpty ? (note.isEmpty ? e.tc : note) : lab
            let comment = lab.isEmpty ? "" : note
            markers.append("    <marker>\n      <name>\(xmlEsc(mname))</name>\n      <comment>\(xmlEsc(comment))</comment>\n      <in>\(frames[i] - start)</in>\n      <out>-1</out>\n    </marker>")
        }
        var x = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE xmeml>\n<xmeml version=\"4\">\n  <sequence id=\"sequence-1\">\n"
        x += "    <name>\(xmlEsc(title))</name>\n    <duration>\(dur)</duration>\n    \(rate)\n"
        x += "    <timecode>\n      \(rate)\n      <string>\(TC.string(start))</string>\n      <frame>\(start)</frame>\n      <displayformat>\(TC.drop > 0 ? "DF" : "NDF")</displayformat>\n    </timecode>\n"
        x += "    <in>-1</in>\n    <out>-1</out>\n    <media>\n      <video>\n        <format>\n          <samplecharacteristics>\n            \(rate)\n"
        x += "            <width>1920</width>\n            <height>1080</height>\n            <anamorphic>FALSE</anamorphic>\n            <pixelaspectratio>square</pixelaspectratio>\n            <fielddominance>none</fielddominance>\n"
        x += "          </samplecharacteristics>\n        </format>\n        <track></track>\n      </video>\n      <audio>\n        <track></track>\n      </audio>\n    </media>\n"
        x += markers.joined(separator: "\n") + "\n  </sequence>\n</xmeml>\n"
        return x
    }
    /// DaVinci Resolve: timeline markers EDL
    static func resolveEDL(_ list: [Entry], title: String, labels: [String]) -> String {
        let colors = ["Red", "Green", "Blue", "Cyan", "Fuchsia", "Yellow", "Cream", "Cocoa"]
        var lines: [String] = ["TITLE: \(oneLine(title))", TC.drop > 0 ? "FCM: DROP FRAME" : "FCM: NON-DROP FRAME", ""]
        for (i, e) in list.enumerated() {
            let f = TC.frames(e.tc)
            let tin = TC.string(f), tout = TC.string(f + 1)
            let idx = labels.firstIndex { $0.lowercased() == e.label.lowercased() }
            let color = idx.map { colors[$0 % colors.count] } ?? "Red"
            let parts = [oneLine(e.label), oneLine(e.note)].filter { !$0.isEmpty }
            let mname = (parts.isEmpty ? e.tc : parts.joined(separator: " - ")).replacingOccurrences(of: "|", with: "/")
            lines.append(String(format: "%03d", i + 1) + "  001      V     C        \(tin) \(tout) \(tin) \(tout)  ")
            lines.append(" |C:ResolveColor\(color) |M:\(mname) |D:1")
            lines.append("")
        }
        return lines.joined(separator: "\n")
    }

    func appBecameActive() {
        UIApplication.shared.isIdleTimerDisabled = keepAwake
        if !(isLocal && localLib?.link == nil), lanTask == nil || !lanOnline || (active?.topic != nil && !relayOnline) { restart() }
        Task { await flush() }
        if isLocal { scheduleSync(0) }
        Task { await checkForUpdate() }
    }
}
