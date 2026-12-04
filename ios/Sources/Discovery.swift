import SwiftUI
import Network
import UIKit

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
                        Button(LK("Pripojiť")) { Task { await connect(f) } }.buttonStyle(.borderedProminent).tint(.blue).disabled(waiting != nil)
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
