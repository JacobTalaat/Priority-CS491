import UIKit
import SwiftUI
import XCTest
@testable import Priority

// Theme tokens resolve to exact values in light and dark traits, and every
// pairing the UI relies on clears WCAG AA (4.5:1) in both modes.
final class ThemeTests: XCTestCase {
    private func resolve(_ color: Color, _ style: UIUserInterfaceStyle) -> (CGFloat, CGFloat, CGFloat, CGFloat) {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        let resolved = UIColor(color).resolvedColor(with: UITraitCollection(userInterfaceStyle: style))
        XCTAssertTrue(resolved.getRed(&r, green: &g, blue: &b, alpha: &a))
        return (r, g, b, a)
    }

    private func assertToken(
        _ color: Color, light: (CGFloat, CGFloat, CGFloat, CGFloat), dark: (CGFloat, CGFloat, CGFloat, CGFloat),
        file: StaticString = #filePath, line: UInt = #line
    ) {
        for (style, expected) in [(UIUserInterfaceStyle.light, light), (.dark, dark)] {
            let (r, g, b, a) = resolve(color, style)
            XCTAssertEqual(r, expected.0, accuracy: 0.002, "red in \(style)", file: file, line: line)
            XCTAssertEqual(g, expected.1, accuracy: 0.002, "green in \(style)", file: file, line: line)
            XCTAssertEqual(b, expected.2, accuracy: 0.002, "blue in \(style)", file: file, line: line)
            XCTAssertEqual(a, expected.3, accuracy: 0.002, "alpha in \(style)", file: file, line: line)
        }
    }

    private func rgb(_ hex: UInt32, _ alpha: CGFloat = 1) -> (CGFloat, CGFloat, CGFloat, CGFloat) {
        (CGFloat((hex >> 16) & 0xff) / 255, CGFloat((hex >> 8) & 0xff) / 255, CGFloat(hex & 0xff) / 255, alpha)
    }

    // Color.accentColor falls back to a system color inside the test host, so
    // contrast checks read the app's AccentColor asset directly.
    private var accent: Color {
        Color(uiColor: UIColor(named: "AccentColor")!)
    }

    func testTokenValuesMatchTheWebsiteAndTheOriginalDarkPalette() {
        assertToken(Theme.background, light: rgb(0xfaf9f6), dark: rgb(0x08090a))
        assertToken(Theme.surface, light: rgb(0xf0eee9), dark: rgb(0x16181b))
        assertToken(Theme.foreground, light: rgb(0x16181a), dark: rgb(0xffffff))
        assertToken(Theme.secondary, light: rgb(0x565b5d), dark: rgb(0x9ba1a3))
        assertToken(Theme.danger, light: rgb(0xa8382b), dark: rgb(0xf27066))
        assertToken(Theme.warning, light: rgb(0x8a5a00), dark: rgb(0xe8b25c))
        assertToken(Theme.separator, light: rgb(0x141618, 0.1), dark: rgb(0x16181b))
        assertToken(Theme.onAccent, light: rgb(0xffffff), dark: rgb(0x000000))
    }

    func testAccentColorAssetIsLightDefaultWithDarkAppearance() {
        let accent = UIColor(named: "AccentColor")!
        for (style, expected) in [(UIUserInterfaceStyle.light, rgb(0x2f6f60)), (.dark, rgb(0x7fb2a4))] {
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            XCTAssertTrue(accent.resolvedColor(with: UITraitCollection(userInterfaceStyle: style)).getRed(&r, green: &g, blue: &b, alpha: &a))
            XCTAssertEqual(r, expected.0, accuracy: 0.002)
            XCTAssertEqual(g, expected.1, accuracy: 0.002)
            XCTAssertEqual(b, expected.2, accuracy: 0.002)
            XCTAssertEqual(a, expected.3, accuracy: 0.002)
        }
    }

    func testLaunchBackgroundAssetIsLightDefaultWithDarkAppearance() {
        let background = UIColor(named: "LaunchBackground")!
        for (style, expected) in [(UIUserInterfaceStyle.light, rgb(0xfaf9f6)), (.dark, rgb(0x08090a))] {
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            XCTAssertTrue(background.resolvedColor(with: UITraitCollection(userInterfaceStyle: style)).getRed(&r, green: &g, blue: &b, alpha: &a))
            XCTAssertEqual(r, expected.0, accuracy: 0.002)
            XCTAssertEqual(g, expected.1, accuracy: 0.002)
            XCTAssertEqual(b, expected.2, accuracy: 0.002)
            XCTAssertEqual(a, expected.3, accuracy: 0.002)
        }
    }

    private func luminance(_ color: Color, _ style: UIUserInterfaceStyle) -> CGFloat {
        let (r, g, b, _) = resolve(color, style)
        func linear(_ c: CGFloat) -> CGFloat {
            c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
    }

    private func contrast(_ first: Color, _ second: Color, _ style: UIUserInterfaceStyle) -> CGFloat {
        let a = luminance(first, style), b = luminance(second, style)
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }

    private func assertReadable(
        _ ink: Color, on papers: [Color], file: StaticString = #filePath, line: UInt = #line
    ) {
        for style in [UIUserInterfaceStyle.light, .dark] {
            for paper in papers {
                let ratio = contrast(ink, paper, style)
                XCTAssertGreaterThanOrEqual(ratio, 4.5, "\(ink) on \(paper) in \(style) is \(ratio)", file: file, line: line)
            }
        }
    }

    func testInksMeetWCAGAAOnBackgroundAndSurfaceInBothModes() {
        for ink in [Theme.foreground, Theme.secondary, Theme.danger, Theme.warning, accent] {
            assertReadable(ink, on: [Theme.background, Theme.surface])
        }
        for style in [UIUserInterfaceStyle.light, .dark] {
            let ratio = contrast(Theme.onAccent, accent, style)
            XCTAssertGreaterThanOrEqual(ratio, 4.5, "onAccent on accent in \(style) is \(ratio)")
        }
    }

    func testAppearanceMapping() {
        XCTAssertEqual(Appearance.system.label, "System")
        XCTAssertEqual(Appearance.light.label, "Light")
        XCTAssertEqual(Appearance.dark.label, "Dark")
        XCTAssertNil(Appearance.system.colorScheme)
        XCTAssertEqual(Appearance.light.colorScheme, .light)
        XCTAssertEqual(Appearance.dark.colorScheme, .dark)
        XCTAssertEqual(Appearance.allCases, [.system, .light, .dark])
        XCTAssertEqual(Appearance.storageKey, "appearance")
    }

    func testUnknownRawValueIsNotAnAppearance() {
        XCTAssertNil(Appearance(rawValue: "bogus"))
    }

    func testAppStorageFallsBackToSystemForUnknownStoredValue() {
        let suite = UserDefaults(suiteName: "PriorityThemeTests")!
        defer { suite.removePersistentDomain(forName: "PriorityThemeTests") }
        suite.set("bogus", forKey: Appearance.storageKey)
        XCTAssertEqual(
            AppStorage(wrappedValue: Appearance.system, Appearance.storageKey, store: suite).wrappedValue,
            .system
        )
        suite.set("light", forKey: Appearance.storageKey)
        XCTAssertEqual(
            AppStorage(wrappedValue: Appearance.system, Appearance.storageKey, store: suite).wrappedValue,
            .light
        )
    }

    func testInfoPlistHasNoInterfaceStyleLock() {
        XCTAssertNil(Bundle.main.infoDictionary?["UIUserInterfaceStyle"])
    }
}
