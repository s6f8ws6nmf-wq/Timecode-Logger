import SwiftUI
import UIKit

// MARK: - Libraries on the iPhone
// Same structure as the Mac's .tclib: library › sequences › shoot days › log. Works without the Mac.
// A library can be linked to a paired Mac; then both sides exchange what changed (last change wins):
// every sequence, day and entry carries `m` = time of its last change, deleted entries leave a tombstone.

struct LEntry: Codable, Equatable { var uid: String; var tc: String; var label: String; var note: String; var src: String?; var by: String?; var m: Double; var flag: Bool?; var crew: String? }
struct LDay: Codable, Identifiable, Equatable { var id: String; var label: String; var date: String; var m: Double; var entries: [LEntry]; var tomb: [String: Double] }
struct LSeq: Codable, Identifiable, Equatable { var id: String; var name: String; var m: Double; var days: [LDay] }
struct LLib: Codable, Identifiable, Equatable {
    var id: String
    var name: String
    var fps: String
    var m: Double
    var sequences: [LSeq]
    var curSeq: String?
    var curDay: String?
    var labels: [String]?
    var offsetMs: Double?
    var link: String?          // connection id of the paired Mac it syncs with
    var lastSync: Double?      // iPhone clock: own changes up to here are on the Mac
    var macCursor: Double?     // Mac clock: the Mac's changes up to here are here
    var syncedAt: Double?
}

// wire format of /api/sync (same as src/libsync.js on the Mac)
struct WLib: Codable { var id: String; var name: String; var fps: String; var m: Double }
struct WSeq: Codable { var id: String; var name: String; var m: Double }
struct WDay: Codable { var seq: String; var id: String; var label: String; var date: String?; var m: Double }
struct WEntry: Codable { var seq: String; var day: String; var uid: String; var tc: String; var label: String?; var note: String?; var src: String?; var by: String?; var m: Double; var flag: Bool?; var crew: String? }
struct WDel: Codable { var seq: String; var day: String; var uid: String; var m: Double }
struct WChanges: Codable { var lib: WLib?; var seqs: [WSeq]; var days: [WDay]; var entries: [WEntry]; var dels: [WDel] }
struct WRequest: Encodable { var lib: WLib; var since: Double; var changes: WChanges; var by: String }
struct WResponse: Decodable { var ok: Bool; var error: String?; var now: Double?; var changes: WChanges?; var created: Bool? }

enum LocalIds {
    static func new(_ p: String) -> String { p + String(Int(Date().timeIntervalSince1970 * 1000), radix: 36) + String(Int.random(in: 0..<1_000_000), radix: 36) }
}

extension LLib {
    func changes(since: Double) -> WChanges {
        func newer(_ m: Double) -> Bool { since <= 0 || m > since }
        var ch = WChanges(lib: WLib(id: id, name: name, fps: fps, m: m), seqs: [], days: [], entries: [], dels: [])
        for q in sequences {
            var seqNeeded = newer(q.m)
            for d in q.days {
                var dayNeeded = newer(d.m)
                for e in d.entries where newer(e.m) {
                    ch.entries.append(WEntry(seq: q.id, day: d.id, uid: e.uid, tc: e.tc, label: e.label, note: e.note, src: e.src, by: e.by, m: e.m, flag: e.flag, crew: e.crew))
                    dayNeeded = true
                }
                for (uid, t) in d.tomb where newer(t) { ch.dels.append(WDel(seq: q.id, day: d.id, uid: uid, m: t)); dayNeeded = true }
                if dayNeeded { ch.days.append(WDay(seq: q.id, id: d.id, label: d.label, date: d.date, m: d.m)); seqNeeded = true }
            }
            if seqNeeded { ch.seqs.append(WSeq(id: q.id, name: q.name, m: q.m)) }
        }
        return ch
    }

    /// something changed here that the Mac does not have yet
    var hasPending: Bool {
        guard link != nil else { return false }
        let ls = lastSync ?? -1
        if m > ls { return true }
        for q in sequences {
            if q.m > ls { return true }
            for d in q.days {
                if d.m > ls { return true }
                if d.entries.contains(where: { $0.m > ls }) || d.tomb.values.contains(where: { $0 > ls }) { return true }
            }
        }
        return false
    }

    static func seqIndex(_ seqs: inout [LSeq], _ id: String) -> Int {
        if let i = seqs.firstIndex(where: { $0.id == id }) { return i }
        seqs.append(LSeq(id: id, name: "Sekvencia", m: -1, days: []))
        return seqs.count - 1
    }
    static func dayIndex(_ seqs: inout [LSeq], _ qi: Int, _ id: String) -> Int {
        if let i = seqs[qi].days.firstIndex(where: { $0.id == id }) { return i }
        seqs[qi].days.append(LDay(id: id, label: "Deň", date: "", m: -1, entries: [], tomb: [:]))
        return seqs[qi].days.count - 1
    }

    /// apply the other side's changes – the newer `m` wins
    mutating func merge(_ ch: WChanges) {
        if let l = ch.lib, l.m > m {
            if !l.name.isEmpty { name = l.name }
            if !l.fps.isEmpty { fps = l.fps }
            m = l.m
        }
        var seqs = sequences
        for s in ch.seqs {
            let qi = LLib.seqIndex(&seqs, s.id)
            if s.m > seqs[qi].m { seqs[qi].name = s.name.isEmpty ? seqs[qi].name : s.name; seqs[qi].m = s.m }
        }
        for x in ch.days {
            let qi = LLib.seqIndex(&seqs, x.seq)
            let di = LLib.dayIndex(&seqs, qi, x.id)
            if x.m > seqs[qi].days[di].m {
                if !x.label.isEmpty { seqs[qi].days[di].label = x.label }
                if let dt = x.date, !dt.isEmpty { seqs[qi].days[di].date = dt }
                seqs[qi].days[di].m = x.m
            }
        }
        for x in ch.dels {
            let qi = LLib.seqIndex(&seqs, x.seq)
            let di = LLib.dayIndex(&seqs, qi, x.day)
            if (seqs[qi].days[di].tomb[x.uid] ?? 0) < x.m { seqs[qi].days[di].tomb[x.uid] = x.m }
            if let i = seqs[qi].days[di].entries.firstIndex(where: { $0.uid == x.uid }), seqs[qi].days[di].entries[i].m <= x.m {
                seqs[qi].days[di].entries.remove(at: i)
            }
        }
        for x in ch.entries {
            let qi = LLib.seqIndex(&seqs, x.seq)
            let di = LLib.dayIndex(&seqs, qi, x.day)
            if let t = seqs[qi].days[di].tomb[x.uid], t >= x.m { continue }
            let src = (x.src ?? "").isEmpty ? nil : x.src
            let by = (x.by ?? "").isEmpty ? nil : x.by
            let e = LEntry(uid: x.uid, tc: x.tc, label: x.label ?? "", note: x.note ?? "", src: src, by: by, m: x.m, flag: x.flag == true ? true : nil, crew: x.crew)
            if let i = seqs[qi].days[di].entries.firstIndex(where: { $0.uid == x.uid }) {
                if seqs[qi].days[di].entries[i].m < x.m { seqs[qi].days[di].entries[i] = e }
            } else {
                seqs[qi].days[di].entries.append(e)
            }
        }
        for qi in seqs.indices {
            if seqs[qi].m < 0 { seqs[qi].m = 0 }
            for di in seqs[qi].days.indices {
                if seqs[qi].days[di].m < 0 { seqs[qi].days[di].m = 0 }
                seqs[qi].days[di].entries.sort { $0.tc < $1.tc }
            }
        }
        sequences = seqs
    }
}

// MARK: - Store: working in an iPhone library

extension Store {
    static let defaultLabels = ["PTZ", "CAM A", "CAM B", "CAM C", "CAM D", "IBA ZVUK"]
    var localLibIndex: Int? { libs.firstIndex { $0.id == localLibId } }
    var localLib: LLib? { localLibIndex.map { libs[$0] } }
    var isLocal: Bool { localLibId != nil && localLibIndex != nil }
    var nowMs: Double { Date().timeIntervalSince1970 * 1000 }

    static var libsURL: URL { FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("libraries.json") }
    func loadLibs() {
        if let d = try? Data(contentsOf: Store.libsURL), let l = try? JSONDecoder().decode([LLib].self, from: d) { libs = l }
    }
    func saveLibs() {
        if let d = try? JSONEncoder().encode(libs) { try? d.write(to: Store.libsURL, options: .atomic) }
    }

    /// the first start without a Mac: an empty library to log into right away
    func ensureLocalLibrary() {
        if libs.isEmpty { _ = createLocalLib(name: L("Moja knižnica"), seqName: L("Sekvencia 1"), date: Date()) }
        if let l = libs.last { localLibId = l.id }
    }

    /// published names, buttons and timecode follow the open iPhone library
    func refreshLocal() {
        guard let l = localLib else { return }
        project = l.name
        let q = l.sequences.first { $0.id == l.curSeq } ?? l.sequences.last
        let d = q?.days.first { $0.id == l.curDay } ?? q?.days.last
        sequence = q?.name ?? ""
        day = d?.label ?? ""
        date = d?.date ?? ""
        fpsId = l.fps
        TC.setRate(l.fps)
        labels = l.labels ?? Store.defaultLabels
        offsetMs = l.offsetMs ?? 0
        clockDelta = 0
        tzOffsetMin = TimeZone.current.secondsFromGMT() / -60
        syncText = "čas z hodín iPhonu"
    }

    /// (library, sequence, day) of the open iPhone day
    func curIdx() -> (Int, Int, Int)? {
        guard let li = localLibIndex else { return nil }
        let l = libs[li]
        guard let qi = l.sequences.firstIndex(where: { $0.id == l.curSeq }) ?? (l.sequences.isEmpty ? nil : l.sequences.count - 1) else { return nil }
        let q = l.sequences[qi]
        guard let di = q.days.firstIndex(where: { $0.id == l.curDay }) ?? (q.days.isEmpty ? nil : q.days.count - 1) else { return nil }
        return (li, qi, di)
    }

    var localEntries: [Entry] {
        guard let c = curIdx() else { return [] }
        let (li, qi, di) = c
        let l = libs[li]
        let after = l.link == nil ? Double.infinity : (l.lastSync ?? -1)
        return l.sequences[qi].days[di].entries.map { e in
            Entry(uid: e.uid, tc: e.tc, label: e.label, note: e.note, src: e.src, by: e.by, delivery: e.m > after ? "pending" : nil, ctx: "local", flag: e.flag == true ? true : nil, crew: e.crew)
        }.sorted { TC.frames($0.tc) > TC.frames($1.tc) }
    }

    func localLog(label: String, note: String, tc: String) -> String {
        let uid = LocalIds.new("i")
        guard let c = curIdx() else { return uid }
        let (li, qi, di) = c
        libs[li].sequences[qi].days[di].entries.append(LEntry(uid: uid, tc: tc, label: label, note: note, src: "phone", by: myName.isEmpty ? nil : myName, m: nowMs))
        libs[li].sequences[qi].days[di].entries.sort { $0.tc < $1.tc }
        saveLibs()
        RundownStore.shared.tag(uid: uid, day: libs[li].sequences[qi].days[di].id)
        RundownStore.shared.scheduleSave(seq: libs[li].sequences[qi])
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        scheduleSync()
        return uid
    }

    func localEdit(uid: String, note: String, label: String, tc: String?, flag: Bool? = nil) {
        guard let li = localLibIndex else { return }
        for qi in libs[li].sequences.indices {
            for di in libs[li].sequences[qi].days.indices {
                if let i = libs[li].sequences[qi].days[di].entries.firstIndex(where: { $0.uid == uid }) {
                    libs[li].sequences[qi].days[di].entries[i].note = note
                    libs[li].sequences[qi].days[di].entries[i].label = label
                    if let f = flag { libs[li].sequences[qi].days[di].entries[i].flag = f }   // false se pošle Macu, ktorý vlajku zruší
                    if let t = tc { libs[li].sequences[qi].days[di].entries[i].tc = t }
                    libs[li].sequences[qi].days[di].entries[i].m = nowMs
                    libs[li].sequences[qi].days[di].entries.sort { $0.tc < $1.tc }
                    saveLibs(); scheduleSync()
                    return
                }
            }
        }
    }

    func localDelete(uid: String) {
        guard let li = localLibIndex else { return }
        for qi in libs[li].sequences.indices {
            for di in libs[li].sequences[qi].days.indices {
                if let i = libs[li].sequences[qi].days[di].entries.firstIndex(where: { $0.uid == uid }) {
                    libs[li].sequences[qi].days[di].entries.remove(at: i)
                    libs[li].sequences[qi].days[di].tomb[uid] = nowMs
                    saveLibs(); scheduleSync()
                    UINotificationFeedbackGenerator().notificationOccurred(.warning)
                    return
                }
            }
        }
    }

    // timecode of an iPhone library: iPhone clock (time of day) + its own offset
    func setLocalTC(frames f: Int) {
        let dayMs = 86_400_000.0
        let local = nowMs - Double(tzOffsetMin) * 60000
        let msOfDay = (local.truncatingRemainder(dividingBy: dayMs) + dayMs).truncatingRemainder(dividingBy: dayMs)
        var off = (Double(f) * 1000 / TC.realFps - msOfDay).truncatingRemainder(dividingBy: dayMs)
        if off > dayMs / 2 { off -= dayMs }
        if off < -dayMs / 2 { off += dayMs }
        offsetMs = off
        if let li = localLibIndex { libs[li].offsetMs = off; saveLibs() }
    }
    func setLocalTimeOfDay() {
        offsetMs = 0
        if let li = localLibIndex { libs[li].offsetMs = 0; saveLibs() }
    }
    /// frame rate: of the iPhone library, or of the library open on the Mac (every device follows it)
    func setFps(_ id: String) async -> String? {
        guard TC.rates[id] != nil else { return L("Neznáma snímková frekvencia.") }
        if isLocal, let li = localLibIndex {
            libs[li].fps = id
            libs[li].m = nowMs                    // linked library: the Mac gets the new rate with the next sync
            saveLibs(); refreshLocal(); scheduleSync()
            return nil
        }
        do {
            let r: ActionResult = try await macAPI("POST", "/api/fps", body: ["fps": id, "by": myName])
            if !r.ok { return r.error ?? L("Na Macu sa to nepodarilo.") }
            fpsId = id; TC.setRate(id)
            return nil
        } catch { return error.localizedDescription }
    }
    func setLocalLabels(_ l: [String]) {
        labels = l
        if let li = localLibIndex { libs[li].labels = l; saveLibs() }
    }

    // MARK: library management on the iPhone
    func createLocalLib(name: String, seqName: String, date: Date) -> String {
        let t = nowMs
        let day = LDay(id: LocalIds.new("d"), label: L("Deň") + " 0", date: Fmt.iso(date), m: t, entries: [], tomb: [:])
        let seq = LSeq(id: LocalIds.new("q"), name: seqName, m: t, days: [day])
        let lib = LLib(id: LocalIds.new("l"), name: name, fps: fpsId.isEmpty ? "25" : fpsId, m: t, sequences: [seq], curSeq: seq.id, curDay: day.id,
                       labels: labels.isEmpty ? Store.defaultLabels : labels, offsetMs: 0, link: nil, lastSync: nil, macCursor: nil, syncedAt: nil)
        libs.append(lib)
        saveLibs()
        return lib.id
    }
    func addLocalSeq(libId: String, name: String, date: Date) -> (String, String)? {
        guard let li = libs.firstIndex(where: { $0.id == libId }) else { return nil }
        let t = nowMs
        let day = LDay(id: LocalIds.new("d"), label: L("Deň") + " 0", date: Fmt.iso(date), m: t, entries: [], tomb: [:])
        let seq = LSeq(id: LocalIds.new("q"), name: name, m: t, days: [day])
        libs[li].sequences.append(seq)
        saveLibs(); scheduleSync()
        return (seq.id, day.id)
    }
    func addLocalDay(libId: String, seqId: String, label: String, date: Date) -> String? {
        guard let li = libs.firstIndex(where: { $0.id == libId }), let qi = libs[li].sequences.firstIndex(where: { $0.id == seqId }) else { return nil }
        let day = LDay(id: LocalIds.new("d"), label: label, date: Fmt.iso(date), m: nowMs, entries: [], tomb: [:])
        libs[li].sequences[qi].days.append(day)
        saveLibs(); scheduleSync()
        return day.id
    }
    func editLocalDay(libId: String, seqId: String, dayId: String, label: String, date: Date) {
        guard let li = libs.firstIndex(where: { $0.id == libId }), let qi = libs[li].sequences.firstIndex(where: { $0.id == seqId }),
              let di = libs[li].sequences[qi].days.firstIndex(where: { $0.id == dayId }) else { return }
        if !label.isEmpty { libs[li].sequences[qi].days[di].label = label }
        libs[li].sequences[qi].days[di].date = Fmt.iso(date)
        libs[li].sequences[qi].days[di].m = nowMs
        saveLibs()
        if localLibId == libId { refreshLocal() }
        scheduleSync()
    }
    func nextLocalDayLabel(libId: String, seqId: String) -> String {
        guard let q = libs.first(where: { $0.id == libId })?.sequences.first(where: { $0.id == seqId }) else { return L("Deň") + " 0" }
        let nums = q.days.compactMap { d -> Int? in
            let digits = d.label.reversed().prefix { $0.isNumber }
            return digits.isEmpty ? nil : Int(String(digits.reversed()))
        }
        return L("Deň") + " \((nums.max() ?? -1) + 1)"
    }
    func deleteLocalLib(_ id: String) {
        libs.removeAll { $0.id == id }
        saveLibs()
        if localLibId == id {
            if connections.isEmpty { ensureLocalLibrary(); refreshLocal(); restart() } else { openMacMode() }
        }
    }

    /// log into this iPhone day from now on
    func openLocal(libId: String, seq: String, day: String) {
        guard let li = libs.firstIndex(where: { $0.id == libId }) else { return }
        if !isLocal { saveConnectionState() }
        libs[li].curSeq = seq
        libs[li].curDay = day
        saveLibs()
        localLibId = libId
        if let link = libs[li].link, connections.contains(where: { $0.id == link }) {
            if activeId != link { activeId = link }
            restart()
        } else {
            stopLoops()
        }
        refreshLocal()
        scheduleSync(0)
    }
    /// back to logging into the day that is open on the Mac
    func openMacMode() {
        localLibId = nil
        loadConnectionState()
        restart()
    }

    func linkLocal(libId: String, connId: String) {
        guard let li = libs.firstIndex(where: { $0.id == libId }) else { return }
        libs[li].link = connId
        libs[li].lastSync = nil
        libs[li].macCursor = nil
        saveLibs()
        let l = libs[li]
        let q = l.sequences.first { $0.id == l.curSeq } ?? l.sequences.last
        let d = q?.days.first { $0.id == l.curDay } ?? q?.days.last
        openLocal(libId: libId, seq: q?.id ?? "", day: d?.id ?? "")
        syncStatus = L("Pripájam sa k Macu…")
    }
    func unlinkLocal(libId: String) {
        guard let li = libs.firstIndex(where: { $0.id == libId }) else { return }
        libs[li].link = nil
        saveLibs()
        if localLibId == libId { stopLoops() }
        syncStatus = ""
    }

    /// keep a library of the Mac on the iPhone too (works without the Mac, syncs when it is reachable)
    func takeOffline(id: String, name: String) {
        guard let c = activeId else { return }
        if libs.contains(where: { $0.id == id }) {
            if let li = libs.firstIndex(where: { $0.id == id }) { libs[li].link = c; saveLibs() }
        } else {
            libs.append(LLib(id: id, name: name, fps: fpsId, m: 0, sequences: [], curSeq: nil, curDay: nil, labels: labels, offsetMs: offsetMs,
                             link: c, lastSync: nil, macCursor: nil, syncedAt: nil))
            saveLibs()
        }
        Task { await syncLibrary(id) }
    }

    // MARK: sync with the linked Mac
    func scheduleSync(_ delay: Double = 1.5) { syncDue = Date().addingTimeInterval(delay) }

    /// every 3 s from the store timer: changes go out soon, the Mac's changes are fetched regularly
    func localTick() {
        guard let l = localLib, let link = l.link, link == activeId else { return }
        syncTick += 1
        let due = syncDue.map { $0 <= Date() } ?? false
        let periodic = lanOnline ? syncTick % 2 == 0 : syncTick % 20 == 0       // Wi‑Fi every 6 s, internet every minute
        guard due || periodic else { return }
        if !lanOnline && !relayOnline { syncStatus = L("Mac je nedostupný – zápisy čakajú v iPhone"); return }
        syncDue = nil
        Task { await syncLibrary(l.id) }
    }

    func syncLibrary(_ id: String) async {
        guard !syncing, let li = libs.firstIndex(where: { $0.id == id }), let link = libs[li].link, link == activeId, active != nil else { return }
        syncing = true
        defer { syncing = false }
        let start = nowMs
        let lib = libs[li]
        let req = WRequest(lib: WLib(id: lib.id, name: lib.name, fps: lib.fps, m: lib.m), since: lib.macCursor ?? 0,
                           changes: lib.changes(since: lib.lastSync ?? 0), by: myName)
        guard let body = try? JSONEncoder().encode(req) else { return }
        do {
            let r: WResponse = try await macAPIData("POST", "/api/sync", body)
            guard r.ok else { syncStatus = r.error ?? L("Synchronizácia sa nepodarila."); return }
            guard let i = libs.firstIndex(where: { $0.id == id }) else { return }
            if let ch = r.changes { libs[i].merge(ch) }
            if libs[i].curSeq == nil || !libs[i].sequences.contains(where: { $0.id == libs[i].curSeq }) {
                libs[i].curSeq = libs[i].sequences.last?.id
                libs[i].curDay = libs[i].sequences.last?.days.last?.id
            }
            if let n = r.now { libs[i].macCursor = n }
            libs[i].lastSync = start
            libs[i].syncedAt = nowMs
            saveLibs()
            if localLibId == id { refreshLocal() }
            let f = DateFormatter(); f.dateFormat = "HH:mm:ss"
            syncStatus = L("Synchronizované s Macom") + " " + f.string(from: Date())
        } catch {
            syncStatus = error.localizedDescription
        }
    }
}

// MARK: - Views: the iPhone's libraries

enum NewLocal: Identifiable {
    case library
    case sequence(String)
    case day(String, String)
    var id: String {
        switch self {
        case .library: return "L"
        case .sequence(let l): return "S" + l
        case .day(let l, let q): return "D" + l + q
        }
    }
}

struct LocalLibView: View {
    @EnvironmentObject var store: Store
    let libId: String
    var onOpen: () -> Void
    @State private var newItem: NewLocal?
    @State private var confirmDelete = false
    @State private var pairing = false
    @State private var fileURL: ShareItem?

    var body: some View {
        if let l = store.libs.first(where: { $0.id == libId }) {
            GlassList {
                Section(header: Text(LK("Sekvencie"))) {
                    ForEach(l.sequences.reversed()) { q in
                        NavigationLink(value: LibRoute.localSeq(libId, q.id)) {
                            Row2(title: q.name,
                                 subtitle: Fmt.plural(q.days.count, "výrobný deň", "výrobné dni", "výrobných dní") + " · " + Fmt.entries(q.days.reduce(0) { $0 + $1.entries.count }),
                                 current: store.localLibId == libId && q.id == l.curSeq, badge: L("OTVORENÉ"))
                        }
                    }
                    Button { newItem = .sequence(libId) } label: { Label(LK("Nová sekvencia"), systemImage: "plus.circle.fill") }
                }
                syncSection(l)
                Section(footer: Text(LK("Súbor .tclib otvorí aplikácia na Macu (napr. cez iCloud Drive alebo AirDrop)."))) {
                    Button { if let u = store.exportLibraryFile(libId) { fileURL = ShareItem(url: u) } } label: {
                        Label(LK("Uložiť ako súbor .tclib (iCloud, AirDrop…)"), systemImage: "square.and.arrow.up")
                    }
                }
                Section {
                    Button(role: .destructive) { confirmDelete = true } label: { Label(LK("Vymazať knižnicu z iPhonu"), systemImage: "trash") }
                }
            }
            .navigationTitle(l.name)
            .navigationBarTitleDisplayMode(.inline)
            .sheet(item: $newItem) { item in NewLocalView(item: item, onCreated: onOpen).environmentObject(store) }
            .sheet(isPresented: $pairing) { PairView(onDone: { pairing = false }).environmentObject(store) }
            .sheet(item: $fileURL) { item in ShareSheet(items: [item.url]) }
            .confirmationDialog(L("Vymazať knižnicu z iPhonu?"), isPresented: $confirmDelete, titleVisibility: .visible) {
                Button(LK("Vymazať"), role: .destructive) { store.deleteLocalLib(libId) }
            } message: { Text(LK("Na Macu ostane, ak bola synchronizovaná.")) }
        } else {
            Text(LK("Knižnica sa nenašla.")).foregroundColor(.secondary)
        }
    }

    @ViewBuilder private func syncSection(_ l: LLib) -> some View {
        Section(header: Text(LK("Synchronizácia s Macom")),
                footer: Text(LK("Prepojená knižnica sa sama synchronizuje s Macom (Wi‑Fi aj internet). Bez Macu sa zapisuje do iPhonu a pošle sa, keď bude Mac dostupný."))) {
            if let link = l.link, let c = store.connections.first(where: { $0.id == link }) {
                Label(c.project.isEmpty ? c.name : c.name + " · " + c.project, systemImage: "laptopcomputer")
                if store.localLibId == libId && !store.syncStatus.isEmpty {
                    Text(store.syncStatus).font(.footnote).foregroundColor(.secondary)
                }
                Button { Task { await syncNow() } } label: { Label(LK("Synchronizovať teraz"), systemImage: "arrow.triangle.2.circlepath") }
                Button(role: .destructive) { store.unlinkLocal(libId: libId) } label: { Label(LK("Zrušiť prepojenie s Macom"), systemImage: "link.badge.plus") }
            } else if store.connections.isEmpty {
                Button { pairing = true } label: { Label(LK("Spárovať s Macom (QR kód)"), systemImage: "qrcode.viewfinder") }
            } else {
                Menu {
                    ForEach(store.connections) { c in
                        Button(c.name + (c.project.isEmpty ? "" : " · " + c.project)) { store.linkLocal(libId: libId, connId: c.id) }
                    }
                } label: { Label(LK("Prepojiť s Macom…"), systemImage: "link") }
            }
        }
    }

    private func syncNow() async {
        if store.localLibId != libId, let l = store.libs.first(where: { $0.id == libId }) {
            store.openLocal(libId: libId, seq: l.curSeq ?? l.sequences.last?.id ?? "", day: l.curDay ?? l.sequences.last?.days.last?.id ?? "")
        }
        for _ in 0..<20 where !(store.lanOnline || store.relayOnline) { try? await Task.sleep(nanoseconds: 300_000_000) }
        await store.syncLibrary(libId)
    }
}

struct LocalSeqView: View {
    @EnvironmentObject var store: Store
    let libId: String
    let seqId: String
    var onOpen: () -> Void
    @State private var newItem: NewLocal?
    @State private var shareItems: ShareItems?
    @State private var error: String?
    @State private var editDay: DayEdit?

    var body: some View {
        if let l = store.libs.first(where: { $0.id == libId }), let q = l.sequences.first(where: { $0.id == seqId }) {
            GlassList {
                if let e = error { Section { Text(e).foregroundColor(.orange).font(.footnote) } }
                Section(header: Text(LK("Výrobné dni")), footer: Text(LK("Ťuknutím na deň doň budete zapisovať."))) {
                    ForEach(q.days.reversed()) { d in
                        HStack {
                            Button {
                                store.openLocal(libId: libId, seq: seqId, day: d.id)
                                UINotificationFeedbackGenerator().notificationOccurred(.success)
                                onOpen()
                            } label: {
                                Row2(title: d.label, subtitle: Fmt.day(d.date) + " · " + Fmt.entries(d.entries.count),
                                     current: store.localLibId == libId && l.curSeq == seqId && l.curDay == d.id, badge: L("OTVORENÉ"))
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            Button { editDay = DayEdit(id: d.id, seqId: seqId, label: d.label, date: d.date, libId: libId) } label: {
                                Image(systemName: "pencil").font(.title3)
                            }
                            .buttonStyle(.borderless)
                            .padding(.leading, 8)
                        }
                    }
                }
                Section {
                    Button { newItem = .day(libId, seqId) } label: { Label(LK("Nový výrobný deň"), systemImage: "plus.circle.fill") }
                    Menu {
                        Picker(LK("Čo exportovať"), selection: $store.exportFilter) {
                            Text(LK("Všetko")).tag("all"); Text(LK("Iba klapky")).tag("slates"); Text(LK("Iba logy bez klapiek")).tag("logs")
                        }
                        Button(LK("Poznámky (TXT)")) { export(l, q, "txt") }
                        Button(LK("Avid markery (TXT)")) { export(l, q, "avid") }
                        Button(LK("Tabuľka (CSV / Excel)")) { export(l, q, "csv") }
                        Button(LK("Adobe Premiere Pro (XML)")) { export(l, q, "premiere") }
                        Button(LK("DaVinci Resolve (EDL)")) { export(l, q, "resolve") }
                    } label: { Label(LK("Exportovať celú sekvenciu (súbor za každý deň)"), systemImage: "square.and.arrow.up.on.square") }
                }
            }
            .navigationTitle(q.name)
            .navigationBarTitleDisplayMode(.inline)
            .sheet(item: $newItem) { item in NewLocalView(item: item, onCreated: onOpen).environmentObject(store) }
            .sheet(item: $shareItems) { item in ShareSheet(items: item.urls) }
            .sheet(item: $editDay) { t in EditDayView(target: t).environmentObject(store) }
        } else {
            Text(LK("Sekvencia sa nenašla.")).foregroundColor(.secondary)
        }
    }

    private func export(_ l: LLib, _ q: LSeq, _ kind: String) {
        var urls: [URL] = []
        for d in q.days where !d.entries.isEmpty {
            let list = d.entries.map { Entry(uid: $0.uid, tc: $0.tc, label: $0.label, note: $0.note, src: $0.src, by: $0.by, delivery: nil, ctx: nil, flag: $0.flag == true ? true : nil, crew: $0.crew) }
            if let u = store.exportFile(kind, entries: list, project: l.name, sequence: q.name, day: d.label, date: d.date) { urls.append(u) }
        }
        if urls.isEmpty { error = L("Žiadne zápisy na export.") } else { shareItems = ShareItems(urls: urls) }
    }
}

struct NewLocalView: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    let item: NewLocal
    var onCreated: () -> Void
    @State private var name = ""
    @State private var seqName = ""
    @State private var date = Date()

    private var title: String {
        switch item {
        case .library: return L("Nová knižnica v iPhone")
        case .sequence: return L("Nová sekvencia")
        case .day: return L("Nový výrobný deň")
        }
    }

    var body: some View {
        NavigationView {
            GlassForm {
                Section(footer: Text(LK("Vytvorí sa v iPhone a hneď doň budete zapisovať. Neskôr ju môžete prepojiť s Macom."))) {
                    switch item {
                    case .library:
                        TextField(LK("Názov knižnice (napr. HOTEL SK)"), text: $name)
                        TextField(LK("Prvá sekvencia (napr. Epizóda 1)"), text: $seqName)
                        DatePicker(L("Dátum prvého dňa"), selection: $date, displayedComponents: .date)
                    case .sequence:
                        TextField(LK("Názov sekvencie (napr. HOTEL SK – Epizóda 3)"), text: $name)
                        DatePicker(L("Dátum prvého dňa"), selection: $date, displayedComponents: .date)
                    case .day:
                        TextField(LK("Názov dňa (napr. Deň 2)"), text: $name)
                        DatePicker(L("Dátum"), selection: $date, displayedComponents: .date)
                    }
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(LK("Zrušiť")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(LK("Vytvoriť")) { create() }.font(.body.bold())
                        .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            .onAppear {
                if case .day(let l, let q) = item, name.isEmpty { name = store.nextLocalDayLabel(libId: l, seqId: q) }
                if case .library = item, seqName.isEmpty { seqName = L("Sekvencia 1") }
            }
        }
        .themed()
    }

    private func create() {
        let n = name.trimmingCharacters(in: .whitespaces)
        switch item {
        case .library:
            let s = seqName.trimmingCharacters(in: .whitespaces)
            let id = store.createLocalLib(name: n, seqName: s.isEmpty ? L("Sekvencia 1") : s, date: date)
            if let l = store.libs.first(where: { $0.id == id }) { store.openLocal(libId: id, seq: l.curSeq ?? "", day: l.curDay ?? "") }
        case .sequence(let libId):
            if let r = store.addLocalSeq(libId: libId, name: n, date: date) { store.openLocal(libId: libId, seq: r.0, day: r.1) }
        case .day(let libId, let seqId):
            if let d = store.addLocalDay(libId: libId, seqId: seqId, label: n, date: date) { store.openLocal(libId: libId, seq: seqId, day: d) }
        }
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        dismiss()
        onCreated()
    }
}

// MARK: - Edit a shoot day (name and date) – in an iPhone library or on the Mac

struct DayEdit: Identifiable { let id: String; let seqId: String; let label: String; let date: String; let libId: String? }

struct EditDayView: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    let target: DayEdit
    var onSaved: () -> Void = {}
    @State private var label = ""
    @State private var date = Date()
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationView {
            GlassForm {
                Section {
                    TextField(LK("Názov dňa (napr. Deň 2)"), text: $label)
                    DatePicker(L("Dátum"), selection: $date, displayedComponents: .date)
                }
                if let e = error { Section { Text(e).foregroundColor(.orange).font(.footnote) } }
            }
            .navigationTitle(LK("Upraviť výrobný deň"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(LK("Zrušiť")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else {
                        Button(LK("Uložiť")) { Task { await save() } }.font(.body.bold())
                            .disabled(label.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
            .onAppear {
                label = target.label
                date = Fmt.date(target.date) ?? Date()
            }
        }
        .themed()
    }

    private func save() async {
        let name = label.trimmingCharacters(in: .whitespaces)
        if let lib = target.libId {
            store.editLocalDay(libId: lib, seqId: target.seqId, dayId: target.id, label: name, date: date)
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            dismiss(); onSaved()
            return
        }
        busy = true
        defer { busy = false }
        do {
            let r: ActionResult = try await store.macAPI("POST", "/api/day/edit", body: ["seq": target.seqId, "day": target.id, "label": name, "date": Fmt.iso(date), "by": store.myName])
            if r.ok { UINotificationFeedbackGenerator().notificationOccurred(.success); dismiss(); onSaved() }
            else { error = r.error ?? L("Deň sa nepodarilo upraviť.") }
        } catch { self.error = error.localizedDescription }
    }
}

// MARK: - Library files (.tclib) – open one from Files / iCloud Drive, save one for the Mac

struct LibFileError: LocalizedError { let message: String; var errorDescription: String? { message } }

extension Store {
    /// Opens a .tclib saved by the Mac (e.g. in iCloud Drive). A library already on the iPhone (same id) is merged
    /// with it (newer changes win); otherwise it becomes a new iPhone library. Returns its id.
    func importLibraryFile(_ url: URL) throws -> String {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        var data: Data?
        var coordErr: NSError?
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &coordErr) { u in data = try? Data(contentsOf: u) }
        guard let d = data else { throw LibFileError(message: L("Súbor sa nepodarilo načítať.") + (coordErr.map { " " + $0.localizedDescription } ?? "")) }
        guard let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any], (o["kind"] as? String) == "library" else {
            throw LibFileError(message: L("Toto nie je knižnica Timecode Logger (.tclib)."))
        }
        func num(_ v: Any?) -> Double { (v as? NSNumber)?.doubleValue ?? 0 }
        func str(_ v: Any?) -> String { (v as? String) ?? "" }
        let id = (o["id"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? LocalIds.new("l")
        let fps = (o["fps"] as? String) ?? (o["fps"] as? NSNumber)?.stringValue ?? "25"
        let name = str(o["name"]).isEmpty ? url.deletingPathExtension().lastPathComponent : str(o["name"])
        var ch = WChanges(lib: WLib(id: id, name: name, fps: fps, m: num(o["m"])), seqs: [], days: [], entries: [], dels: [])
        for q in (o["sequences"] as? [[String: Any]]) ?? [] {
            let qid = str(q["id"]); if qid.isEmpty { continue }
            ch.seqs.append(WSeq(id: qid, name: str(q["name"]), m: num(q["m"])))
            for day in (q["days"] as? [[String: Any]]) ?? [] {
                let did = str(day["id"]); if did.isEmpty { continue }
                ch.days.append(WDay(seq: qid, id: did, label: str(day["label"]), date: day["date"] as? String, m: num(day["m"])))
                for e in (day["entries"] as? [[String: Any]]) ?? [] {
                    let uid = str(e["uid"]); if uid.isEmpty { continue }
                    ch.entries.append(WEntry(seq: qid, day: did, uid: uid, tc: str(e["tc"]), label: e["label"] as? String, note: e["note"] as? String,
                                             src: e["src"] as? String, by: e["by"] as? String, m: num(e["m"])))
                }
                for (uid, t) in (day["tomb"] as? [String: Any]) ?? [:] { ch.dels.append(WDel(seq: qid, day: did, uid: uid, m: num(t))) }
            }
        }
        if ch.seqs.isEmpty { throw LibFileError(message: L("Knižnica je prázdna.")) }
        let cur = o["current"] as? [String: Any]
        if let i = libs.firstIndex(where: { $0.id == id }) {
            libs[i].merge(ch)
        } else {
            var l = LLib(id: id, name: name, fps: fps, m: -1, sequences: [], curSeq: cur?["seq"] as? String, curDay: cur?["day"] as? String,
                         labels: labels.isEmpty ? Store.defaultLabels : labels, offsetMs: 0, link: nil, lastSync: nil, macCursor: nil, syncedAt: nil)
            l.merge(ch)
            if l.m < 0 { l.m = 0 }
            libs.append(l)
        }
        guard let i = libs.firstIndex(where: { $0.id == id }) else { return id }
        if !libs[i].sequences.contains(where: { $0.id == libs[i].curSeq }) {
            libs[i].curSeq = libs[i].sequences.last?.id
            libs[i].curDay = libs[i].sequences.last?.days.last?.id
        }
        saveLibs()
        let l = libs[i]
        let q = l.sequences.first { $0.id == l.curSeq } ?? l.sequences.last
        let dd = q?.days.first { $0.id == l.curDay } ?? q?.days.last
        openLocal(libId: id, seq: q?.id ?? "", day: dd?.id ?? "")
        return id
    }

    /// The library as a .tclib file (the Mac app opens it) – to save to Files / iCloud Drive or send by AirDrop.
    func exportLibraryFile(_ id: String) -> URL? {
        guard let l = libs.first(where: { $0.id == id }) else { return nil }
        var seqs: [[String: Any]] = []
        for q in l.sequences {
            var days: [[String: Any]] = []
            for d in q.days {
                let entries: [[String: Any]] = d.entries.map { e in
                    var x: [String: Any] = ["uid": e.uid, "tc": e.tc, "label": e.label, "note": e.note, "m": e.m]
                    if let s = e.src { x["src"] = s }
                    if let b = e.by { x["by"] = b }
                    return x
                }
                days.append(["id": d.id, "label": d.label, "date": d.date, "m": d.m, "entries": entries, "transcript": [Any](), "suggestions": [Any](), "tomb": d.tomb])
            }
            seqs.append(["id": q.id, "name": q.name, "m": q.m, "days": days])
        }
        let iso = ISO8601DateFormatter().string(from: Date())
        let o: [String: Any] = ["app": "TimecodeLogger", "kind": "library", "version": 2, "fps": l.fps, "id": l.id, "name": l.name,
                                "created": iso, "modified": iso, "m": l.m, "current": ["seq": l.curSeq ?? "", "day": l.curDay ?? ""], "sequences": seqs]
        guard let data = try? JSONSerialization.data(withJSONObject: o, options: [.prettyPrinted]) else { return nil }
        let safe = l.name.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-").trimmingCharacters(in: .whitespaces)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent((safe.isEmpty ? "Knižnica" : safe) + ".tclib")
        do { try data.write(to: url, options: .atomic); return url } catch { return nil }
    }
}
