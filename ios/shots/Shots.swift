import XCTest

/// Prejde appku v simulátore a uloží snímky do /tmp/shots (iba kontrola v Actions, v appke sa nenachádza).
final class Shots: XCTestCase {
    let app = XCUIApplication()
    func shot(_ n: String) {
        sleep(1)
        try? FileManager.default.createDirectory(atPath: "/tmp/shots", withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "/tmp/shots/\(n).png"))
    }
    @discardableResult func tap(_ e: XCUIElement, _ t: TimeInterval = 8) -> Bool {
        guard e.waitForExistence(timeout: t) else { print("SHOTS chýba: \(e)"); return false }
        e.tap(); return true
    }
    func type(_ e: XCUIElement, _ s: String) { if tap(e) { e.typeText(s) } }

    func testShots() {
        XCUIDevice.shared.appearance = .dark
        app.launchArguments = ["-AppleLanguages", "(sk)"]
        app.launch(); sleep(4)
        shot("1-start-tmavy")
        print("SHOTS tlačidlá: \(app.buttons.allElementsBoundByIndex.prefix(40).map { $0.label })")
        for i in 0..<3 {
            if !tap(app.buttons["ZAPÍSAŤ TC"].firstMatch, 5) { break }
            sleep(1); if i == 0 { shot("2-zapis") }
            let f = app.textFields.firstMatch; if f.exists { f.typeText("Skúšobná poznámka") }
            for n in ["Hotovo", "Uložiť"] where app.buttons[n].exists { app.buttons[n].firstMatch.tap(); break }
            sleep(1)
        }
        shot("3-hlavna-tmava")
        XCUIDevice.shared.appearance = .light
        shot("4-hlavna-svetla")
        if tap(app.buttons["Knižnica (sekvencie a dni)…"].firstMatch, 5) { sleep(2); shot("5-kniznica"); app.swipeDown(velocity: .fast); sleep(1) }
        app.terminate(); app.launch(); sleep(3)
        if tap(app.buttons["Nastavenia (meno, jazyk)…"].firstMatch, 5) { sleep(2); shot("6-nastavenia") }
        XCUIDevice.shared.appearance = .dark
        shot("7-nastavenia-tmave")
    }
}
