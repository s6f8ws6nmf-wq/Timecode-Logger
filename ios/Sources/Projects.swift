import SwiftUI
import UIKit
import UniformTypeIdentifiers

// MARK: - Library: one file on the Mac › sequences (productions) › shoot days › log

struct DayInfo: Decodable, Identifiable, Hashable { var id: String; var label: String; var date: String?; var count: Int? }
struct SeqInfo: Decodable, Identifiable, Hashable { var id: String; var name: String; var days: [DayInfo] }
struct LibTree: Decodable {
    struct Cur: Decodable { var seq: String?; var day: String? }
    var id: String
    var name: String
    var current: Cur
    var sequences: [SeqInfo]
}
struct DayDetail: Decodable {
    var library: String
    var sequence: String
    var seqId: String
    var id: String
    var label: String
    var date: String?
    var current: Bool?
    var entries: [Entry]
}
struct ActionResult: Decodable { var ok: Bool; var error: String? }
struct ErrorBody: Decodable { var error: String? }
struct RelayAnswer: Decodable { var from: String; var kind: String; var id: String; var code: Int; var part: Int; var parts: Int; var data: String }
struct BrowserError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

enum Fmt {
    static func entries(_ n: Int) -> String { plural(n, "zápis", "zápisy", "zápisov") }
    static func plural(_ n: Int, _ a: String, _ b: String, _ c: String) -> String { Lang.en ? "\(n) " + L(n == 1 ? a : c) : "\(n) " + (n == 1 ? a : (n >= 2 && n <= 4 ? b : c)) }
    /// "2026-12-01" → "1.12.2026"
    static func day(_ iso: String?) -> String {
        let p = (iso ?? "").split(separator: "-").compactMap { Int($0) }
        return p.count == 3 ? "\(p[2]).\(p[1]).\(p[0])" : ""
    }
    /// "2026-12-01" → "1.12."
    static func short(_ iso: String?) -> String {
        let p = (iso ?? "").split(separator: "-").compactMap { Int($0) }
        return p.count == 3 ? "\(p[2]).\(p[1])." : ""
    }
    static func iso(_ d: Date) -> String { let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"; return f.string(from: d) }
    static func date(_ iso: String?) -> Date? { let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"; return f.date(from: iso ?? "") }
    static func nextDayLabel(_ q: SeqInfo) -> String {
        let nums = q.days.compactMap { d -> Int? in
            let digits = d.label.reversed().prefix { $0.isNumber }
            return digits.isEmpty ? nil : Int(String(digits.reversed()))
        }
        return L("Deň") + " \((nums.max() ?? -1) + 1)"
    }
}

// MARK: - Project browser: talking to the Mac (Wi‑Fi / share link directly, otherwise the encrypted relay)

extension Store {
    func macAPI<T: Decodable>(_ method: String, _ path: String, body: [String: String]? = nil) async throws -> T {
        var bodyData: Data?
        if let b = body { bodyData = try? JSONEncoder().encode(b) }
        return try await macAPIData(method, path, bodyData)
    }
    func macAPIData<T: Decodable>(_ method: String, _ path: String, _ bodyData: Data?) async throws -> T {
        guard let c = active else { throw BrowserError(message: L("Nie ste pripojený k žiadnemu Macu.")) }
        if lanOnline || c.topic == nil || !relayOnline {
            if let r = await direct(method, path, bodyData, c) { return try decodeAnswer(r.0, code: r.1) }
        }
        if c.topic != nil {
            let r = try await relayRequest(method, path, bodyData, c)
            return try decodeAnswer(r.0, code: r.1)
        }
        throw BrowserError(message: L("Mac je nedostupný. Je aplikácia na Macu spustená?"))
    }

    private func direct(_ method: String, _ path: String, _ bodyData: Data?, _ c: Connection) async -> (Data, Int)? {
        for base in basesToTry(c) {
            guard let url = URL(string: "\(base)\(path)?t=\(c.token)&scope=library") else { continue }
            var r = URLRequest(url: url)
            r.httpMethod = method
            r.httpBody = bodyData
            if bodyData != nil { r.setValue("application/json", forHTTPHeaderField: "Content-Type") }
            guard let res = try? await quick.data(for: r), let http = res.1 as? HTTPURLResponse else { continue }
            return (res.0, http.statusCode)
        }
        return nil
    }

    private func relayRequest(_ method: String, _ path: String, _ bodyData: Data?, _ c: Connection) async throws -> (Data, Int) {
        guard let topic = c.topic, let key = c.key, let url = URL(string: "\(Store.relayBase)/\(topic)") else {
            throw BrowserError(message: L("Mac je nedostupný."))
        }
        guard relayOnline else { throw BrowserError(message: L("Bez spojenia s Macom – ani Wi‑Fi, ani internet.")) }
        let id = "q" + String(Int.random(in: 1..<2_000_000_000), radix: 36)
        func post(_ msg: [String: Any]) async throws {
            guard let plain = try? JSONSerialization.data(withJSONObject: msg), let sealed = Box.seal(plain, keyB64: key) else {
                throw BrowserError(message: L("Požiadavku sa nepodarilo pripraviť."))
            }
            var r = URLRequest(url: url)
            r.httpMethod = "POST"
            r.httpBody = Data(sealed.utf8)
            r.setValue("text/plain", forHTTPHeaderField: "Content-Type")
            guard let res = try? await quick.data(for: r), (res.1 as? HTTPURLResponse)?.statusCode == 200 else {
                throw BrowserError(message: L("Požiadavku sa nepodarilo odoslať cez internet."))
            }
        }
        if let b = bodyData, b.count > 1500 {
            // big request (library sync): the whole {method, path, body} as base64 in parts under the relay's 4 KB limit
            var whole: [String: Any] = ["method": method, "path": path]
            if let o = try? JSONSerialization.jsonObject(with: b) { whole["body"] = o }
            guard let wd = try? JSONSerialization.data(withJSONObject: whole) else { throw BrowserError(message: L("Požiadavku sa nepodarilo pripraviť.")) }
            let text = wd.base64EncodedString()
            let chars = Array(text)
            let size = 1800
            let parts = max(1, (chars.count + size - 1) / size)
            for i in 0..<parts {
                let chunk = String(chars[(i * size)..<min(chars.count, (i + 1) * size)])
                try await post(["from": "phone", "kind": "reqpart", "id": id, "part": i, "parts": parts, "data": chunk])
            }
        } else {
            var msg: [String: Any] = ["from": "phone", "kind": "req", "id": id, "method": method, "path": path]
            if let b = bodyData, let o = try? JSONSerialization.jsonObject(with: b) { msg["body"] = o }
            try await post(msg)
        }
        for _ in 0..<200 {                                   // up to 40 s
            try await Task.sleep(nanoseconds: 200_000_000)
            guard let total = relayPartCount[id], let parts = relayParts[id], parts.count >= total else { continue }
            let b64 = (0..<total).compactMap { parts[$0] }.joined()
            let code = relayCode[id] ?? 200
            relayParts[id] = nil; relayPartCount[id] = nil; relayCode[id] = nil
            guard let d = Data(base64Encoded: b64) else { throw BrowserError(message: L("Poškodená odpoveď z Macu.")) }
            return (d, code)
        }
        throw BrowserError(message: L("Mac neodpovedá. Je aplikácia na Macu spustená a aktualizovaná (1.12 alebo novšia)?"))
    }

    private func decodeAnswer<T: Decodable>(_ data: Data, code: Int) throws -> T {
        if code != 200 {
            let msg = (try? JSONDecoder().decode(ErrorBody.self, from: data))?.error ?? "Chyba \(code)"
            if code == 404 && msg == "unknown" {
                throw BrowserError(message: L("Knižnica potrebuje novšiu aplikáciu na Macu (1.12 alebo novšiu). Aktualizujte ju na Macu."))
            }
            throw BrowserError(message: msg)
        }
        do { return try JSONDecoder().decode(T.self, from: data) } catch {
            throw BrowserError(message: L("Neočakávaná odpoveď z Macu – aktualizujte aplikáciu na Macu."))
        }
    }
}

// MARK: - Timecode and quick buttons for the whole project (sent to the Mac → every device)

extension Store {
    /// frames shown "now" → the Mac sets its timecode (Set TC, From zero, nudges, camera)
    func sendTC(frames f: Int) async -> String? {
        if isLocal { setLocalTC(frames: f); return nil }
        let day = TC.dayFrames
        let fr = ((f % day) + day) % day
        let at = Date().timeIntervalSince1970 * 1000 + macClockDelta
        do {
            let r: ActionResult = try await macAPI("POST", "/api/settc", body: ["frames": String(fr), "at": String(Int(at)), "by": myName])
            return r.ok ? nil : (r.error ?? L("Nepodarilo sa nastaviť timecode."))
        } catch { return error.localizedDescription }
    }
    func sendTimeOfDay() async -> String? {
        if isLocal { setLocalTimeOfDay(); return nil }
        do {
            let r: ActionResult = try await macAPI("POST", "/api/settc", body: ["mode": "tod", "by": myName])
            return r.ok ? nil : (r.error ?? L("Nepodarilo sa nastaviť timecode."))
        } catch { return error.localizedDescription }
    }
    /// new order of the quick buttons (unit-separator joined – the body is a flat string map)
    func sendLabels(_ l: [String]) async -> String? {
        if isLocal { setLocalLabels(l); return nil }
        do {
            let r: ActionResult = try await macAPI("POST", "/api/labels", body: ["labels": l.joined(separator: "\u{1F}"), "by": myName])
            return r.ok ? nil : (r.error ?? L("Poradie sa nepodarilo uložiť na Macu."))
        } catch { return error.localizedDescription }
    }
}

// MARK: - Library browser (iPhone app: the whole library; choosing a day switches the Mac too)

enum LibRoute: Hashable {
    case sequence(String)
    case day(String, DayInfo)
    case localLib(String)
    case localSeq(String, String)
}
enum NewItem: Identifiable {
    case sequence
    case day(SeqInfo)
    var id: String { if case .day(let q) = self { return "d" + q.id }; return "s" }
}

struct ProjectsView: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    @State private var tree: LibTree?
    @State private var loading = false
    @State private var loaded = false
    @State private var error: String?
    @State private var busy: String?
    @State private var path: [LibRoute] = []
    @State private var newItem: NewItem?
    @State private var showConnections = false
    @State private var shareItems: ShareItems?
    @State private var newLocal: NewLocal?
    @State private var editDay: DayEdit?
    @State private var importing = false

    var body: some View {
        NavigationStack(path: $path) {
            List {
                errorSection
                Section(header: Text(LK("V tomto iPhone")), footer: Text(LK("Knižnice v iPhone fungujú aj bez Macu. Prepojená knižnica sa sama synchronizuje s Macom."))) {
                    ForEach(store.libs.reversed()) { l in
                        NavigationLink(value: LibRoute.localLib(l.id)) {
                            Row2(title: l.name, subtitle: localSubtitle(l), current: store.localLibId == l.id, badge: L("OTVORENÉ"))
                        }
                    }
                    Button { newLocal = .library } label: { Label(LK("Nová knižnica v iPhone"), systemImage: "plus.circle.fill") }
                    Button { importing = true } label: { Label(LK("Otvoriť knižnicu zo Súborov (iCloud Drive)…"), systemImage: "folder") }
                }
                if store.active != nil {
                    Section(header: Text(L("Na Macu") + (tree.map { " · " + $0.name } ?? ""))) {
                        if store.isLocal && store.localLib?.link == nil && tree == nil && !loading {
                            Button { Task { await switchToMac() } } label: { Label(LK("Zapisovať do Macu (načítať jeho knižnicu)"), systemImage: "laptopcomputer") }
                        }
                        if loading && tree == nil {
                            HStack(spacing: 10) { ProgressView(); Text(LK("Načítavam knižnicu z Macu…")).foregroundColor(.secondary) }
                        }
                        ForEach(tree?.sequences ?? []) { q in
                            NavigationLink(value: LibRoute.sequence(q.id)) {
                                Row2(title: q.name, subtitle: Fmt.plural(q.days.count, "výrobný deň", "výrobné dni", "výrobných dní") + " · " + Fmt.entries(q.days.reduce(0) { $0 + ($1.count ?? 0) }),
                                     current: q.id == tree?.current.seq && !store.isLocal)
                            }
                        }
                        if let t = tree {
                            Button { newItem = .sequence } label: { Label(LK("Nová sekvencia na Macu"), systemImage: "plus.circle") }
                            if !store.libs.contains(where: { $0.id == t.id }) {
                                Button { store.takeOffline(id: t.id, name: t.name); path.append(.localLib(t.id)) } label: {
                                    Label(LK("Mať túto knižnicu aj v iPhone (funguje aj bez Macu)"), systemImage: "square.and.arrow.down")
                                }
                            }
                        }
                    }
                }
                Section {
                    Button { showConnections = true } label: { Label(LK("Pripojenia k Macu…"), systemImage: "link") }
                }
            }
            .refreshable { await load() }
            .navigationTitle(L("Knižnica"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(LK("Hotovo")) { dismiss() } } }
            .navigationDestination(for: LibRoute.self) { r in destination(r) }
        }
        .sheet(item: $newItem) { item in
            NewItemView(item: item, onCreated: { dismiss() }).environmentObject(store)
        }
        .sheet(isPresented: $showConnections) { ConnectionsView().environmentObject(store) }
        .sheet(item: $shareItems) { item in ShareSheet(items: item.urls) }
        .sheet(item: $newLocal) { item in NewLocalView(item: item, onCreated: { dismiss() }).environmentObject(store) }
        .sheet(item: $editDay) { t in EditDayView(target: t, onSaved: { Task { await load() } }).environmentObject(store) }
        .fileImporter(isPresented: $importing, allowedContentTypes: [UTType(filenameExtension: "tclib") ?? .data, .json, .data], allowsMultipleSelection: false) { result in
            switch result {
            case .success(let urls):
                guard let u = urls.first else { return }
                do {
                    let id = try store.importLibraryFile(u)
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                    path = [.localLib(id)]
                    error = nil
                } catch { self.error = error.localizedDescription }
            case .failure(let e):
                error = e.localizedDescription
            }
        }
        .task {
            if !loaded {                                  // open straight where the log goes now
                if let l = store.localLib, store.isLocal { path = [.localLib(l.id)] + (l.curSeq.map { [.localSeq(l.id, $0)] } ?? []) }
            }
            await load()
            if !loaded, !store.isLocal, let cur = tree?.current.seq { path = [.sequence(cur)] }
            loaded = true
        }
        .preferredColorScheme(.dark)
    }

    @ViewBuilder private var errorSection: some View {
        if let e = error { Section { Text(e).foregroundColor(.orange).font(.footnote) } }
    }

    @ViewBuilder private func destination(_ r: LibRoute) -> some View {
        switch r {
        case .sequence(let id):
            if let q = tree?.sequences.first(where: { $0.id == id }) {
                List {
                    errorSection
                    Section(header: Text(LK("Výrobné dni")), footer: Text(LK("Ťuknutím na deň ho otvoríte – prepne sa aj Mac a zápisy pôjdu tam. Ikonou dokumentu si pozriete zápisy dňa a môžete ich exportovať."))) {
                        ForEach(q.days) { d in
                            HStack {
                                Button { Task { await openOnMac(q, d) } } label: {
                                    HStack {
                                        Row2(title: d.label, subtitle: Fmt.day(d.date) + " · " + Fmt.entries(d.count ?? 0), current: d.id == tree?.current.day)
                                        if busy == d.id { ProgressView() }
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.borderless)
                                .disabled(busy != nil)
                                Button { editDay = DayEdit(id: d.id, seqId: q.id, label: d.label, date: d.date ?? "", libId: nil) } label: { Image(systemName: "pencil").font(.title3) }
                                    .buttonStyle(.borderless)
                                    .padding(.leading, 8)
                                Button { path.append(.day(q.id, d)) } label: { Image(systemName: "doc.text").font(.title3) }
                                    .buttonStyle(.borderless)
                                    .padding(.leading, 8)
                            }
                        }
                    }
                    Section {
                        Button { newItem = .day(q) } label: { Label(LK("Nový výrobný deň"), systemImage: "plus.circle.fill") }
                        Menu {
                            Picker(LK("Čo exportovať"), selection: $store.exportFilter) {
                                Text(LK("Všetko")).tag("all"); Text(LK("Iba klapky")).tag("slates"); Text(LK("Iba logy bez klapiek")).tag("logs")
                            }
                            Button(LK("Poznámky (TXT)")) { Task { await exportSequence(q, "txt") } }
                            Button(LK("Avid markery (TXT)")) { Task { await exportSequence(q, "avid") } }
                            Button(LK("Tabuľka (CSV / Excel)")) { Task { await exportSequence(q, "csv") } }
                            Button(LK("Adobe Premiere Pro (XML)")) { Task { await exportSequence(q, "premiere") } }
                            Button(LK("DaVinci Resolve (EDL)")) { Task { await exportSequence(q, "resolve") } }
                        } label: { Label(LK("Exportovať celú sekvenciu (súbor za každý deň)"), systemImage: "square.and.arrow.up.on.square") }
                    }
                }
                .refreshable { await load() }
                .navigationTitle(q.name)
                .navigationBarTitleDisplayMode(.inline)
            } else {
                Text(LK("Sekvencia sa nenašla.")).foregroundColor(.secondary)
            }
        case .day(let seqId, let d):
            DayDetailView(seqId: seqId, day: d, isCurrent: d.id == tree?.current.day && !store.isLocal, onSwitched: { dismiss() })
        case .localLib(let id):
            LocalLibView(libId: id, onOpen: { dismiss() })
        case .localSeq(let id, let q):
            LocalSeqView(libId: id, seqId: q, onOpen: { dismiss() })
        }
    }

    private func localSubtitle(_ l: LLib) -> String {
        let n = l.sequences.reduce(0) { $0 + $1.days.reduce(0) { $0 + $1.entries.count } }
        var s = Fmt.plural(l.sequences.count, "sekvencia", "sekvencie", "sekvencií") + " · " + Fmt.entries(n)
        if l.link != nil { s += " · " + L("prepojená s Macom") }
        return s
    }

    private func switchToMac() async {
        store.openMacMode()
        for _ in 0..<25 where !(store.lanOnline || store.relayOnline) { try? await Task.sleep(nanoseconds: 300_000_000) }
        await load()
    }

    private func load() async {
        guard store.active != nil, !(store.isLocal && store.localLib?.link == nil) else { return }
        loading = true
        defer { loading = false }
        do {
            let t: LibTree = try await store.macAPI("GET", "/api/library")
            tree = t
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func openOnMac(_ q: SeqInfo, _ d: DayInfo) async {
        if store.isLocal { store.openMacMode() }          // from now on the log goes to the Mac again
        if d.id == tree?.current.day { dismiss(); return }
        busy = d.id
        defer { busy = nil }
        do {
            let r: ActionResult = try await store.macAPI("POST", "/api/open", body: ["seq": q.id, "day": d.id, "by": store.myName])
            if r.ok { UINotificationFeedbackGenerator().notificationOccurred(.success); dismiss() }
            else { error = r.error ?? L("Deň sa nepodarilo otvoriť.") }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func exportSequence(_ q: SeqInfo, _ kind: String) async {
        busy = "export"
        defer { busy = nil }
        var urls: [URL] = []
        do {
            for d in q.days {
                let r: DayDetail = try await store.macAPI("GET", "/api/day/\(q.id)/\(d.id)")
                if r.entries.isEmpty { continue }
                if let u = store.exportFile(kind, entries: r.entries, project: r.library, sequence: r.sequence, day: r.label, date: r.date ?? "") { urls.append(u) }
            }
            if urls.isEmpty { error = L("Žiadne zápisy na export.") } else { shareItems = ShareItems(urls: urls) }
        } catch {
            self.error = error.localizedDescription
        }
    }
}

struct Row2: View {
    let title: String
    let subtitle: String
    let current: Bool
    var badge: String? = nil
    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.body.bold()).foregroundColor(.white).lineLimit(2)
                Text(subtitle).font(.caption).foregroundColor(.secondary)
            }
            Spacer()
            if current {
                Text(badge ?? L("NA MACU")).font(.caption2.bold())
                    .padding(.horizontal, 7).padding(.vertical, 3)
                    .background(Color.green.opacity(0.2)).foregroundColor(.green)
                    .clipShape(Capsule())
            }
        }
    }
}

struct DayDetailView: View {
    @EnvironmentObject var store: Store
    let seqId: String
    let day: DayInfo
    let isCurrent: Bool
    var onSwitched: () -> Void
    @State private var detail: DayDetail?
    @State private var error: String?
    @State private var busy = false
    @State private var shareURL: ShareItem?

    var body: some View {
        List {
            if let e = error { Section { Text(e).foregroundColor(.orange).font(.footnote) } }
            Section(header: Text(detail.map { "\($0.sequence) › \($0.label) · \(Fmt.day($0.date))" } ?? day.label)) {
                if isCurrent {
                    Label(LK("Tento deň je otvorený na Macu"), systemImage: "checkmark.circle.fill").foregroundColor(.green)
                } else {
                    Button { Task { await openOnMac() } } label: {
                        HStack { Label(LK("Otvoriť na Macu"), systemImage: "laptopcomputer"); if busy { Spacer(); ProgressView() } }
                    }
                    .disabled(busy)
                }
                Menu {
                    Picker(LK("Čo exportovať"), selection: $store.exportFilter) {
                        Text(LK("Všetko")).tag("all"); Text(LK("Iba klapky")).tag("slates"); Text(LK("Iba logy bez klapiek")).tag("logs")
                    }
                    Button(LK("Poznámky (TXT)")) { share("txt") }
                    Button(LK("Avid markery (TXT)")) { share("avid") }
                    Button(LK("Tabuľka (CSV / Excel)")) { share("csv") }
                    Button(LK("Adobe Premiere Pro (XML)")) { share("premiere") }
                    Button(LK("DaVinci Resolve (EDL)")) { share("resolve") }
                } label: { Label(LK("Exportovať tento deň…"), systemImage: "square.and.arrow.up") }
                .disabled(detail == nil)
            }
            Section(header: Text(detail.map { L("Zápisy") + " · \(Fmt.entries($0.entries.count))" } ?? L("Zápisy"))) {
                if detail == nil && error == nil {
                    HStack(spacing: 10) { ProgressView(); Text(LK("Načítavam…")).foregroundColor(.secondary) }
                }
                if let d = detail {
                    if d.entries.isEmpty { Text(LK("Žiadne zápisy.")).foregroundColor(.secondary) }
                    ForEach(Array(d.entries.sorted { TC.frames($0.tc) < TC.frames($1.tc) }.enumerated()), id: \.offset) { _, e in
                        VStack(alignment: .leading, spacing: 3) {
                            HStack {
                                Text(e.tc).font(.system(size: 16, weight: .semibold, design: .monospaced)).foregroundColor(.tcGreen)
                                Spacer()
                                Text(e.label).font(.subheadline.bold()).foregroundColor(.tag)
                            }
                            if !e.note.isEmpty { Text(e.note).font(.body) }
                            if let by = e.by, !by.isEmpty { Label(by, systemImage: "iphone").font(.caption2).foregroundColor(.secondary) }
                        }
                        .padding(.vertical, 2)
                    }
                }
            }
        }
        .refreshable { await load() }
        .navigationTitle(day.label)
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .sheet(item: $shareURL) { item in ShareSheet(items: [item.url]) }
    }

    private func load() async {
        do {
            let d: DayDetail = try await store.macAPI("GET", "/api/day/\(seqId)/\(day.id)")
            detail = d
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func share(_ kind: String) {
        guard let d = detail else { return }
        if let u = store.exportFile(kind, entries: d.entries, project: d.library, sequence: d.sequence, day: d.label, date: d.date ?? "") {
            shareURL = ShareItem(url: u)
        } else { error = L("Žiadne zápisy na export.") }
    }

    private func openOnMac() async {
        busy = true
        defer { busy = false }
        if store.isLocal { store.openMacMode() }
        do {
            let r: ActionResult = try await store.macAPI("POST", "/api/open", body: ["seq": seqId, "day": day.id, "by": store.myName])
            if r.ok { UINotificationFeedbackGenerator().notificationOccurred(.success); onSwitched() }
            else { error = r.error ?? L("Deň sa nepodarilo otvoriť.") }
        } catch {
            self.error = error.localizedDescription
        }
    }
}

struct NewItemView: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    let item: NewItem
    var onCreated: () -> Void
    @State private var name = ""
    @State private var label = ""
    @State private var date = Date()
    @State private var busy = false
    @State private var error: String?

    private var isDay: Bool { if case .day = item { return true }; return false }

    var body: some View {
        NavigationView {
            Form {
                Section(footer: Text(L(isDay ? "Mac sa prepne na nový deň a zápisy pôjdu tam." : "Sekvencia = jedna výroba. Vytvorí sa s prvým výrobným dňom a Mac sa na ňu prepne."))) {
                    if isDay {
                        TextField(LK("Názov dňa (napr. Deň 2)"), text: $label)
                    } else {
                        TextField(LK("Názov sekvencie (napr. HOTEL SK – Epizóda 3)"), text: $name)
                    }
                    DatePicker(L(isDay ? "Dátum" : "Dátum prvého dňa"), selection: $date, displayedComponents: .date)
                }
                if let e = error { Section { Text(e).foregroundColor(.orange).font(.footnote) } }
            }
            .navigationTitle(L(isDay ? "Nový výrobný deň" : "Nová sekvencia"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(LK("Zrušiť")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else {
                        Button(LK("Vytvoriť")) { Task { await create() } }
                            .bold()
                            .disabled(isDay ? false : name.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
            .onAppear { if case .day(let q) = item, label.isEmpty { label = Fmt.nextDayLabel(q) } }
        }
        .preferredColorScheme(.dark)
    }

    private func create() async {
        busy = true
        defer { busy = false }
        let t = { (s: String) in s.trimmingCharacters(in: .whitespaces) }
        do {
            let r: ActionResult
            switch item {
            case .day(let q):
                r = try await store.macAPI("POST", "/api/day/new", body: ["seq": q.id, "label": t(label), "date": Fmt.iso(date), "by": store.myName])
            case .sequence:
                r = try await store.macAPI("POST", "/api/sequence/new", body: ["name": t(name), "date": Fmt.iso(date), "by": store.myName])
            }
            if r.ok {
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                dismiss()
                onCreated()
            } else {
                error = r.error ?? L("Nepodarilo sa vytvoriť.")
            }
        } catch {
            self.error = error.localizedDescription
        }
    }
}
