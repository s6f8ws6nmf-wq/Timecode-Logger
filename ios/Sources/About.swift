import SwiftUI
import UIKit

// MARK: - About: build and developer

struct AboutView: View {
    @Environment(\.dismiss) private var dismiss

    private var buildDate: String {
        guard !BuildInfo.date.isEmpty, let d = ISO8601DateFormatter().date(from: BuildInfo.date) else { return "" }
        let f = DateFormatter(); f.dateFormat = "d.M.yyyy HH:mm"
        return f.string(from: d)
    }

    var body: some View {
        NavigationView {
            List {
                Section {
                    VStack(spacing: 10) {
                        Image("AboutIcon").resizable().frame(width: 96, height: 96)
                            .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
                        Text("TC Logger").font(.title2.bold())
                        Text(LK("Spoločník k aplikácii Timecode Logger pre Mac – timecode, poznámky, klapka a exporty pre strih."))
                            .font(.footnote).foregroundColor(.secondary).multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity).padding(.vertical, 8)
                    .listRowBackground(Color.clear)
                }
                Section(header: Text(LK("Build"))) {
                    row(L("Verzia"), Updater.current)
                    row(L("Build"), Updater.build)
                    if !buildDate.isEmpty { row(L("Zostavené"), buildDate) }
                    row(L("Zdrojový kód"), BuildInfo.commit)
                    row("iOS", UIDevice.current.systemVersion + " · " + L("minimum") + " 16.0")
                    row(L("Inštalácia"), Updater.hasSideStore ? "SideStore" : "Sideloadly")
                }
                Section(header: Text(LK("Vývojár"))) {
                    row(L("Firma"), "CREATIVISION s. r. o.")
                    Button {
                        let subject = "TC Logger \(Updater.current) (\(Updater.build))".addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
                        if let u = URL(string: "mailto:info@creativision.sk?subject=\(subject)") { UIApplication.shared.open(u) }
                    } label: { HStack { Text("info@creativision.sk"); Spacer(); Image(systemName: "envelope") } }
                    Button {
                        if let u = URL(string: "https://github.com/s6f8ws6nmf-wq/Timecode-Logger") { UIApplication.shared.open(u) }
                    } label: { HStack { Text(LK("Stránka projektu")); Spacer(); Image(systemName: "safari") } }
                }
                Section(footer: Text("© 2026 CREATIVISION s. r. o.").frame(maxWidth: .infinity, alignment: .center)) { EmptyView() }
            }
            .navigationTitle(LK("O aplikácii"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(LK("Hotovo")) { dismiss() } } }
        }
        .preferredColorScheme(.dark)
    }

    private func row(_ k: String, _ v: String) -> some View {
        HStack { Text(k); Spacer(); Text(v).foregroundColor(.secondary).textSelection(.enabled) }
    }
}
