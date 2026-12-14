import SwiftUI
import Network
import UIKit
import CryptoKit

// MARK: - Finding Macs on the Wi‑Fi (Bonjour "_tclogger._tcp") – pairing without the QR code
// The Mac announces itself with its relay id and addresses. A paired Mac found this way also gets its
// current addresses refreshed (new Wi‑Fi, new IP) – the iPhone reconnects by itself.

final class MacFinder: ObservableObject {
    struct Found: Identifiable, Equatable { var id: String; var name: String; var addrs: [String] }
    @Published var found: [Found] = []
    var onFound: ((Found) -> Void)?
    private var browser: NWBrowser?

    func start() {
        guard browser == nil else { return }
        let b = NWBrowser(for: .bonjourWithTXTRecord(type: "_tclogger._tcp", domain: nil), using: .tcp)
        b.browseResultsChangedHandler = { [weak self] results, _ in
            var list: [Found] = []
            for r in results {
                guard case let .service(name, _, _, _) = r.endpoint else { continue }
                var txt: [String: String] = [:]
                if case let .bonjour(rec) = r.metadata { txt = rec.dictionary }
                let addrs = (txt["addrs"] ?? "").split(separator: ",").map(String.init).filter { !$0.isEmpty }
                list.append(Found(id: txt["id"] ?? name, name: name, addrs: addrs))
            }
            DispatchQueue.main.async {
                self?.found = list
                for f in list { self?.onFound?(f) }
            }
        }
        b.stateUpdateHandler = { [weak self] st in
            if case .failed = st { DispatchQueue.main.async { self?.browser?.cancel(); self?.browser = nil } }
        }
        b.start(queue: .main)
        browser = b
    }
    func restart() { browser?.cancel(); browser = nil; start() }
}

extension Store {
    /// a paired Mac seen on the Wi‑Fi: use its current addresses first
    func noteFound(_ f: MacFinder.Found) {
        guard !f.addrs.isEmpty, let i = connections.firstIndex(where: { $0.id == f.id }) else { return }
        let fresh = f.addrs.map { "http://\($0)" }
        let merged = Array((fresh + connections[i].bases.filter { !fresh.contains($0) }).prefix(6))
        if merged != connections[i].bases {
            connections[i].bases = merged
            if connections[i].id == activeId && !lanOnline { restart() }
        }
    }

    /// Asks the Mac to pair (the Mac shows "Povoliť"); on success the Mac answers with the same link as its QR code.
    func pair(with f: MacFinder.Found, code: String) async -> String? {
        struct R: Decodable { var ok: Bool; var link: String?; var error: String? }
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 90; cfg.timeoutIntervalForResource = 100
        let session = URLSession(configuration: cfg)
        let who = myName.isEmpty ? UIDevice.current.name : myName
        guard let body = try? JSONSerialization.data(withJSONObject: ["name": who, "code": code, "device": UIDevice.current.model]) else { return L("Chyba.") }
        var lastError = L("Mac sa nepodarilo zastihnúť. Je na rovnakej Wi‑Fi a je Timecode Logger spustený?")
        for a in f.addrs {
            guard let url = URL(string: "http://\(a)/api/pair") else { continue }
            var r = URLRequest(url: url); r.httpMethod = "POST"; r.httpBody = body
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            guard let res = try? await session.data(for: r) else { continue }
            let ans = try? JSONDecoder().decode(R.self, from: res.0)
            if let link = ans?.link, ans?.ok == true {
                if add(link) { return nil }
                return L("Odpoveď z Macu sa nepodarilo použiť.")
            }
            lastError = ans?.error ?? lastError
            if (res.1 as? HTTPURLResponse)?.statusCode == 403 { return lastError }
        }
        return lastError
    }
}

/// "Macy v tejto Wi‑Fi" – part of the pairing screen
struct FoundMacsSection: View {
    @EnvironmentObject var store: Store
    @ObservedObject var finder: MacFinder
    var onDone: (() -> Void)?
    @State private var waiting: String?
    @State private var code = ""
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(LK("Macy v tejto Wi‑Fi")).font(.headline)
            if finder.found.isEmpty {
                HStack(spacing: 8) { ProgressView(); Text(LK("Hľadám Mac s otvoreným Timecode Loggerom…")).font(.footnote).foregroundColor(.secondary) }
            }
            ForEach(finder.found) { f in
                let paired = store.connections.contains { $0.id == f.id }
                HStack {
                    Image(systemName: "laptopcomputer").font(.title3)
                    Text(f.name).font(.body.bold()).lineLimit(1)
                    Spacer()
                    if waiting == f.id { ProgressView() }
                    else if paired {
                        Label(LK("Spárované"), systemImage: "checkmark.circle.fill").font(.caption.bold()).foregroundColor(.green)
                    } else {
                        Button(LK("Pripojiť")) { Task { await connect(f) } }.buttonStyle(.borderedProminent).tint(Color.tclAccent).disabled(waiting != nil)
                    }
                }
                .padding(12).background(Color.panel).clipShape(RoundedRectangle(cornerRadius: 12))
            }
            if waiting != nil {
                Text(L("Na Macu kliknite „Povoliť“. Kód:") + " \(code)").font(.callout.bold()).foregroundColor(.tcGreen)
            }
            if let e = error { Text(e).font(.footnote).foregroundColor(.orange) }
        }
        .onAppear { finder.restart() }
    }

    private func connect(_ f: MacFinder.Found) async {
        code = String(format: "%04d", Int.random(in: 0..<10000))
        waiting = f.id; error = nil
        let err = await store.pair(with: f, code: code)
        waiting = nil
        if let e = err { error = e } else { UINotificationFeedbackGenerator().notificationOccurred(.success); onDone?() }
    }
}

// MARK: - Pairing with a 6-digit code from the Mac (works from any network, through the encrypted relay)

extension Store {
    func pair(code raw: String) async -> String? {
        let code = raw.filter { $0.isNumber }
        guard code.count == 6 else { return L("Zadajte 6-miestny kód z Macu.") }
        let hex = SHA256.hash(data: Data("tcl-pair-topic:\(code)".utf8)).map { String(format: "%02x", $0) }.joined()
        let topic = "tclpair-" + String(hex.prefix(24))
        let key = Data(SHA256.hash(data: Data("tcl-pair-key:\(code)".utf8))).base64EncodedString()
        let nonce = UUID().uuidString
        let who = myName.isEmpty ? UIDevice.current.name : myName
        let msg: [String: Any] = ["from": "phone", "kind": "pair", "name": who, "device": UIDevice.current.model, "nonce": nonce]
        guard let plain = try? JSONSerialization.data(withJSONObject: msg), let sealed = Box.seal(plain, keyB64: key),
              let postURL = URL(string: "\(Store.relayBase)/\(topic)") else { return L("Chyba.") }
        let since = Int(Date().timeIntervalSince1970) - 5
        var r = URLRequest(url: postURL); r.httpMethod = "POST"; r.httpBody = Data(sealed.utf8)
        r.setValue("text/plain", forHTTPHeaderField: "Content-Type")
        guard let res = try? await quick.data(for: r), (res.1 as? HTTPURLResponse)?.statusCode == 200 else {
            return L("Bez internetu sa kód nedá použiť.")
        }
        guard let pollURL = URL(string: "\(Store.relayBase)/\(topic)/json?poll=1&since=\(since)") else { return L("Chyba.") }
        for _ in 0..<60 {                                    // up to 2 minutes – the Mac waits for "Povoliť"
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            guard let p = try? await quick.data(from: pollURL), let text = String(data: p.0, encoding: .utf8) else { continue }
            for line in text.split(separator: "\n") {
                guard let o = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any],
                      (o["event"] as? String) == "message", let body = o["message"] as? String,
                      let d = Box.open(body, keyB64: key),
                      let a = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
                      (a["from"] as? String) == "mac", (a["nonce"] as? String) == nonce else { continue }
                if (a["kind"] as? String) == "pairok", let link = a["link"] as? String {
                    return add(link) ? nil : L("Odpoveď z Macu sa nepodarilo použiť.")
                }
                if (a["kind"] as? String) == "pairno" { return L("Na Macu odmietnuté.") }
            }
        }
        return L("Mac neodpovedal. Je kód správny a platný (10 minút)?")
    }
}

struct CodePairSection: View {
    @EnvironmentObject var store: Store
    var onDone: (() -> Void)?
    @State private var code = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(LK("Pripojiť kódom (aj z inej Wi‑Fi)")).font(.headline)
            Text(LK("Na Macu: tlačidlo iPhone › Zobraziť kód na pripojenie.")).font(.footnote).foregroundColor(.secondary)
            HStack {
                TextField("000 000", text: $code)
                    .keyboardType(.numberPad).font(.system(size: 26, weight: .bold, design: .monospaced))
                    .padding(.horizontal, 12).padding(.vertical, 8).background(Color.panel).clipShape(RoundedRectangle(cornerRadius: 10))
                if busy { ProgressView().padding(.horizontal, 8) }
                else {
                    Button(LK("Pripojiť")) { Task { await go() } }
                        .buttonStyle(.borderedProminent).tint(Color.tclAccent)
                        .disabled(code.filter { $0.isNumber }.count != 6)
                }
            }
            if busy { Text(LK("Na Macu kliknite „Povoliť“…")).font(.footnote.bold()).foregroundColor(.tcGreen) }
            if let e = error { Text(e).font(.footnote).foregroundColor(.orange) }
        }
    }

    private func go() async {
        busy = true; error = nil
        let e = await store.pair(code: code)
        busy = false
        if let e = e { error = e } else { UINotificationFeedbackGenerator().notificationOccurred(.success); onDone?() }
    }
}
