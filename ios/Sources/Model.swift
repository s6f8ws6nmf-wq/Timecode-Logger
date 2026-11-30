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
    /// phone side only: "pending", "wifi", "internet"
    var delivery: String?
    var id: String { uid }
}

struct Op: Codable, Equatable {
    var type: String          // "log" | "update"
    var uid: String
    var tc: String?
    var label: String?
    var note: String?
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
    var tzOffsetMin: Int?
    var now: Double?
    var addrs: [String]?
}

struct Pairing: Codable, Equatable {
    var hosts: [String]       // "192.168.1.20:8765"
    var token: String
    var topic: String
    var key: String           // standard base64, 32 bytes

    /// Parses the Mac's QR code: http://IP:PORT/m?t=TOKEN#r=TOPIC&k=KEY(base64url)
    static func parse(_ text: String) -> Pairing? {
        guard let c = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              let host = c.host, let port = c.port,
              let token = c.queryItems?.first(where: { $0.name == "t" })?.value, !token.isEmpty,
              let frag = c.fragment else { return nil }
        var r: String?, k: String?
        for part in frag.split(separator: "&") {
            let kv = part.split(separator: "=", maxSplits: 1).map(String.init)
            if kv.count == 2 { if kv[0] == "r" { r = kv[1] } else if kv[0] == "k" { k = kv[1] } }
        }
        guard let topic = r, var key = k else { return nil }
        key = key.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while key.count % 4 != 0 { key += "=" }
        guard let kd = Data(base64Encoded: key), kd.count == 32 else { return nil }
        return Pairing(hosts: ["\(host):\(port)"], token: token, topic: topic, key: key)
    }
}

// MARK: - Timecode (PAL 25)

enum TC {
    static let fps = 25
    static let dayFrames = 86400 * 25
    static func string(_ frames: Int) -> String {
        let f = ((frames % dayFrames) + dayFrames) % dayFrames
        let ff = f % fps, s = f / fps
        return String(format: "%02d:%02d:%02d:%02d", s / 3600, (s / 60) % 60, s % 60, ff)
    }
    /// "10:00:05:12", "10.00.05.12" or digits only "10000512"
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
        return ((p[0] * 60 + p[1]) * 60 + p[2]) * fps + p[3]
    }
    static func frames(_ tc: String) -> Int {
        let p = tc.split(separator: ":").compactMap { Int($0) }
        guard p.count == 4 else { return 0 }
        return ((p[0] * 60 + p[1]) * 60 + p[2]) * fps + p[3]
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

    @Published var pairing: Pairing? { didSet { save("pairing", pairing); restart() } }
    @Published var offsetMs: Double = 0
    @Published var tzOffsetMin: Int = TimeZone.current.secondsFromGMT() / -60
    @Published var labels: [String] = ["PTZ", "CAM A", "CAM B", "CAM C", "CAM D", "IBA ZVUK"]
    @Published var project = ""
    @Published var sequence = ""
    @Published var day = ""
    @Published var macEntries: [Entry] = []          // full table, only while on the same Wi-Fi
    @Published var myEntries: [Entry] = []           // everything logged / edited on this phone
    @Published var queue: [Op] = []
    @Published var deleted: [String] = []            // deleted on this phone
    @Published var lanOnline = false
    @Published var relayOnline = false
    @Published var syncText = "čas z hodín iPhonu"
    @Published var keepAwake = true { didSet { UIApplication.shared.isIdleTimerDisabled = keepAwake; save("keepAwake", keepAwake) } }

    private var clockDelta: Double = 0               // Mac clock − iPhone clock (ms)
    private var activeHost: String?
    private var lastRelayId: String?
    private var lanTask: Task<Void, Never>?
    private var relayTask: Task<Void, Never>?
    private var flushing = false
    private var timer: Timer?

    private let quick: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 4; c.timeoutIntervalForResource = 8
        c.waitsForConnectivity = false
        return URLSession(configuration: c)
    }()
    private let stream: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 70; c.timeoutIntervalForResource = 24 * 3600
        return URLSession(configuration: c)
    }()

    init() {
        pairing = load("pairing")
        if let s: SavedState = load("macState") { apply(small: s) }
        myEntries = load("myEntries") ?? []
        queue = load("queue") ?? []
        deleted = load("deleted") ?? []
        clockDelta = load("clockDelta") ?? 0
        lastRelayId = load("lastRelayId")
        keepAwake = load("keepAwake") ?? true
        timer = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in
            Task { @MainActor in await self?.flush() }
        }
        restart()
    }

    // MARK: persistence
    private func save<T: Encodable>(_ k: String, _ v: T) {
        if let d = try? JSONEncoder().encode(v) { UserDefaults.standard.set(d, forKey: "tcl." + k) }
    }
    private func load<T: Decodable>(_ k: String) -> T? {
        guard let d = UserDefaults.standard.data(forKey: "tcl." + k) else { return nil }
        return try? JSONDecoder().decode(T.self, from: d)
    }
    struct SavedState: Codable { var offsetMs: Double?; var labels: [String]?; var project: String?; var sequence: String?; var day: String?; var tzOffsetMin: Int? }

    // MARK: timecode
    func currentFrames() -> Int {
        let macNow = Date().timeIntervalSince1970 * 1000 + clockDelta
        let local = macNow - Double(tzOffsetMin) * 60000
        let day = 86400000.0
        let ms = (local.truncatingRemainder(dividingBy: day) + day).truncatingRemainder(dividingBy: day)
        let f = Int(floor((ms + offsetMs) / 40))
        return ((f % TC.dayFrames) + TC.dayFrames) % TC.dayFrames
    }

    // MARK: actions
    @discardableResult
    func log(label: String) -> String {
        let tc = TC.string(currentFrames())                // capture first
        let uid = "i" + String(Int(Date().timeIntervalSince1970 * 1000), radix: 36) + String(Int.random(in: 0..<1_000_000), radix: 36)
        myEntries.append(Entry(uid: uid, tc: tc, label: label, note: "", src: "phone", delivery: "pending"))
        if myEntries.count > 1000 { myEntries.removeFirst(myEntries.count - 1000) }
        queue.append(Op(type: "log", uid: uid, tc: tc, label: label, note: ""))
        persistLocal()
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        Task { await flush() }
        return uid
    }

    func edit(uid: String, note: String, label: String, tc: String? = nil) {
        if let i = queue.firstIndex(where: { $0.type == "log" && $0.uid == uid }) {
            queue[i].note = note; queue[i].label = label          // not delivered yet → amend
            if let t = tc { queue[i].tc = t }
        } else {
            let prevTc = queue.last(where: { $0.type == "update" && $0.uid == uid })?.tc
            queue.removeAll { $0.type == "update" && $0.uid == uid }
            queue.append(Op(type: "update", uid: uid, tc: tc ?? prevTc, label: label, note: note))
        }
        if let i = myEntries.firstIndex(where: { $0.uid == uid }) {
            myEntries[i].note = note; myEntries[i].label = label; myEntries[i].delivery = "pending"
            if let t = tc { myEntries[i].tc = t }
        } else if let e = macEntries.first(where: { $0.uid == uid }) {
            myEntries.append(Entry(uid: uid, tc: tc ?? e.tc, label: label, note: note, src: e.src, delivery: "pending"))
        }
        if let i = macEntries.firstIndex(where: { $0.uid == uid }) {
            macEntries[i].note = note; macEntries[i].label = label
            if let t = tc { macEntries[i].tc = t }
        }
        persistLocal()
        Task { await flush() }
    }

    func delete(uid: String) {
        let neverSent = queue.contains { $0.type == "log" && $0.uid == uid }
        queue.removeAll { $0.uid == uid }
        if !neverSent { queue.append(Op(type: "delete", uid: uid, tc: nil, label: nil, note: nil)) }
        myEntries.removeAll { $0.uid == uid }
        macEntries.removeAll { $0.uid == uid }
        deleted.append(uid); if deleted.count > 500 { deleted.removeFirst(deleted.count - 500) }
        save("deleted", deleted)
        persistLocal()
        UINotificationFeedbackGenerator().notificationOccurred(.warning)
        Task { await flush() }
    }

    func entry(_ uid: String) -> Entry? {
        myEntries.first(where: { $0.uid == uid }) ?? macEntries.first(where: { $0.uid == uid })
    }

    /// Mac table (when available) merged with this phone's own entries, newest timecode first.
    var allEntries: [Entry] {
        var map: [String: Entry] = [:]
        for e in macEntries { map[e.uid] = e }
        for e in myEntries {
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
        myEntries.removeAll { $0.delivery != "pending" }
        persistLocal()
    }

    private func persistLocal() { save("myEntries", myEntries); save("queue", queue) }

    // MARK: delivery: Wi-Fi first, internet relay otherwise, keep queued when neither works
    func flush() async {
        guard !flushing, !queue.isEmpty, let p = pairing else { return }
        flushing = true
        defer { flushing = false }
        // batches small enough for one relay message
        var batch: [Op] = []
        for op in queue {
            batch.append(op)
            if let d = try? JSONEncoder().encode(batch), d.count > 2400 { batch.removeLast(); break }
        }
        if batch.isEmpty { batch = [queue[0]] }
        var via: String?
        if lanOnline, await postLAN(batch, p) { via = "wifi" }
        else if await postRelay(batch, p) { via = "internet" }
        else if !lanOnline, await postLAN(batch, p) { via = "wifi" }
        guard let v = via else { return }
        for op in batch {
            if let i = queue.firstIndex(of: op) { queue.remove(at: i) }
            if let i = myEntries.firstIndex(where: { $0.uid == op.uid }), !queue.contains(where: { $0.uid == op.uid }) {
                myEntries[i].delivery = v
            }
        }
        persistLocal()
        if !queue.isEmpty { Task { await flush() } }
    }

    private func hostsToTry(_ p: Pairing) -> [String] {
        var h = p.hosts
        if let a = activeHost { h.removeAll { $0 == a }; h.insert(a, at: 0) }
        return Array(h.prefix(4))
    }

    private func postLAN(_ ops: [Op], _ p: Pairing) async -> Bool {
        struct Body: Encodable { var ops: [Op] }
        guard let body = try? JSONEncoder().encode(Body(ops: ops)) else { return false }
        for host in hostsToTry(p) {
            guard let url = URL(string: "http://\(host)/api/ops?t=\(p.token)") else { continue }
            var r = URLRequest(url: url); r.httpMethod = "POST"; r.httpBody = body
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            if let res = try? await quick.data(for: r), (res.1 as? HTTPURLResponse)?.statusCode == 200 {
                activeHost = host; return true
            }
        }
        return false
    }

    private func postRelay(_ ops: [Op], _ p: Pairing) async -> Bool {
        struct Msg: Encodable { var from = "phone"; var kind = "ops"; var ops: [Op] }
        guard let plain = try? JSONEncoder().encode(Msg(ops: ops)),
              let sealed = Box.seal(plain, keyB64: p.key),
              let url = URL(string: "\(Store.relayBase)/\(p.topic)") else { return false }
        var r = URLRequest(url: url); r.httpMethod = "POST"; r.httpBody = Data(sealed.utf8)
        r.setValue("text/plain", forHTTPHeaderField: "Content-Type")
        guard let res = try? await quick.data(for: r) else { return false }
        let ok = (res.1 as? HTTPURLResponse)?.statusCode == 200
        if ok { relayOnline = true }
        return ok
    }

    // MARK: receiving
    func restart() {
        lanTask?.cancel(); relayTask?.cancel()
        lanOnline = false; relayOnline = false
        guard pairing != nil else { return }
        lanTask = Task { await lanLoop() }
        relayTask = Task { await relayLoop() }
    }

    /// Server-sent events from the Mac on the local network: full state incl. the whole table.
    private func lanLoop() async {
        while !Task.isCancelled {
            guard let p = pairing else { return }
            for host in hostsToTry(p) {
                if Task.isCancelled { return }
                guard let url = URL(string: "http://\(host)/api/events?t=\(p.token)") else { continue }
                do {
                    let (bytes, resp) = try await stream.bytes(from: url)
                    guard (resp as? HTTPURLResponse)?.statusCode == 200 else { continue }
                    activeHost = host
                    lanOnline = true
                    await syncTime(host: host, token: p.token)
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

    private func syncTime(host: String, token: String) async {
        struct T: Decodable { var now: Double; var tzOffsetMin: Int }
        guard let url = URL(string: "http://\(host)/api/time?t=\(token)") else { return }
        var best: (rtt: Double, delta: Double, tz: Int)?
        for _ in 0..<6 {
            let t0 = Date().timeIntervalSince1970 * 1000
            guard let res = try? await quick.data(from: url), let t = try? JSONDecoder().decode(T.self, from: res.0) else { return }
            let t1 = Date().timeIntervalSince1970 * 1000
            let rtt = t1 - t0
            if best == nil || rtt < best!.rtt { best = (rtt, t.now - (t0 + t1) / 2, t.tzOffsetMin) }
        }
        if let b = best {
            clockDelta = b.delta; tzOffsetMin = b.tz; save("clockDelta", clockDelta)
            syncText = "zosynchronizované s Macom (±\(max(1, Int(b.rtt / 2))) ms)"
        }
    }

    /// Encrypted messages from the Mac via ntfy.sh: small state (TC offset, buttons, names, Mac addresses).
    private func relayLoop() async {
        var backoff: UInt64 = 2
        while !Task.isCancelled {
            guard let p = pairing else { return }
            let since = lastRelayId ?? "12h"
            guard let url = URL(string: "\(Store.relayBase)/\(p.topic)/json?since=\(since)") else { return }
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
                        lastRelayId = id; save("lastRelayId", id)
                        guard let plain = Box.open(body, keyB64: p.key),
                              let s = try? JSONDecoder().decode(MacState.self, from: plain),
                              s.from == "mac", s.kind == "state" else { continue }
                        apply(small: SavedState(offsetMs: s.offsetMs, labels: s.labels, project: s.project, sequence: s.sequence, day: s.day, tzOffsetMin: s.tzOffsetMin))
                        if let a = s.addrs, !a.isEmpty, var pp = pairing {
                            let merged = a + pp.hosts.filter { !a.contains($0) }
                            pp.hosts = Array(merged.prefix(6))
                            if pp != pairing { pairing = pp; return }   // restart() picks up new addresses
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
        apply(small: SavedState(offsetMs: s.offsetMs, labels: s.labels, project: s.project, sequence: s.sequence, day: s.day, tzOffsetMin: s.tzOffsetMin))
        if let e = s.entries { let gone = Set(deleted); macEntries = e.filter { !gone.contains($0.uid) } }
    }
    private func apply(small s: SavedState) {
        if let v = s.offsetMs { offsetMs = v }
        if let v = s.labels { labels = v }
        if let v = s.project { project = v }
        if let v = s.sequence { sequence = v }
        if let v = s.day { day = v }
        if let v = s.tzOffsetMin { tzOffsetMin = v }
        save("macState", SavedState(offsetMs: offsetMs, labels: labels, project: project, sequence: sequence, day: day, tzOffsetMin: tzOffsetMin))
    }

    func appBecameActive() {
        UIApplication.shared.isIdleTimerDisabled = keepAwake
        if lanTask == nil || !lanOnline || !relayOnline { restart() }
        Task { await flush() }
    }
}
