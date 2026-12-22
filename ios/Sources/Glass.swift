import SwiftUI
import UIKit

// Matné sklo: jemný farebný podklad a na ňom rozostrené (nie lesklé) plochy so svetlou hranou.
// Pri zapnutom „Znížiť priehľadnosť“ v iPhone systém plochy sám zmení na nepriehľadné.

private func dynColor(_ light: UIColor, _ dark: UIColor) -> Color { Color(UIColor { $0.userInterfaceStyle == .dark ? dark : light }) }

enum GlassLook {
    static let base = dynColor(UIColor(red: 0.925, green: 0.935, blue: 0.957, alpha: 1), UIColor(red: 0.045, green: 0.052, blue: 0.075, alpha: 1))
    /// svetlá hrana skla: hore jasná, dole sa stráca
    static let edgeTop = dynColor(UIColor(white: 1, alpha: 0.95), UIColor(white: 1, alpha: 0.24))
    static let edgeLow = dynColor(UIColor(white: 0, alpha: 0.10), UIColor(white: 1, alpha: 0.07))
    /// plocha bez rozostrenia – pre veľa malých políčok (kalendár, tlačidlá v karte)
    static let pane = dynColor(UIColor(white: 1, alpha: 0.55), UIColor(white: 1, alpha: 0.075))
    static let paneLow = dynColor(UIColor(white: 1, alpha: 0.25), UIColor(white: 1, alpha: 0.03))
    static var edge: LinearGradient { LinearGradient(colors: [edgeTop, edgeLow], startPoint: .top, endPoint: .bottom) }

    /// Horná a dolná lišta zo skla (obsah pod nimi jemne presvitá). Na iOS 26 ostáva systémové sklo.
    static func bars() {
        if #available(iOS 26.0, *) { return }
        let blur = UIBlurEffect(style: .systemThinMaterial)
        let nav = UINavigationBarAppearance(); nav.configureWithTransparentBackground(); nav.backgroundEffect = blur
        let clear = UINavigationBarAppearance(); clear.configureWithTransparentBackground()
        UINavigationBar.appearance().standardAppearance = nav
        UINavigationBar.appearance().compactAppearance = nav
        UINavigationBar.appearance().scrollEdgeAppearance = clear
        let tab = UITabBarAppearance(); tab.configureWithTransparentBackground(); tab.backgroundEffect = blur
        UITabBar.appearance().standardAppearance = tab
        UITabBar.appearance().scrollEdgeAppearance = tab
    }
}

/// Podklad pod sklom – dve jemné farebné svetlá podľa farieb appky.
struct GlassBackdrop: View {
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let k = scheme == .dark ? 1.0 : 0.8
        GeometryReader { g in
            let r = max(g.size.width, g.size.height)
            ZStack {
                GlassLook.base
                RadialGradient(colors: [GlassTint.a.opacity(0.34 * k), .clear], center: .topLeading, startRadius: 0, endRadius: r * 0.72)
                RadialGradient(colors: [GlassTint.b.opacity(0.28 * k), .clear], center: .bottomTrailing, startRadius: 0, endRadius: r * 0.78)
                RadialGradient(colors: [GlassTint.c.opacity(0.16 * k), .clear], center: UnitPoint(x: 1, y: 0.28), startRadius: 0, endRadius: r * 0.5)
            }
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }
}

extension View {
    /// Matná sklenená plocha v danom tvare; `tint` ju jemne zafarbí, `line` nahradí hranu farbou.
    func glass<S: Shape>(_ s: S, tint: Color = .clear, line: Color? = nil) -> some View {
        background(ZStack { s.fill(.regularMaterial); s.fill(tint) })
            .overlay(s.stroke(line.map { LinearGradient(colors: [$0, $0], startPoint: .top, endPoint: .bottom) } ?? GlassLook.edge, lineWidth: 1).allowsHitTesting(false))
    }
    func glass(_ radius: CGFloat, tint: Color = .clear, line: Color? = nil) -> some View {
        glass(RoundedRectangle(cornerRadius: radius, style: .continuous), tint: tint, line: line)
    }
    /// Obrazovka so skleneným podkladom.
    func glassScreen() -> some View { frame(maxWidth: .infinity, maxHeight: .infinity).background(GlassBackdrop()) }
}

private struct GlassRows: ViewModifier {
    func body(content: Content) -> some View { content.listRowBackground(Rectangle().fill(.regularMaterial)) }
}

/// Zoznam a formulár s riadkami zo skla.
struct GlassList<Content: View>: View {
    @ViewBuilder let content: () -> Content
    var body: some View {
        List { Group { content() }.modifier(GlassRows()) }.scrollContentBackground(.hidden).background(GlassBackdrop())
    }
}
struct GlassForm<Content: View>: View {
    @ViewBuilder let content: () -> Content
    var body: some View {
        Form { Group { content() }.modifier(GlassRows()) }.scrollContentBackground(.hidden).background(GlassBackdrop())
    }
}

/// Farby podkladu (tyrkysová appky).
enum GlassTint {
    static let a = Color(red: 0.17, green: 0.77, blue: 0.73)
    static let b = Color(red: 0.16, green: 0.42, blue: 0.86)
    static let c = Color(red: 0.45, green: 0.36, blue: 0.86)
}
