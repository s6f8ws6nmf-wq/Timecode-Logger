import SwiftUI

// Scenario from Rundown Companion open on the Mac: the current scene above the log, switchable from the iPhone.
// New entries (also from the iPhone) get the scene the Mac has selected.
struct SceneItem: Decodable, Identifiable, Equatable {
    var id: String
    var time: String?
    var title: String
    var cut: Bool?
}
struct SceneList: Decodable {
    var ok: Bool
    var has: Bool?
    var scene: String?
    var scenes: [SceneItem]?
    var error: String?
}

extension Store {
    func fetchScenes() async -> SceneList? {
        guard !isLocal, active != nil else { return nil }
        do { let r: SceneList = try await macAPI("GET", "/api/scenes"); return r } catch { return nil }
    }
    func chooseScene(_ id: String) async -> Bool {
        do { let r: ActionResult = try await macAPI("POST", "/api/scene", body: ["scene": id, "by": myName]); return r.ok } catch { return false }
    }
}

struct SceneBar: View {
    @EnvironmentObject var store: Store
    @State private var scenes: [SceneItem] = []
    @State private var current = ""
    @State private var showPicker = false

    private var currentItem: SceneItem? { scenes.first { $0.id == current } }

    var body: some View {
        Group {
            if !store.isLocal && !scenes.isEmpty {
                Button { showPicker = true } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "film").font(.subheadline)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(LK("SCÉNA")).font(.caption2.weight(.bold)).foregroundColor(.secondary)
                            Text(label).font(.subheadline.weight(.semibold)).lineLimit(1)
                        }
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.up.chevron.down").font(.caption.bold()).foregroundColor(.secondary)
                    }
                    .foregroundColor(.primary)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(Color.panel2).clipShape(RoundedRectangle(cornerRadius: 12))
                }
                .sheet(isPresented: $showPicker) { picker }
            }
        }
        .task(id: store.macProjectId + "|" + store.macScene) { await reload() }
    }

    private var label: String {
        guard let s = currentItem else { return L("Zápisy bez scény") }
        return [s.time ?? "", s.title].filter { !$0.isEmpty }.joined(separator: "  ")
    }

    private func reload() async {
        guard let r = await store.fetchScenes(), r.ok else { return }
        scenes = r.has == true ? (r.scenes ?? []) : []
        current = r.scene ?? ""
    }

    private var picker: some View {
        NavigationView {
            List {
                Button { pick("") } label: { row(title: L("Zápisy bez scény"), time: "", on: current.isEmpty, cut: false) }
                ForEach(scenes) { s in
                    Button { pick(s.id) } label: { row(title: s.title, time: s.time ?? "", on: s.id == current, cut: s.cut == true) }
                }
            }
            .navigationTitle(LK("Scéna"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(LK("Hotovo")) { showPicker = false } } }
        }
    }

    private func row(title: String, time: String, on: Bool, cut: Bool) -> some View {
        HStack {
            if !time.isEmpty { Text(time).font(.caption.monospacedDigit()).foregroundColor(.secondary).frame(width: 46, alignment: .leading) }
            Text(title).strikethrough(cut).foregroundColor(cut ? .secondary : .primary)
            Spacer()
            if on { Image(systemName: "checkmark").foregroundColor(.blue) }
        }
    }

    private func pick(_ id: String) {
        showPicker = false
        current = id
        Task { _ = await store.chooseScene(id); await reload() }
    }
}
