import SwiftUI
import Security

// Cloud (Nextcloud / WebDAV) shared with Rundown Companion: the same QR code ("Spárovať iPhone" in Rundown Companion on the Mac)
// pairs this app with the library `RUNDOWN APPS/01 LIBRARY/<knižnica>/<scenár>/<scenár>.rundown`. The user can pick a scenario
// and log straight into it; logs are written back into the file in the cloud (same rules as the local file, see RundownStore.save).
// Logging without any library keeps working – the cloud is optional.

enum CloudKey {
    private static let service = "sk.creativision.tclogger.cloud"
    static func save(_ value: String) {
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "login"]
        SecItemDelete(base as CFDictionary)
        var add = base
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(add as CFDictionary, nil)
    }
    static func load() -> String? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "login",
                                kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }
    static func delete() {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "login"]
        SecItemDelete(q as CFDictionary)
    }
}

struct DavItem: Identifiable, Hashable, Codable {
    let name: String
    let isDir: Bool
    let path: String          // from the user's root, without a leading slash
    var etag = ""
    var id: String { path }
}

enum DavError: LocalizedError {
    case badURL, http(Int), parse
    var errorDescription: String? {
        switch self {
        case .badURL: return L("Neplatná adresa servera.")
        case .http(let c): return c == 401 ? L("Nesprávne meno alebo heslo (401).") : c == 404 ? L("Priečinok sa nenašiel (404).") : L("Server odpovedal chybou") + " \(c)."
        case .parse: return L("Odpoveď servera sa nedá prečítať.")
        }
    }
}

final class Dav {
    let server: String, user: String, auth: String
    let root = "RUNDOWN APPS"

    init(server: String, user: String, password: String) {
        var s = server.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.lowercased().hasPrefix("http") { s = "https://" + s }
        while s.hasSuffix("/") { s.removeLast() }
        self.server = s; self.user = user
        auth = "Basic " + Data("\(user):\(password)".utf8).base64EncodedString()
    }

    private func url(_ path: String) -> URL? {
        let enc = { (p: String) -> String in p.addingPercentEncoding(withAllowedCharacters: CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? p }
        let u = user.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? user
        var s = server + "/remote.php/dav/files/" + u
        for part in path.split(separator: "/") { s += "/" + enc(String(part)) }
        return URL(string: s)
    }

    private func request(_ path: String, method: String, depth: String? = nil, body: Data? = nil) async throws -> (Data, HTTPURLResponse?) {
        guard let u = url(path) else { throw DavError.badURL }
        var r = URLRequest(url: u)
        r.httpMethod = method
        r.timeoutInterval = 60
        r.cachePolicy = .reloadIgnoringLocalCacheData
        r.setValue(auth, forHTTPHeaderField: "Authorization")
        if let d = depth { r.setValue(d, forHTTPHeaderField: "Depth") }
        if method == "PROPFIND" {
            r.setValue("application/xml", forHTTPHeaderField: "Content-Type")
            r.httpBody = Data("<?xml version=\"1.0\"?><d:propfind xmlns:d=\"DAV:\"><d:prop><d:resourcetype/><d:getetag/></d:prop></d:propfind>".utf8)
        }
        if let b = body { r.httpBody = b; r.setValue("application/json", forHTTPHeaderField: "Content-Type"); r.timeoutInterval = 120 }
        let (data, resp) = try await URLSession.shared.data(for: r)
        if let h = resp as? HTTPURLResponse, h.statusCode >= 400 { throw DavError.http(h.statusCode) }
        return (data, resp as? HTTPURLResponse)
    }

    func list(_ path: String) async throws -> [DavItem] {
        let data = try await request(path, method: "PROPFIND", depth: "1").0
        let p = PropParser()
        let x = XMLParser(data: data)
        x.shouldProcessNamespaces = true
        x.delegate = p
        guard x.parse() else { throw DavError.parse }
        let prefix = "/remote.php/dav/files/"
        var out: [DavItem] = []
        for (i, e) in p.entries.enumerated() {
            if i == 0 { continue }
            var rel = e.href.removingPercentEncoding ?? e.href
            if let r = rel.range(of: prefix) { rel = String(rel[r.upperBound...]) }
            if let slash = rel.firstIndex(of: "/") { rel = String(rel[rel.index(after: slash)...]) } else { rel = "" }
            while rel.hasSuffix("/") { rel.removeLast() }
            let name = rel.split(separator: "/").last.map(String.init) ?? rel
            if name.isEmpty { continue }
            out.append(DavItem(name: name.precomposedStringWithCanonicalMapping, isDir: e.isDir, path: rel, etag: e.etag.replacingOccurrences(of: "\"", with: "")))
        }
        return out
    }
    func get(_ path: String) async throws -> Data { try await request(path, method: "GET").0 }
    func put(_ path: String, _ data: Data) async throws { _ = try await request(path, method: "PUT", body: data) }
}

private final class PropParser: NSObject, XMLParserDelegate {
    struct Entry { var href = ""; var isDir = false; var etag = "" }
    var entries: [Entry] = []
    private var cur: Entry?
    private var text = ""
    func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName q: String?, attributes a: [String: String] = [:]) {
        if name == "response" { cur = Entry() }
        if name == "collection" { cur?.isDir = true }
        text = ""
    }
    func parser(_ parser: XMLParser, foundCharacters s: String) { text += s }
    func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName q: String?) {
        if name == "href" { cur?.href = text.trimmingCharacters(in: .whitespacesAndNewlines) }
        if name == "getetag" { cur?.etag = text.trimmingCharacters(in: .whitespacesAndNewlines) }
        if name == "response", let c = cur { entries.append(c); cur = nil }
    }
}

/// QR from Rundown Companion: rundownapp://pair?s=<server>&u=<user>&k=<app password>&l=<library>
struct CloudPair {
    let server: String, user: String, key: String, lib: String
    init?(_ text: String) {
        guard let c = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)), c.scheme == "rundownapp", c.host == "pair" else { return nil }
        let q = Dictionary(uniqueKeysWithValues: (c.queryItems ?? []).compactMap { i in i.value.map { (i.name, $0) } })
        guard let s = q["s"], let u = q["u"], let k = q["k"], !s.isEmpty, !u.isEmpty, !k.isEmpty else { return nil }
        server = s; user = u; key = k; lib = q["l"] ?? ""
    }
}

final class CloudStore: ObservableObject {
    static let shared = CloudStore()
    @Published var dav: Dav?
    init() {
        if let s = CloudKey.load(), let d = s.data(using: .utf8), let o = try? JSONSerialization.jsonObject(with: d) as? [String: String],
           let srv = o["server"], let u = o["user"], let k = o["key"], !srv.isEmpty, !u.isEmpty, !k.isEmpty { dav = Dav(server: srv, user: u, password: k) }
    }
    func login(server: String, user: String, key: String, lib: String) async throws {
        let d = Dav(server: server, user: user, password: key)
        _ = try await d.list(d.root)                         // verifies the login
        if let j = try? JSONSerialization.data(withJSONObject: ["server": server, "user": user, "key": key]), let s = String(data: j, encoding: .utf8) { CloudKey.save(s) }
        if !lib.isEmpty { UserDefaults.standard.set(lib, forKey: "tcl.cloudLib") }
        await MainActor.run { dav = d }
    }
    func logout() { CloudKey.delete(); dav = nil }
}

// MARK: - UI

struct CloudScenario: Identifiable, Hashable {
    let folder: DavItem
    let file: DavItem
    var title: String
    var scenes: Int
    var days: Int
    var id: String { file.path }
}

/// Library browser: libraries → scenarios of the library. A tap on a scenario returns its title, content and path in the cloud.
struct CloudBrowserView: View {
    var onPick: (String, Data, String) -> Void
    @ObservedObject private var cloud = CloudStore.shared
    @Environment(\.dismiss) private var dismiss
    @State private var scanning = false
    @State private var busy = false
    @State private var err = ""
    @State private var manual = false
    @State private var server = ""
    @State private var user = ""
    @State private var pass = ""
    @State private var libs: [DavItem] = []
    @State private var lib = UserDefaults.standard.string(forKey: "tcl.cloudLib") ?? ""
    @State private var docs: [CloudScenario] = []
    @State private var query = ""

    var body: some View {
        NavigationView {
            Group {
                if cloud.dav == nil { pairView } else { browser }
            }
            .navigationTitle(L("Cloud – knižnice scenárov"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(LK("Zavrieť")) { dismiss() } }
                if cloud.dav != nil { ToolbarItem(placement: .primaryAction) { Button(LK("Odhlásiť z cloudu")) { cloud.logout(); docs = []; libs = [] } } }
            }
        }
        .sheet(isPresented: $scanning) {
            ScannerSheet { code in
                scanning = false
                if let p = CloudPair(code) { Task { await login(p.server, p.user, p.key, p.lib) } }
                else { err = L("Tento QR kód nepatrí Rundown Companion.") }
            }
        }
    }

    private var pairView: some View {
        ScrollView {
            VStack(spacing: 18) {
                Image(systemName: "qrcode.viewfinder").font(.system(size: 64)).foregroundColor(Color.tclAccent).padding(.top, 24)
                Text(LK("Naskenujte QR kód z Rundown Companion (Nastavenia › Súbory a cloud › Spárovať iPhone). Logovať sa dá aj bez knižnice.")).multilineTextAlignment(.center).foregroundColor(.secondary)
                Button { err = ""; scanning = true } label: { Label(LK("Naskenovať QR kód"), systemImage: "camera").frame(maxWidth: .infinity) }
                    .buttonStyle(.borderedProminent).controlSize(.large).disabled(busy)
                if busy { ProgressView(L("Overujem prihlásenie…")) }
                if !err.isEmpty { Text(err).foregroundColor(.red).multilineTextAlignment(.center) }
                DisclosureGroup(L("Prihlásiť ručne"), isExpanded: $manual) {
                    VStack(spacing: 10) {
                        TextField(L("Server, napr. cloud.priklad.sk"), text: $server).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL).textFieldStyle(.roundedBorder)
                        TextField(L("Používateľ"), text: $user).textInputAutocapitalization(.never).autocorrectionDisabled().textFieldStyle(.roundedBorder)
                        SecureField(L("Heslo aplikácie"), text: $pass).textFieldStyle(.roundedBorder)
                        Button(L("Prihlásiť")) { Task { await login(server, user, pass, "") } }.buttonStyle(.bordered).disabled(busy || server.isEmpty || user.isEmpty || pass.isEmpty)
                    }.padding(.top, 8)
                }
            }
            .padding(24)
        }
    }

    private var browser: some View {
        List {
            if libs.count > 1 || lib.isEmpty {
                Section(header: Text(LK("Knižnica"))) {
                    Picker(L("Knižnica"), selection: $lib) {
                        ForEach(libs) { l in Text(l.name).tag(l.name) }
                    }
                    .onChange(of: lib) { v in UserDefaults.standard.set(v, forKey: "tcl.cloudLib"); Task { await loadDocs() } }
                }
            }
            Section(header: Text(L("Scenáre") + (lib.isEmpty ? "" : " – " + lib))) {
                if busy && docs.isEmpty { ProgressView(L("Načítavam…")) }
                if !err.isEmpty { Text(err).foregroundColor(.red) }
                ForEach(docs.filter { query.isEmpty || $0.title.localizedCaseInsensitiveContains(query) || $0.folder.name.localizedCaseInsensitiveContains(query) }) { d in
                    Button { Task { await pick(d) } } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(d.title).foregroundColor(.primary)
                                Text("\(d.days) " + L("dní") + " · \(d.scenes) " + L("scén")).font(.caption).foregroundColor(.secondary)
                            }
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption).foregroundColor(.secondary)
                        }
                    }
                }
                if !busy && docs.isEmpty && err.isEmpty { Text(LK("Žiadne scenáre v tejto knižnici.")).foregroundColor(.secondary) }
            }
        }
        .searchable(text: $query, prompt: L("Hľadať scenár"))
        .task { await loadLibs() }
        .refreshable { await loadDocs() }
    }

    private func login(_ s: String, _ u: String, _ k: String, _ l: String) async {
        busy = true; err = ""
        do { try await cloud.login(server: s, user: u, key: k, lib: l); if !l.isEmpty { lib = l } }
        catch { err = error.localizedDescription }
        busy = false
    }

    private func loadLibs() async {
        guard let dav = cloud.dav else { return }
        do {
            libs = try await dav.list(dav.root + "/01 LIBRARY").filter { $0.isDir && !$0.name.hasPrefix(".") }.sorted { $0.name < $1.name }
            if lib.isEmpty || !libs.contains(where: { $0.name == lib }) { lib = libs.first?.name ?? "" }
            await loadDocs()
        } catch { err = error.localizedDescription }
    }

    private func loadDocs() async {
        guard let dav = cloud.dav, !lib.isEmpty else { return }
        busy = true; err = ""
        defer { busy = false }
        do {
            let folders = try await dav.list(dav.root + "/01 LIBRARY/" + lib)
                .filter { $0.isDir && !["ARCHIVE", "CASTING", "EXPORT"].contains($0.name.uppercased()) && !$0.name.hasPrefix(".") }
            var out: [CloudScenario] = []
            await withTaskGroup(of: CloudScenario?.self) { g in
                var next = 0
                func add() {
                    guard next < folders.count else { return }
                    let f = folders[next]; next += 1
                    g.addTask { await Self.scan(dav, f) }
                }
                for _ in 0..<4 { add() }
                while let r = await g.next() {
                    if let r = r { out.append(r); docs = out.sorted { $0.title.localizedCompare($1.title) == .orderedAscending } }
                    add()
                }
            }
            docs = out.sorted { $0.title.localizedCompare($1.title) == .orderedAscending }
        } catch { err = error.localizedDescription }
    }

    /// folder → .rundown file; only scenarios (no presentations, dispositions, plans, logs)
    private static func scan(_ dav: Dav, _ f: DavItem) async -> CloudScenario? {
        guard let items = try? await dav.list(f.path), let file = items.first(where: { !$0.isDir && $0.name.lowercased().hasSuffix(".rundown") }),
              let d = try? await dav.get(file.path), let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return nil }
        let k = (o["kind"] as? String) ?? ""
        guard k.isEmpty || k == "scen" else { return nil }
        let days = (o["days"] as? [[String: Any]]) ?? []
        var n = 0
        for day in days { n += ((day["blocks"] as? [[String: Any]]) ?? []).filter { ["scene", "tmz"].contains($0["type"] as? String ?? "") }.count }
        let t = ((o["title"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return CloudScenario(folder: f, file: file, title: t.isEmpty ? f.name : t, scenes: n, days: days.count)
    }

    private func pick(_ d: CloudScenario) async {
        guard let dav = cloud.dav else { return }
        busy = true; err = ""
        do { let data = try await dav.get(d.file.path); busy = false; onPick(d.title, data, d.file.path); dismiss() }
        catch { err = error.localizedDescription; busy = false }
    }
}
