import SwiftUI
import UniformTypeIdentifiers

// Scenario (Rundown Companion .rundown) in an iPhone library – works without the Mac.
// The file is opened from Files / iCloud, scenes of the day are listed, entries get the chosen scene and the log is
// written back into the file with the same rules as the Mac (src/main.js patchRundownJson): only `log` of the scenes and
// our KLAPKA blocks change, everything else (also unknown fields) stays. The file is re-read right before writing.

struct RScene: Identifiable, Equatable {
    var id: String
    var time: String
    var title: String
    var cut: Bool
    var day: String = ""       // label of the scenario day (headers when several days are listed together)
}

struct RLink: Codable, Equatable {
    var name: String
    var bookmark: Data
    var own: Bool?          // file received from Rundown Companion (Documents/Rundown)
    var cloud: String?      // path of the file in the cloud (RUNDOWN APPS/…); logs are written back there
}

/// scenario sent from Rundown Companion on this iPhone, waiting for the user's choice
struct RIncoming: Identifiable {
    let id = UUID()
    let title: String
    let data: Data
    let scenes: Int
    var cloud: String? = nil
}

private struct RState: Codable {
    var links: [String: RLink] = [:]            // sequence id → scenario file
    var scene: [String: String] = [:]           // day id → chosen scene id
    var entryScene: [String: String] = [:]      // entry uid → scene id
    var dayRd: [String: String]?                // iPhone day id → scenario day id (optional: older files lack it)
}

final class RundownStore: ObservableObject {
    static let shared = RundownStore()
    @Published private var st = RState()
    @Published var message = ""
    @Published var incoming: RIncoming?
    static var inbox: URL { FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("Rundown", isDirectory: true) }
    private var saveItem: DispatchWorkItem?

    private var stateURL: URL { FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("rundown-links.json") }

    init() {
        if let d = try? Data(contentsOf: stateURL), let s = try? JSONDecoder().decode(RState.self, from: d) { st = s }
    }
    private func persist() { if let d = try? JSONEncoder().encode(st) { try? d.write(to: stateURL, options: .atomic) } }

    func link(_ seqId: String) -> RLink? { st.links[seqId] }
    func sceneId(day: String) -> String { st.scene[day] ?? "" }
    func setScene(day: String, id: String) { st.scene[day] = id; persist() }
    func unlink(_ seqId: String) { st.links[seqId] = nil; persist() }

    // MARK: file access
    private func resolve(_ l: RLink) -> URL? {
        // scenario sent from Rundown Companion lives in our Documents (the container path changes with every app update)
        let own = Self.inbox.appendingPathComponent(l.name)
        if l.own == true { return FileManager.default.fileExists(atPath: own.path) ? own : nil }
        var stale = false
        return try? URL(resolvingBookmarkData: l.bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &stale)
    }
    private func readFile(_ url: URL) throws -> Data {
        let ok = url.startAccessingSecurityScopedResource(); defer { if ok { url.stopAccessingSecurityScopedResource() } }
        var err: NSError?; var out: Data?; var inner: Error?
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &err) { u in
            do { out = try Data(contentsOf: u) } catch { inner = error }
        }
        if let e = err ?? (inner as NSError?) { throw e }
        guard let d = out else { throw CocoaError(.fileReadUnknown) }
        return d
    }
    private func writeFile(_ url: URL, _ data: Data) throws {
        let ok = url.startAccessingSecurityScopedResource(); defer { if ok { url.stopAccessingSecurityScopedResource() } }
        var err: NSError?; var inner: Error?
        NSFileCoordinator().coordinate(writingItemAt: url, options: .forReplacing, error: &err) { u in
            do { try data.write(to: u, options: .atomic) } catch { inner = error }
        }
        if let e = err ?? (inner as NSError?) { throw e }
    }

    /// the user picked a file in Files
    func attach(url: URL, seqId: String) -> Bool {
        do {
            let ok = url.startAccessingSecurityScopedResource(); defer { if ok { url.stopAccessingSecurityScopedResource() } }
            let d = try readFile(url)
            guard let j = try JSONSerialization.jsonObject(with: d) as? [String: Any], j["days"] is [Any] else {
                message = L("Súbor nie je scenár Rundown Companion."); return false
            }
            let b = try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
            st.links[seqId] = RLink(name: url.lastPathComponent, bookmark: b); persist()
            message = ""
            return true
        } catch { message = error.localizedDescription; return false }
    }

    // MARK: scenario from Rundown Companion – tclogger://scenario?n=<title>&d=<base64url(zlib(JSON))>
    /// nothing is stored here; the user first chooses where the scenario belongs (any app can open the URL)
    func receive(_ url: URL) {
        guard url.scheme == "tclogger", url.host == "scenario", let q = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return }
        var b = (q.first { $0.name == "d" }?.value ?? "").replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while b.count % 4 != 0 { b += "=" }
        guard b.count < 4_000_000, let z = Data(base64Encoded: b), let d = try? (z as NSData).decompressed(using: .zlib) as Data,
              let j = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any], (j["format"] as? String) == "rundown-companion", let days = j["days"] as? [[String: Any]] else {
            message = L("Scenár z Rundown Companion sa nepodarilo prečítať."); return
        }
        let n = days.reduce(0) { $0 + ((($1["blocks"] as? [Any]) ?? []).count) }
        let t = ((j["title"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        incoming = RIncoming(title: t.isEmpty ? L("Scenár") : String(t.prefix(80)), data: d, scenes: n)
    }

    /// stores the scenario and links it to the sequence; logs already written into an older copy of the same scenario are written again
    func accept(_ i: RIncoming, seq: LSeq) {
        let safe = i.title.components(separatedBy: CharacterSet(charactersIn: "/\\:?%*|\"<>")).joined(separator: "-")
        let name = safe + " " + String(seq.id.suffix(6)) + ".rundown"
        do {
            try FileManager.default.createDirectory(at: Self.inbox, withIntermediateDirectories: true)
            try i.data.write(to: Self.inbox.appendingPathComponent(name), options: .atomic)
            st.links[seq.id] = RLink(name: name, bookmark: Data(), own: true, cloud: i.cloud); persist()
            message = ""
            saveNow(seq: seq)
        } catch { message = error.localizedDescription }
        incoming = nil
    }

    // MARK: scenes
    private func fold(_ s: String) -> String { s.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil).trimmingCharacters(in: .whitespaces) }

    /// scenes of the scenario day that belongs to this iPhone day (paired by the stored link, then by date, then by name);
    /// when no scenario day fits, all days are listed one after another with the day name
    func scenes(seqId: String, day: LDay) -> [RScene] {
        guard let l = st.links[seqId], let u = resolve(l), let d = try? readFile(u),
              let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any], let days = j["days"] as? [[String: Any]] else { return [] }
        let mapped = st.dayRd?[day.id]
        let pick = days.filter { ($0["id"] as? String) == mapped && mapped != nil }
        let byDate = days.filter { !day.date.isEmpty && ($0["date"] as? String) == day.date }
        let byName = days.filter { fold(($0["label"] as? String) ?? "") == fold(day.label) && !day.label.isEmpty }
        let use = !pick.isEmpty ? pick : (byDate.count == 1 ? byDate : (byName.count == 1 ? byName : days))
        var out: [RScene] = []
        for dd in use {
            let dl = (dd["label"] as? String) ?? ""
            for b in (dd["blocks"] as? [[String: Any]]) ?? [] {
                let t = b["type"] as? String ?? ""
                guard t == "scene" || t == "tmz", let id = b["id"] as? String else { continue }
                out.append(RScene(id: id, time: b["time"] as? String ?? "", title: b["title"] as? String ?? "", cut: (b["status"] as? String) == "cut", day: dl))
            }
        }
        return out
    }

    /// every production day of the scenario becomes a day of the iPhone sequence (an empty day is reused, existing ones are paired by date or name)
    @MainActor
    func syncDays(store: Store, libId: String, seqId: String) {
        guard let l = st.links[seqId], let u = resolve(l), let d = try? readFile(u),
              let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any], let days = j["days"] as? [[String: Any]] else { return }
        var map = st.dayRd ?? [:]
        for rd in days {
            guard let rid = (rd["id"] as? String), let q = store.libs.first(where: { $0.id == libId })?.sequences.first(where: { $0.id == seqId }) else { continue }
            if q.days.contains(where: { map[$0.id] == rid }) { continue }
            let label = (rd["label"] as? String) ?? "", date = (rd["date"] as? String) ?? ""
            let free = q.days.filter { map[$0.id] == nil }
            let cand = free.first(where: { !date.isEmpty && $0.date == date }) ?? free.first(where: { !label.isEmpty && fold($0.label) == fold(label) }) ?? free.first(where: { $0.entries.isEmpty })
            let dt = Fmt.date(date) ?? Fmt.date(cand?.date) ?? Date()
            if let c = cand {
                if c.entries.isEmpty { store.editLocalDay(libId: libId, seqId: seqId, dayId: c.id, label: label, date: dt) }
                map[c.id] = rid
            } else if let nid = store.addLocalDay(libId: libId, seqId: seqId, label: label.isEmpty ? L("Deň") : label, date: dt) {
                map[nid] = rid
            }
        }
        st.dayRd = map; persist()
    }
    /// the iPhone day to open: today's, else the first one paired with the scenario
    func startDay(seqId: String, seq: LSeq) -> String? {
        let m = st.dayRd ?? [:]
        let today = Fmt.iso(Date())
        return (seq.days.first { m[$0.id] != nil && $0.date == today } ?? seq.days.first { m[$0.id] != nil })?.id
    }

    // MARK: logging
    func tag(uid: String, day: String) {
        let s = st.scene[day] ?? ""
        if !s.isEmpty { st.entryScene[uid] = s; persist() }
    }

    /// debounced write of the whole sequence's log into the scenario (after every change)
    func scheduleSave(seq: LSeq) {
        guard st.links[seq.id] != nil else { return }
        saveItem?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.saveNow(seq: seq) }
        saveItem = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 3, execute: w)
    }

    /// writes the log; a scenario from the cloud is first refreshed from there, patched and uploaded again
    func saveNow(seq: LSeq) {
        guard let l = st.links[seq.id], let path = l.cloud, let dav = CloudStore.shared.dav else { _ = save(seq: seq); return }
        Task { @MainActor [self] in
            let url = Self.inbox.appendingPathComponent(l.name)
            do {
                let fresh = try await dav.get(path)
                try? FileManager.default.createDirectory(at: Self.inbox, withIntermediateDirectories: true)
                try fresh.write(to: url, options: .atomic)
                guard save(seq: seq) else { return }
                let out = try Data(contentsOf: url)
                if out != fresh { try await dav.put(path, out) }
                message = ""
            } catch {
                _ = save(seq: seq)                                  // offline: the log stays in the local copy and goes up with the next save
                message = L("Cloud") + ": " + error.localizedDescription
            }
        }
    }

    /// newest copy of a cloud scenario before the scenes are listed
    func refreshCloud(seqId: String) async {
        guard let l = st.links[seqId], let path = l.cloud, let dav = CloudStore.shared.dav, let d = try? await dav.get(path) else { return }
        try? d.write(to: Self.inbox.appendingPathComponent(l.name), options: .atomic)
    }

    @discardableResult
    func save(seq: LSeq) -> Bool {
        guard let l = st.links[seq.id], let url = resolve(l) else { return false }
        do {
            var j = try JSONSerialization.jsonObject(with: try readFile(url)) as? [String: Any] ?? [:]
            guard var days = j["days"] as? [[String: Any]] else { message = L("Súbor nie je scenár Rundown Companion."); return false }
            var known = Set<String>()
            for d in days { for b in (d["blocks"] as? [[String: Any]]) ?? [] { if let id = b["id"] as? String { known.insert(id) } } }
            // entries per scene; slates become blocks right after their scene
            var logs: [String: [[String: Any]]] = [:]
            var slates: [(scene: String, block: [String: Any])] = []
            var lastScene = ""
            let slateRe = ["KLAPKA", "SLATE"]
            let now = Date().timeIntervalSince1970 * 1000
            for day in seq.days {
                for e in day.entries {
                    let sc = st.entryScene[e.uid] ?? ""
                    if known.contains(sc) { lastScene = sc }
                    if slateRe.contains(e.label.trimmingCharacters(in: .whitespaces).uppercased()) {
                        let at = known.contains(sc) ? sc : lastScene
                        if at.isEmpty { continue }
                        let note = e.note.trimmingCharacters(in: .whitespaces).uppercased()
                        let esc = note.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
                        let blk: [String: Any] = ["id": "tcl-sl-" + e.uid, "type": "slate", "title": "KLAPKA", "tc": e.tc, "text": esc.isEmpty ? "" : "<p>\(esc)</p>",
                                                  "fromLogger": true, "src": String((seq.id + ":" + e.uid).prefix(64)), "m": now]
                        slates.append((at, blk)); continue
                    }
                    guard known.contains(sc) else { continue }
                    logs[sc, default: []].append(["tc": e.tc, "label": e.label, "note": e.note, "by": e.by ?? "", "day": day.label])
                }
            }
            let ourPrefix = seq.id + ":"
            func isOurSlate(_ b: [String: Any]) -> Bool {
                (b["type"] as? String) == "slate" && (b["fromLogger"] as? Bool) == true && ((b["id"] as? String) ?? "").hasPrefix("tcl-sl-") && ((b["src"] as? String) ?? "").hasPrefix(ourPrefix)
            }
            var changed = false
            for di in days.indices {
                var blocks = (days[di]["blocks"] as? [[String: Any]]) ?? []
                let before = blocks.count
                blocks.removeAll { isOurSlate($0) }
                if blocks.count != before { changed = true }
                for bi in blocks.indices {
                    guard let id = blocks[bi]["id"] as? String else { continue }
                    let nl = logs[id] ?? []
                    let old = (blocks[bi]["log"] as? [[String: Any]]) ?? []
                    if NSArray(array: nl).isEqual(to: old) { continue }
                    if nl.isEmpty { blocks[bi].removeValue(forKey: "log") } else { blocks[bi]["log"] = nl }
                    blocks[bi]["m"] = now; changed = true
                }
                var after: [String: String] = [:]
                for s in slates {
                    guard let at = blocks.firstIndex(where: { ($0["id"] as? String) == (after[s.scene] ?? s.scene) }) else { continue }
                    blocks.insert(s.block, at: at + 1); after[s.scene] = s.block["id"] as? String; changed = true
                }
                days[di]["blocks"] = blocks
            }
            if !changed { message = ""; return true }
            j["days"] = days; j["m"] = now
            let out = try JSONSerialization.data(withJSONObject: j, options: [.withoutEscapingSlashes])
            try writeFile(url, out)
            message = ""
            return true
        } catch { message = error.localizedDescription; return false }
    }
}

// MARK: - UI (iPhone library without the Mac)

struct RundownPickerView: UIViewControllerRepresentable {
    var onPick: (URL) -> Void
    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let types: [UTType] = [UTType(filenameExtension: "rundown"), UTType.json, UTType.data].compactMap { $0 }
        let p = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: false)
        p.delegate = context.coordinator
        return p
    }
    func updateUIViewController(_ vc: UIDocumentPickerViewController, context: Context) {}
    func makeCoordinator() -> Coord { Coord(onPick) }
    final class Coord: NSObject, UIDocumentPickerDelegate {
        let onPick: (URL) -> Void
        init(_ f: @escaping (URL) -> Void) { onPick = f }
        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { if let u = urls.first { onPick(u) } }
    }
}

/// current scene above the log for a library kept on the iPhone
struct LocalSceneBar: View {
    @EnvironmentObject var store: Store
    @ObservedObject var rd = RundownStore.shared
    @State private var scenes: [RScene] = []
    @State private var showPicker = false

    private var ctx: (seq: LSeq, day: LDay)? {
        guard let c = store.curIdx() else { return nil }
        return (store.libs[c.0].sequences[c.1], store.libs[c.0].sequences[c.1].days[c.2])
    }

    var body: some View {
        Group {
            if let c = ctx, rd.link(c.seq.id) != nil {
                let cur = rd.sceneId(day: c.day.id)
                let item = scenes.first { $0.id == cur }
                Button { showPicker = true } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "film").font(.subheadline)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(LK("SCÉNA")).font(.caption2.weight(.bold)).foregroundColor(.secondary)
                            Text(item.map { [$0.time, $0.title].filter { !$0.isEmpty }.joined(separator: "  ") } ?? L("Zápisy bez scény"))
                                .font(.subheadline.weight(.semibold)).lineLimit(1)
                        }
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.up.chevron.down").font(.caption.bold()).foregroundColor(.secondary)
                    }
                    .foregroundColor(.primary)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .glass(12)
                }
                .onAppear { reload() }
                .onChange(of: rd.link(c.seq.id)) { _ in reload() }
                .sheet(isPresented: $showPicker) { picker(c.seq, c.day, cur) }
            }
        }
    }

    private func reload() {
        guard let c = ctx else { return }
        scenes = rd.scenes(seqId: c.seq.id, day: c.day)
        Task {
            await rd.refreshCloud(seqId: c.seq.id)
            await MainActor.run {
                if let ci = store.curIdx() { rd.syncDays(store: store, libId: store.libs[ci.0].id, seqId: c.seq.id) }
                if let n = ctx { scenes = rd.scenes(seqId: n.seq.id, day: n.day) }
            }
        }
    }

    private func picker(_ seq: LSeq, _ day: LDay, _ cur: String) -> some View {
        NavigationView {
            GlassList {
                Button { choose(day.id, "") } label: { row(L("Zápisy bez scény"), "", cur.isEmpty, false) }
                ForEach(Array(Set(scenes.map { $0.day })).count > 1 ? dayGroups() : [("", scenes)], id: \.0) { g in
                    Section(header: Text(g.0)) {
                        ForEach(g.1) { s in
                            Button { choose(day.id, s.id) } label: { row(s.title, s.time, s.id == cur, s.cut) }
                        }
                    }
                }
                Section {
                    Button { rd.saveNow(seq: seq) } label: { Label(LK("Uložiť logy do scenára"), systemImage: "square.and.arrow.down") }
                    Button(role: .destructive) { rd.unlink(seq.id); showPicker = false } label: { Label(LK("Odpojiť scenár"), systemImage: "link.badge.plus") }
                    if !rd.message.isEmpty { Text(rd.message).font(.footnote).foregroundColor(.red) }
                }
            }
            .navigationTitle(LK("Scéna"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(LK("Hotovo")) { showPicker = false } } }
        }
    }

    private func row(_ title: String, _ time: String, _ on: Bool, _ cut: Bool) -> some View {
        HStack {
            if !time.isEmpty { Text(time).font(.caption.monospacedDigit()).foregroundColor(.secondary).frame(width: 46, alignment: .leading) }
            Text(title).strikethrough(cut).foregroundColor(cut ? .secondary : .primary)
            Spacer()
            if on { Image(systemName: "checkmark").foregroundColor(Color.tclAccent) }
        }
    }

    private func dayGroups() -> [(String, [RScene])] {
        var order: [String] = [], map: [String: [RScene]] = [:]
        for s in scenes { if map[s.day] == nil { order.append(s.day) }; map[s.day, default: []].append(s) }
        return order.map { ($0, map[$0] ?? []) }
    }

    private func choose(_ day: String, _ id: String) {
        rd.setScene(day: day, id: id)
        showPicker = false
    }
}
