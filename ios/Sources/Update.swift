import SwiftUI
import UIKit

// MARK: - Updates of the iPhone app (sideloaded with SideStore)
// The iOS build publishes sidestore.json (a SideStore / AltStore source). The app reads it, and when there is a
// newer version it offers "Aktualizovať": SideStore downloads and installs the new .ipa. With the source added
// in SideStore, SideStore itself shows the update too.

struct AppUpdate: Equatable { var version: String; var url: String; var notes: String }

enum Updater {
    static let sourceURL = "https://github.com/s6f8ws6nmf-wq/Timecode-Logger/releases/download/ios/sidestore.json"
    static var current: String { (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0" }
    static var build: String { (Bundle.main.infoDictionary?["CFBundleVersion"] as? String) ?? "0" }

    /// is version a newer than b ("1.31" > "1.30")
    static func newer(_ a: String, _ b: String) -> Bool {
        let pa = a.split(separator: ".").map { Int($0) ?? 0 }, pb = b.split(separator: ".").map { Int($0) ?? 0 }
        for i in 0..<max(pa.count, pb.count) {
            let x = i < pa.count ? pa[i] : 0, y = i < pb.count ? pb[i] : 0
            if x != y { return x > y }
        }
        return false
    }

    struct Source: Decodable {
        struct Ver: Decodable { var version: String; var downloadURL: String; var localizedDescription: String? }
        struct App: Decodable { var bundleIdentifier: String?; var version: String?; var downloadURL: String?; var versionDescription: String?; var versions: [Ver]? }
        var apps: [App]
    }

    static func fetch() async -> AppUpdate? {
        guard let url = URL(string: sourceURL + "?t=\(Int(Date().timeIntervalSince1970))") else { return nil }
        var r = URLRequest(url: url); r.cachePolicy = .reloadIgnoringLocalCacheData; r.timeoutInterval = 10
        guard let res = try? await URLSession.shared.data(for: r), (res.1 as? HTTPURLResponse)?.statusCode == 200,
              let s = try? JSONDecoder().decode(Source.self, from: res.0), let app = s.apps.first else { return nil }
        let v = app.versions?.first
        guard let version = v?.version ?? app.version, let dl = v?.downloadURL ?? app.downloadURL else { return nil }
        return AppUpdate(version: version, url: dl, notes: v?.localizedDescription ?? app.versionDescription ?? "")
    }

    /// SideStore / AltStore on this iPhone? (otherwise the app came with Sideloadly from the Mac)
    static var hasSideStore: Bool {
        ["sidestore://", "altstore://"].contains { URL(string: $0).map { UIApplication.shared.canOpenURL($0) } ?? false }
    }

    /// the new .ipa downloaded into the iPhone – to open it in an installer app on the phone (share sheet)
    static func download(_ u: AppUpdate) async -> URL? {
        guard let url = URL(string: u.url) else { return nil }
        guard let res = try? await URLSession.shared.download(from: url), (res.1 as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        let dest = FileManager.default.temporaryDirectory.appendingPathComponent("TCLogger-\(u.version).ipa")
        try? FileManager.default.removeItem(at: dest)
        do { try FileManager.default.moveItem(at: res.0, to: dest); return dest } catch { return nil }
    }

    /// SideStore installs the .ipa from the link (AltStore as a fallback)
    static func install(_ u: AppUpdate, done: @escaping (Bool) -> Void) {
        let enc = u.url.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? u.url
        guard let side = URL(string: "sidestore://install?url=\(enc)"), let alt = URL(string: "altstore://install?url=\(enc)") else { done(false); return }
        UIApplication.shared.open(side, options: [:]) { ok in
            if ok { done(true); return }
            UIApplication.shared.open(alt, options: [:]) { ok2 in done(ok2) }
        }
    }
    /// add the source to SideStore once – SideStore then shows every new version itself
    static func addSource(done: @escaping (Bool) -> Void) {
        let enc = sourceURL.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? sourceURL
        guard let side = URL(string: "sidestore://source?url=\(enc)"), let alt = URL(string: "altstore://source?url=\(enc)") else { done(false); return }
        UIApplication.shared.open(side, options: [:]) { ok in
            if ok { done(true); return }
            UIApplication.shared.open(alt, options: [:]) { ok2 in done(ok2) }
        }
    }
}

extension Store {
    /// Sideloadly: the Mac downloads the new .ipa and opens it in Sideloadly – then just connect and click Start
    func prepareUpdateOnMac() async -> String {
        struct R: Decodable { var ok: Bool; var error: String?; var version: String?; var sideloadly: Bool? }
        guard active != nil else { return L("Najprv spárujte Mac (… › Pripojenia).") }
        do {
            let r: R = try await macAPI("POST", "/api/iosupdate", body: ["by": myName])
            if !r.ok { return r.error ?? L("Na Macu sa to nepodarilo.") }
            return (r.sideloadly ?? false)
                ? L("Na Macu sa otvoril Sideloadly s novou verziou. Pripojte iPhone, vyberte ho a kliknite Start.")
                : L("Nová verzia je na Macu v priečinku Stiahnuté. Otvorte ju v Sideloadly a kliknite Start.")
        } catch {
            return L("Mac je nedostupný. Na Macu: Pomoc › Aktualizovať iPhone appku (Sideloadly).")
        }
    }

    /// at start and when the app comes to the front (at most once an hour unless asked)
    func checkForUpdate(force: Bool = false) async {
        if !force, let last = lastUpdateCheck, Date().timeIntervalSince(last) < 3600 { return }
        lastUpdateCheck = Date()
        guard let u = await Updater.fetch() else { if force { updateInfo = L("Aktualizácie sa nepodarilo skontrolovať.") }; return }
        if Updater.newer(u.version, Updater.current) {
            appUpdate = u
            updateInfo = L("Je dostupná nová verzia") + " \(u.version)"
        } else {
            appUpdate = nil
            updateInfo = L("Máte najnovšiu verziu.") + " (\(Updater.current))"
        }
    }
}

/// banner on the main screen when a newer version exists
struct UpdateBanner: View {
    @EnvironmentObject var store: Store
    @State private var failed = false
    @State private var info = ""
    @State private var busy = false
    @State private var ipa: ShareItem?
    var body: some View {
        if let u = store.appUpdate, store.hiddenUpdate != u.version {
            HStack(spacing: 10) {
                Image(systemName: "arrow.down.circle.fill").font(.title3).foregroundColor(Color.tclAccent)
                VStack(alignment: .leading, spacing: 1) {
                    Text(L("Nová verzia") + " \(u.version)").font(.subheadline.bold())
                    Text(!info.isEmpty ? info : Updater.hasSideStore ? (failed ? L("Otvorte SideStore a aktualizujte TC Logger tam.") : L("Nainštaluje sa cez SideStore."))
                         : L("Mac ju pripraví v Sideloadly."))
                        .font(.caption2).foregroundColor(.secondary).lineLimit(3)
                }
                Spacer(minLength: 4)
                if busy { ProgressView() }
                if Updater.hasSideStore {
                    Button(LK("Aktualizovať")) { Updater.install(u) { ok in failed = !ok } }
                        .font(.subheadline.bold()).buttonStyle(.borderedProminent).tint(Color.tclAccent)
                } else {
                    Menu {
                        Button { busy = true; Task { if let f = await Updater.download(u) { ipa = ShareItem(url: f) } else { info = L("Stiahnutie sa nepodarilo.") }; busy = false } } label: {
                            Label(LK("V telefóne – otvoriť v inštalátore"), systemImage: "iphone")
                        }
                        Button { busy = true; Task { info = await store.prepareUpdateOnMac(); busy = false } } label: {
                            Label(LK("Cez Mac – Sideloadly"), systemImage: "laptopcomputer")
                        }
                    } label: {
                        Text(LK("Aktualizovať")).font(.subheadline.bold()).padding(.horizontal, 12).padding(.vertical, 7)
                            .background(Color.tclAccent).foregroundColor(Color.onAccent).clipShape(Capsule())
                    }
                    .disabled(busy)
                }
                Button { store.hiddenUpdate = u.version } label: { Image(systemName: "xmark").font(.caption.bold()).foregroundColor(.secondary) }
                    .buttonStyle(.plain)
            }
            .padding(10)
            .background(Color.panel2)
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .sheet(item: $ipa) { item in ShareSheet(items: [item.url]) }
        }
    }
}

/// section for Nastavenia
struct UpdateSection: View {
    @EnvironmentObject var store: Store
    @State private var checking = false
    @State private var info = ""
    @State private var ipa: ShareItem?
    var body: some View {
        Section(header: Text(LK("Aktualizácie")),
                footer: Text(LK(Updater.hasSideStore
                    ? "Pridajte si zdroj do SideStore – nové verzie sa potom ukážu v SideStore v záložke Aktualizácie a nainštalujú sa jedným ťuknutím. Appka sama upozorní na novú verziu."
                    : "Appka sama upozorní na novú verziu. Aktualizovať sa dá priamo v telefóne (súbor .ipa otvoríte v inštalátore, napr. Sideinstaller) alebo cez Mac v Sideloadly. Zápisy v iPhone ostanú."))) {
            HStack { Text(LK("Verzia")); Spacer(); Text("\(Updater.current) (\(Updater.build))").foregroundColor(.secondary) }
            if let u = store.appUpdate, !Updater.hasSideStore {
                Button {
                    checking = true
                    Task { if let f = await Updater.download(u) { ipa = ShareItem(url: f) } else { info = L("Stiahnutie sa nepodarilo.") }; checking = false }
                } label: { Label(L("Stiahnuť") + " \(u.version) " + L("a otvoriť v inštalátore v telefóne"), systemImage: "iphone") }
            }
            if let u = store.appUpdate {
                Button {
                    if Updater.hasSideStore { Updater.install(u) { ok in if !ok { info = L("Otvorte SideStore a aktualizujte TC Logger tam.") } } }
                    else { checking = true; Task { info = await store.prepareUpdateOnMac(); checking = false } }
                } label: {
                    Label(Updater.hasSideStore ? L("Aktualizovať na") + " \(u.version)" : L("Pripraviť") + " \(u.version) " + L("na Macu v Sideloadly"), systemImage: Updater.hasSideStore ? "arrow.down.circle.fill" : "laptopcomputer")
                }
            }
            Button {
                checking = true
                Task { await store.checkForUpdate(force: true); info = store.updateInfo; checking = false }
            } label: { HStack { Label(LK("Skontrolovať aktualizácie"), systemImage: "arrow.clockwise"); if checking { Spacer(); ProgressView() } } }
            if Updater.hasSideStore {
                Button { Updater.addSource { ok in if !ok { info = L("SideStore sa nepodarilo otvoriť. Zdroj pridajte ručne:") + " " + Updater.sourceURL } } } label: {
                    Label(LK("Pridať zdroj do SideStore"), systemImage: "plus.app")
                }
                Button { UIPasteboard.general.string = Updater.sourceURL; info = L("Adresa zdroja je skopírovaná.") } label: {
                    Label(LK("Kopírovať adresu zdroja"), systemImage: "doc.on.doc")
                }
            }
            if !info.isEmpty { Text(info).font(.footnote).foregroundColor(.secondary) }
        }
        .sheet(item: $ipa) { item in ShareSheet(items: [item.url]) }
    }
}
