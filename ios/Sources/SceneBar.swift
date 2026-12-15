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
    var crews: [String]?
    var crew: String?
    var removable: [String]?
    var error: String?
}

extension Store {
    func fetchScenes() async -> SceneList? {
        guard !isLocal, active != nil else { return nil }
        do { let r: SceneList = try await macAPI("GET", "/api/scenes"); return r } catch { return nil }
    }
    func chooseCrew(_ c: String) async -> Bool {
        do { let r: ActionResult = try await macAPI("POST", "/api/scene", body: ["crew": c, "by": myName]); return r.ok } catch { return false }
    }
    func addCrew() async -> Bool {
        do { let r: ActionResult = try await macAPI("POST", "/api/scene", body: ["crewOp": "add", "by": myName]); return r.ok } catch { return false }
    }
    func removeCrew(_ c: String) async -> Bool {
        do { let r: ActionResult = try await macAPI("POST", "/api/scene", body: ["crewOp": "remove", "crew": c, "by": myName]); return r.ok } catch { return false }
    }
    func chooseScene(_ id: String) async -> Bool {
        do { let r: ActionResult = try await macAPI("POST", "/api/scene", body: ["scene": id, "by": myName]); return r.ok } catch { return false }
    }
}

struct SceneBar: View {
    @EnvironmentObject var store: Store
    @State private var scenes: [SceneItem] = []
    @State private var current = ""
    @State private var crews: [String] = []
    @State private var crew = ""
    @State private var hasRd = false
    @State private var removable: [String] = []
    @State private var showPicker = false

    private var currentItem: SceneItem? { scenes.first { $0.id == current } }

    var body: some View {
        VStack(spacing: 6) {
            if !store.isLocal && hasRd {
                HStack(spacing: 6) {
                    Text(LK("ŠTÁB")).font(.caption2.weight(.bold)).foregroundColor(.secondary)
                    ForEach([""] + crews, id: \.self) { c in
                        Button { pickCrew(c) } label: {
                            Text(c.isEmpty ? L("Všetky") : c).font(.subheadline.weight(.bold)).frame(minWidth: 40).padding(.vertical, 6).padding(.horizontal, 10)
                                .background(crew == c ? (c.isEmpty ? Color.tclAccent : Color.crew(c)) : Color.panel2)
                                .foregroundColor(crew == c ? (c.isEmpty ? .white : .black) : .primary)
                                .clipShape(RoundedRectangle(cornerRadius: 9))
                        }
                    }
                    Button { Task { _ = await store.addCrew(); await reload() } } label: {
                        Image(systemName: "plus").font(.subheadline.weight(.bold)).frame(minWidth: 28).padding(.vertical, 6).padding(.horizontal, 8)
                            .background(Color.panel2).foregroundColor(.primary).clipShape(RoundedRectangle(cornerRadius: 9))
                    }
                    // a crew added with „+“ can be removed again while it is selected (crews of the scenario cannot)
                    if !crew.isEmpty && removable.contains(crew) {
                        Button { let c = crew; Task { _ = await store.removeCrew(c); await reload() } } label: {
                            Image(systemName: "minus").font(.subheadline.weight(.bold)).frame(minWidth: 28).padding(.vertical, 6).padding(.horizontal, 8)
                                .background(Color.panel2).foregroundColor(.primary).clipShape(RoundedRectangle(cornerRadius: 9))
                        }
                    }
                    Spacer()
                }
            }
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
        crews = r.has == true ? (r.crews ?? []) : []
        crew = r.crew ?? ""
        hasRd = r.has == true
        removable = r.has == true ? (r.removable ?? []) : []
    }

    private func pickCrew(_ c: String) {
        crew = c
        Task { _ = await store.chooseCrew(c); await reload() }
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
            if on { Image(systemName: "checkmark").foregroundColor(Color.tclAccent) }
        }
    }

    private func pick(_ id: String) {
        showPicker = false
        current = id
        Task { _ = await store.chooseScene(id); await reload() }
    }
}
