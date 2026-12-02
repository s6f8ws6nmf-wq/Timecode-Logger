import SwiftUI
import UIKit

// MARK: - Updates of the iPhone app (sideloaded with SideStore)
// The iOS build publishes sidestore.json (a SideStore / AltStore source). The app reads it, and when there is a
// newer version it offers "Aktualizovať": SideStore downloads and installs the new .ipa. With the source added
// in SideStore, SideStore itself shows the update too.

struct AppUpdate: Equatable { var version: String; var url: String; var notes: String }

enum Updater {
    static let sourceURL = "https://raw.githubusercontent.com/s6f8ws6nmf-wq/Timecode-Logger/main/sidestore.json"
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
    var body: some View {
        if let u = store.appUpdate, store.hiddenUpdate != u.version {
            HStack(spacing: 10) {
                Image(systemName: "arrow.down.circle.fill").font(.title3).foregroundColor(.blue)
                VStack(alignment: .leading, spacing: 1) {
                    Text(L("Nová verzia") + " \(u.version)").font(.subheadline.bold())
                    Text(failed ? L("Otvorte SideStore a aktualizujte TC Logger tam.") : L("Nainštaluje sa cez SideStore.")).font(.caption2).foregroundColor(.secondary).lineLimit(2)
                }
                Spacer(minLength: 4)
                Button(LK("Aktualizovať")) { Updater.install(u) { ok in failed = !ok } }
                    .font(.subheadline.bold()).buttonStyle(.borderedProminent).tint(.blue)
                Button { store.hiddenUpdate = u.version } label: { Image(systemName: "xmark").font(.caption.bold()).foregroundColor(.secondary) }
                    .buttonStyle(.plain)
            }
            .padding(10)
            .background(Color.panel2)
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
    }
}

/// section for Nastavenia
struct UpdateSection: View {
    @EnvironmentObject var store: Store
    @State private var checking = false
    @State private var info = ""
    var body: some View {
        Section(header: Text(LK("Aktualizácie")),
                footer: Text(LK("Pridajte si zdroj do SideStore – nové verzie sa potom ukážu v SideStore v záložke Aktualizácie a nainštalujú sa jedným ťuknutím. Appka sama upozorní na novú verziu."))) {
            HStack { Text(LK("Verzia")); Spacer(); Text("\(Updater.current) (\(Updater.build))").foregroundColor(.secondary) }
            if let u = store.appUpdate {
                Button { Updater.install(u) { ok in if !ok { info = L("Otvorte SideStore a aktualizujte TC Logger tam.") } } } label: {
                    Label(L("Aktualizovať na") + " \(u.version)", systemImage: "arrow.down.circle.fill")
                }
            }
            Button {
                checking = true
                Task { await store.checkForUpdate(force: true); info = store.updateInfo; checking = false }
            } label: { HStack { Label(LK("Skontrolovať aktualizácie"), systemImage: "arrow.clockwise"); if checking { Spacer(); ProgressView() } } }
            Button { Updater.addSource { ok in if !ok { info = L("SideStore sa nepodarilo otvoriť. Zdroj pridajte ručne:") + " " + Updater.sourceURL } } } label: {
                Label(LK("Pridať zdroj do SideStore"), systemImage: "plus.app")
            }
            Button { UIPasteboard.general.string = Updater.sourceURL; info = L("Adresa zdroja je skopírovaná.") } label: {
                Label(LK("Kopírovať adresu zdroja"), systemImage: "doc.on.doc")
            }
            if !info.isEmpty { Text(info).font(.footnote).foregroundColor(.secondary) }
        }
    }
}
