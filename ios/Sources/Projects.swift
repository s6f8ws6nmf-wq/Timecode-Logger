import SwiftUI
import UIKit

// MARK: - Project browser: data

struct ProjectInfo: Decodable, Identifiable, Hashable {
    var id: String
    var name: String
    var sequence: String?
    var day: String?
    var modified: String?
    var count: Int?
    var current: Bool?
    var unsaved: Bool?
    var title: String { [name, sequence ?? "", day ?? ""].filter { !$0.isEmpty }.joined(separator: " › ") }
    // Mac fields: name = knižnica, sequence = projekt, day = sekvencia
    var lib: String { name.isEmpty ? Lib.noLib : name }
    var proj: String { (sequence ?? "").isEmpty ? Lib.noProj : sequence! }
    var seq: String { (day ?? "").isEmpty ? Lib.noSeq : day! }
}
struct ProjectList: Decodable { var current: String?; var projects: [ProjectInfo] }
struct ProjectDetail: Decodable { var id: String; var name: String; var sequence: String?; var day: String?; var current: Bool?; var entries: [Entry] }
struct ActionResult: Decodable { var ok: Bool; var error: String?; var name: String? }
struct ErrorBody: Decodable { var error: String? }
struct RelayAnswer: Decodable { var from: String; var kind: String; var id: String; var code: Int; var part: Int; var parts: Int; var data: String }
struct BrowserError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

enum Lib {
    static let noLib = "(bez knižnice)", noProj = "(bez projektu)", noSeq = "(bez sekvencie)"
    static func plural(_ n: Int, _ a: String, _ b: String, _ c: String) -> String { "\(n) " + (n == 1 ? a : (n >= 2 && n <= 4 ? b : c)) }
    /// distinct keys in first-seen order (the Mac sends newest first)
    static func keys(_ list: [ProjectInfo], _ f: (ProjectInfo) -> String) -> [String] {
        var seen = Set<String>(), out: [String] = []
        for p in list where !seen.contains(f(p)) { seen.insert(f(p)); out.append(f(p)) }
        return out
    }
}

enum Fmt {
    static func entries(_ n: Int) -> String {
        if n == 1 { return "1 zápis" }
        if n >= 2 && n <= 4 { return "\(n) zápisy" }
        return "\(n) zápisov"
    }
    static func date(_ iso: String?) -> String? {
        guard let s = iso, !s.isEmpty else { return nil }
        let p = ISO8601DateFormatter()
        p.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var d = p.date(from: s)
        if d == nil { p.formatOptions = [.withInternetDateTime]; d = p.date(from: s) }
        guard let date = d else { return nil }
        let f = DateFormatter(); f.dateFormat = "d.M.yyyy HH:mm"
        return f.string(from: date)
    }
}

// MARK: - Project browser: talking to the Mac (Wi‑Fi / share link directly, otherwise the encrypted relay)

extension Store {
    func macAPI<T: Decodable>(_ method: String, _ path: String, body: [String: String]? = nil) async throws -> T {
        guard let c = active else { throw BrowserError(message: "Nie ste pripojený k žiadnemu Macu.") }
        var bodyData: Data?
        if let b = body { bodyData = try? JSONEncoder().encode(b) }
        if lanOnline || c.topic == nil {
            if let r = await direct(method, path, bodyData, c) { return try decodeAnswer(r.0, code: r.1) }
        }
        if c.topic != nil {
            let r = try await relayRequest(method, path, bodyData, c)
            return try decodeAnswer(r.0, code: r.1)
        }
        throw BrowserError(message: "Mac je nedostupný. Je aplikácia na Macu spustená?")
    }

    private func direct(_ method: String, _ path: String, _ bodyData: Data?, _ c: Connection) async -> (Data, Int)? {
        for base in basesToTry(c) {
            guard let url = URL(string: "\(base)\(path)?t=\(c.token)") else { continue }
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
            throw BrowserError(message: "Mac je nedostupný.")
        }
        guard relayOnline else { throw BrowserError(message: "Bez spojenia s Macom – ani Wi‑Fi, ani internet.") }
        let id = "q" + String(Int.random(in: 1..<2_000_000_000), radix: 36)
        var msg: [String: Any] = ["from": "phone", "kind": "req", "id": id, "method": method, "path": path]
        if let b = bodyData, let o = try? JSONSerialization.jsonObject(with: b) { msg["body"] = o }
        guard let plain = try? JSONSerialization.data(withJSONObject: msg), let sealed = Box.seal(plain, keyB64: key) else {
            throw BrowserError(message: "Požiadavku sa nepodarilo pripraviť.")
        }
        var r = URLRequest(url: url)
        r.httpMethod = "POST"
        r.httpBody = Data(sealed.utf8)
        r.setValue("text/plain", forHTTPHeaderField: "Content-Type")
        guard let res = try? await quick.data(for: r), (res.1 as? HTTPURLResponse)?.statusCode == 200 else {
            throw BrowserError(message: "Požiadavku sa nepodarilo odoslať cez internet.")
        }
        for _ in 0..<150 {                                   // up to 30 s
            try await Task.sleep(nanoseconds: 200_000_000)
            guard let total = relayPartCount[id], let parts = relayParts[id], parts.count >= total else { continue }
            let b64 = (0..<total).compactMap { parts[$0] }.joined()
            let code = relayCode[id] ?? 200
            relayParts[id] = nil; relayPartCount[id] = nil; relayCode[id] = nil
            guard let d = Data(base64Encoded: b64) else { throw BrowserError(message: "Poškodená odpoveď z Macu.") }
            return (d, code)
        }
        throw BrowserError(message: "Mac neodpovedá. Je aplikácia na Macu spustená a aktualizovaná (1.10 alebo novšia)?")
    }

    private func decodeAnswer<T: Decodable>(_ data: Data, code: Int) throws -> T {
        if code != 200 {
            let msg = (try? JSONDecoder().decode(ErrorBody.self, from: data))?.error ?? "Chyba \(code)"
            if code == 404 && msg == "unknown" {
                throw BrowserError(message: "Knižnica potrebuje novšiu aplikáciu na Macu (1.11 alebo novšiu). Aktualizujte ju na Macu.")
            }
            throw BrowserError(message: msg)
        }
        do { return try JSONDecoder().decode(T.self, from: data) } catch {
            throw BrowserError(message: "Neočakávaná odpoveď z Macu – aktualizujte aplikáciu na Macu.")
        }
    }
}

// MARK: - Library browser: Knižnica › Projekt › Sekvencia

enum Route: Hashable {
    case library(String)
    case project(String, String)
    case sequence(ProjectInfo)
}
struct NewPrefill: Identifiable { let lib: String; let proj: String; var id: String { lib + "|" + proj } }

struct ProjectsView: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    @State private var all: [ProjectInfo] = []
    @State private var loading = false
    @State private var loaded = false
    @State private var error: String?
    @State private var path: [Route] = []
    @State private var newPrefill: NewPrefill?
    @State private var showConnections = false

    var body: some View {
        NavigationStack(path: $path) {
            List {
                errorSection
                Section(header: Text(store.active?.name ?? "")) {
                    if loading && all.isEmpty {
                        HStack(spacing: 10) { ProgressView(); Text("Načítavam z Macu…").foregroundColor(.secondary) }
                    } else if all.isEmpty && error == nil {
                        Text("Na Macu zatiaľ nie je nič uložené.").foregroundColor(.secondary)
                    }
                    ForEach(Lib.keys(all) { $0.lib }, id: \.self) { lib in
                        let items = all.filter { $0.lib == lib }
                        NavigationLink(value: Route.library(lib)) {
                            GroupRow(title: lib, subtitle: Lib.plural(Set(items.map { $0.proj }).count, "projekt", "projekty", "projektov"), current: items.contains { $0.current == true })
                        }
                    }
                }
                Section {
                    Button { newPrefill = NewPrefill(lib: "", proj: "") } label: { Label("Nová knižnica", systemImage: "plus.circle.fill") }
                    Button { showConnections = true } label: { Label("Iný Mac alebo odkaz…", systemImage: "link") }
                }
            }
            .refreshable { await load() }
            .navigationTitle("Knižnice")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Hotovo") { dismiss() } } }
            .navigationDestination(for: Route.self) { r in destination(r) }
        }
        .sheet(item: $newPrefill) { p in NewProjectView(lib: p.lib, proj: p.proj, onCreated: { dismiss() }).environmentObject(store) }
        .sheet(isPresented: $showConnections) { ConnectionsView().environmentObject(store) }
        .task {
            await load()
            // open straight in the project that is open on the Mac
            if !loaded, let cur = all.first(where: { $0.current == true }) {
                path = [.library(cur.lib), .project(cur.lib, cur.proj)]
            }
            loaded = true
        }
        .preferredColorScheme(.dark)
    }

    @ViewBuilder private var errorSection: some View {
        if let e = error { Section { Text(e).foregroundColor(.orange).font(.footnote) } }
    }

    @ViewBuilder private func destination(_ r: Route) -> some View {
        switch r {
        case .library(let lib):
            List {
                errorSection
                Section {
                    ForEach(Lib.keys(all.filter { $0.lib == lib }) { $0.proj }, id: \.self) { proj in
                        let items = all.filter { $0.lib == lib && $0.proj == proj }
                        NavigationLink(value: Route.project(lib, proj)) {
                            GroupRow(title: proj, subtitle: Lib.plural(items.count, "sekvencia", "sekvencie", "sekvencií"), current: items.contains { $0.current == true })
                        }
                    }
                }
                Section {
                    Button { newPrefill = NewPrefill(lib: lib == Lib.noLib ? "" : lib, proj: "") } label: { Label("Nový projekt", systemImage: "plus.circle.fill") }
                }
            }
            .refreshable { await load() }
            .navigationTitle(lib)
            .navigationBarTitleDisplayMode(.inline)
        case .project(let lib, let proj):
            List {
                errorSection
                Section(footer: Text("Ťuknutím na sekvenciu uvidíte jej zápisy, môžete ich exportovať alebo sekvenciu otvoriť na Macu.")) {
                    ForEach(all.filter { $0.lib == lib && $0.proj == proj }.sorted { $0.seq.localizedStandardCompare($1.seq) == .orderedAscending }) { p in
                        NavigationLink(value: Route.sequence(p)) { ProjectRow(p: p) }
                    }
                }
                Section {
                    Button { newPrefill = NewPrefill(lib: lib == Lib.noLib ? "" : lib, proj: proj == Lib.noProj ? "" : proj) } label: { Label("Nová sekvencia", systemImage: "plus.circle.fill") }
                }
            }
            .refreshable { await load() }
            .navigationTitle(proj)
            .navigationBarTitleDisplayMode(.inline)
        case .sequence(let p):
            ProjectDetailView(info: p, onSwitched: { dismiss() })
        }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do {
            let r: ProjectList = try await store.macAPI("GET", "/api/projects")
            all = r.projects
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }
}

struct GroupRow: View {
    let title: String
    let subtitle: String
    let current: Bool
    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.body.bold()).foregroundColor(.white).lineLimit(2)
                Text(subtitle).font(.caption).foregroundColor(.secondary)
            }
            Spacer()
            if current { CurrentBadge() }
        }
    }
}

struct CurrentBadge: View {
    var body: some View {
        Text("NA MACU").font(.caption2.bold())
            .padding(.horizontal, 7).padding(.vertical, 3)
            .background(Color.green.opacity(0.2)).foregroundColor(.green)
            .clipShape(Capsule())
    }
}

struct ProjectRow: View {
    let p: ProjectInfo
    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 3) {
                Text(p.seq).font(.body.bold()).foregroundColor(.white).lineLimit(2)
                Text(subtitle).font(.caption).foregroundColor(.secondary)
            }
            Spacer()
            if p.current == true { CurrentBadge() }
        }
    }
    private var subtitle: String {
        var parts = [Fmt.entries(p.count ?? 0)]
        if p.unsaved == true { parts.append("zatiaľ neuložená") } else if let d = Fmt.date(p.modified) { parts.append(d) }
        return parts.joined(separator: " · ")
    }
}

struct ProjectDetailView: View {
    @EnvironmentObject var store: Store
    let info: ProjectInfo
    var onSwitched: () -> Void
    @State private var detail: ProjectDetail?
    @State private var error: String?
    @State private var busy = false
    @State private var confirmOpen = false
    @State private var shareURL: ShareItem?

    var body: some View {
        List {
            if let e = error {
                Section { Text(e).foregroundColor(.orange).font(.footnote) }
            }
            Section(header: Text(info.title)) {
                if info.current == true {
                    Label("Táto sekvencia je otvorená na Macu", systemImage: "checkmark.circle.fill").foregroundColor(.green)
                } else {
                    Button { confirmOpen = true } label: {
                        HStack {
                            Label("Otvoriť na Macu", systemImage: "laptopcomputer")
                            if busy { Spacer(); ProgressView() }
                        }
                    }
                    .disabled(busy)
                }
                Menu {
                    Button("Poznámky (TXT)") { share("txt") }
                    Button("Avid markery (TXT)") { share("avid") }
                    Button("Tabuľka (CSV / Excel)") { share("csv") }
                } label: { Label("Exportovať…", systemImage: "square.and.arrow.up") }
                .disabled(detail == nil)
            }
            Section(header: Text(detail.map { "Zápisy · \(Fmt.entries($0.entries.count))" } ?? "Zápisy")) {
                if detail == nil && error == nil {
                    HStack(spacing: 10) { ProgressView(); Text("Načítavam…").foregroundColor(.secondary) }
                }
                if let d = detail {
                    if d.entries.isEmpty { Text("Žiadne zápisy.").foregroundColor(.secondary) }
                    ForEach(Array(sorted(d.entries).enumerated()), id: \.offset) { _, e in
                        VStack(alignment: .leading, spacing: 3) {
                            HStack {
                                Text(e.tc).font(.system(size: 16, weight: .semibold, design: .monospaced)).foregroundColor(.tcGreen)
                                Spacer()
                                Text(e.label).font(.subheadline.bold()).foregroundColor(.tag)
                            }
                            if !e.note.isEmpty { Text(e.note).font(.body) }
                            if let by = e.by, !by.isEmpty { Text("📱 " + by).font(.caption2).foregroundColor(.secondary) }
                        }
                        .padding(.vertical, 2)
                    }
                }
            }
        }
        .refreshable { await load() }
        .navigationTitle(info.seq)
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .sheet(item: $shareURL) { item in ShareSheet(items: [item.url]) }
        .confirmationDialog("Otvoriť túto sekvenciu na Macu?", isPresented: $confirmOpen, titleVisibility: .visible) {
            Button("Otvoriť na Macu") { Task { await openOnMac() } }
        } message: { Text("Mac najprv automaticky uloží to, čo má teraz otvorené.") }
    }

    private func sorted(_ e: [Entry]) -> [Entry] { e.sorted { TC.frames($0.tc) < TC.frames($1.tc) } }

    private func load() async {
        do {
            let d: ProjectDetail = try await store.macAPI("GET", "/api/projects/\(info.id)")
            detail = d
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func share(_ kind: String) {
        guard let d = detail else { return }
        if let u = store.exportFile(kind, entries: d.entries, project: d.name, sequence: d.sequence ?? "", day: d.day ?? "") {
            shareURL = ShareItem(url: u)
        }
    }

    private func openOnMac() async {
        busy = true
        defer { busy = false }
        do {
            let r: ActionResult = try await store.macAPI("POST", "/api/projects/open", body: ["id": info.id, "by": store.myName])
            if r.ok {
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                onSwitched()
            } else {
                error = r.error ?? "Sekvenciu sa nepodarilo otvoriť."
            }
        } catch {
            self.error = error.localizedDescription
        }
    }
}

struct NewProjectView: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    var onCreated: () -> Void
    @State private var lib: String
    @State private var proj: String
    @State private var seq = ""
    @State private var busy = false
    @State private var error: String?
    private let title: String

    init(lib: String, proj: String, onCreated: @escaping () -> Void) {
        _lib = State(initialValue: lib)
        _proj = State(initialValue: proj)
        self.onCreated = onCreated
        title = lib.isEmpty ? "Nová knižnica" : (proj.isEmpty ? "Nový projekt" : "Nová sekvencia")
    }

    var body: some View {
        NavigationView {
            Form {
                Section(footer: Text("Mac najprv uloží to, čo má otvorené, potom založí a otvorí novú sekvenciu.")) {
                    TextField("Knižnica (napr. HOTEL SK)", text: $lib)
                    TextField("Projekt (napr. Epizóda 3)", text: $proj)
                    TextField("Sekvencia (napr. SEQ01)", text: $seq)
                }
                if let e = error { Section { Text(e).foregroundColor(.orange).font(.footnote) } }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Zrušiť") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else {
                        Button("Založiť") { Task { await create() } }
                            .bold()
                            .disabled(lib.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
        }
        .preferredColorScheme(.dark)
    }

    private func create() async {
        busy = true
        defer { busy = false }
        let t = { (s: String) in s.trimmingCharacters(in: .whitespaces) }
        do {
            let r: ActionResult = try await store.macAPI("POST", "/api/projects/new",
                body: ["project": t(lib), "sequence": t(proj), "day": t(seq), "by": store.myName])
            if r.ok {
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                dismiss()
                onCreated()
            } else {
                error = r.error ?? "Nepodarilo sa založiť."
            }
        } catch {
            self.error = error.localizedDescription
        }
    }
}
