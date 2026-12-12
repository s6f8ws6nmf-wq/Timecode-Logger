import SwiftUI
import UIKit

// Vzhľad zjednotený s Rundown Companion (web/style.css, tmavý režim): indigo akcent, tmavé povrchy,
// jemné linky, zaoblenie 14, malé písmená s rozstrekom nad titulkami.
extension Color {
    static let rdBg = Color(red: 0.043, green: 0.051, blue: 0.071)        // #0b0d12
    static let rdSurface = Color(red: 0.082, green: 0.094, blue: 0.129)   // #151821
    static let rdSoft = Color(red: 0.102, green: 0.118, blue: 0.157)      // #1a1e28
    static let rdLine = Color(red: 0.149, green: 0.169, blue: 0.212)      // #262b36
    static let rdLine3 = Color(red: 0.208, green: 0.231, blue: 0.282)     // #353b48
    static let rdInk = Color(red: 0.945, green: 0.961, blue: 0.976)       // #f1f5f9
    static let rdMut = Color(red: 0.580, green: 0.639, blue: 0.722)       // #94a3b8
    static let rdAcc = Color(red: 0.545, green: 0.549, blue: 0.973)       // #8b8cf8
    static let rdAccS = Color(red: 0.545, green: 0.549, blue: 0.973).opacity(0.14)
}

enum RDTheme {
    /// navigation bar like the RC top bar: blurred dark bar with a hairline
    static func apply() {
        let ap = UINavigationBarAppearance()
        ap.configureWithDefaultBackground()
        ap.backgroundColor = UIColor(red: 0.082, green: 0.094, blue: 0.129, alpha: 0.82)
        ap.backgroundEffect = UIBlurEffect(style: .systemChromeMaterialDark)
        ap.shadowColor = UIColor(red: 0.149, green: 0.169, blue: 0.212, alpha: 1)
        ap.titleTextAttributes = [.foregroundColor: UIColor(red: 0.945, green: 0.961, blue: 0.976, alpha: 1), .font: UIFont.systemFont(ofSize: 16, weight: .semibold)]
        ap.largeTitleTextAttributes = [.foregroundColor: UIColor(red: 0.945, green: 0.961, blue: 0.976, alpha: 1)]
        UINavigationBar.appearance().standardAppearance = ap
        UINavigationBar.appearance().scrollEdgeAppearance = ap
        UINavigationBar.appearance().compactAppearance = ap
    }
}

extension View {
    /// common look of sheets and forms (dark surface, indigo accent)
    func rdSheet() -> some View {
        self.preferredColorScheme(.dark)
            .tint(.rdAcc)
            .scrollContentBackground(.hidden)
            .background(Color.rdBg.ignoresSafeArea())
    }
    /// RC "card": surface, 1 px line, radius 14
    func rdCard(radius: CGFloat = 14, fill: Color = .rdSurface) -> some View {
        self.background(fill)
            .clipShape(RoundedRectangle(cornerRadius: radius))
            .overlay(RoundedRectangle(cornerRadius: radius).stroke(Color.rdLine, lineWidth: 1))
    }
}

/// small uppercase section label with letter spacing (RC "docShow" / section headers)
struct RDKicker: View {
    let text: String
    var color: Color = .rdAcc
    var body: some View { Text(text).font(.system(size: 10.5, weight: .bold)).tracking(0.8).textCase(.uppercase).foregroundColor(color) }
}
