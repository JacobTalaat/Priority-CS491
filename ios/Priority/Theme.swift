import SwiftUI
import UIKit

// App color tokens in light and dark. Dark is the palette the app has always
// had; light matches the website's html[data-theme="light"] tokens in
// src/app/globals.css. Each color is a dynamic UIColor that picks its value
// from the trait environment.
enum Theme {
    private static func dynamic(_ light: UIColor, _ dark: UIColor) -> Color {
        Color(uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark ? dark : light
        })
    }

    static let background = dynamic(
        UIColor(red: 250 / 255, green: 249 / 255, blue: 246 / 255, alpha: 1),
        UIColor(red: 8 / 255, green: 9 / 255, blue: 10 / 255, alpha: 1)
    )
    static let surface = dynamic(
        UIColor(red: 240 / 255, green: 238 / 255, blue: 233 / 255, alpha: 1),
        UIColor(red: 22 / 255, green: 24 / 255, blue: 27 / 255, alpha: 1)
    )
    static let foreground = dynamic(
        UIColor(red: 22 / 255, green: 24 / 255, blue: 26 / 255, alpha: 1),
        .white
    )
    static let secondary = dynamic(
        UIColor(red: 86 / 255, green: 91 / 255, blue: 93 / 255, alpha: 1),
        UIColor(red: 155 / 255, green: 161 / 255, blue: 163 / 255, alpha: 1)
    )
    static let danger = dynamic(
        UIColor(red: 168 / 255, green: 56 / 255, blue: 43 / 255, alpha: 1),
        UIColor(red: 242 / 255, green: 112 / 255, blue: 102 / 255, alpha: 1)
    )
    static let success = dynamic(
        UIColor(red: 61 / 255, green: 122 / 255, blue: 31 / 255, alpha: 1),
        UIColor(red: 159 / 255, green: 211 / 255, blue: 138 / 255, alpha: 1)
    )
    static let warning = dynamic(
        UIColor(red: 138 / 255, green: 90 / 255, blue: 0, alpha: 1),
        UIColor(red: 232 / 255, green: 178 / 255, blue: 92 / 255, alpha: 1)
    )
    static let separator = dynamic(
        UIColor(red: 20 / 255, green: 22 / 255, blue: 24 / 255, alpha: 0.1),
        UIColor(red: 22 / 255, green: 24 / 255, blue: 27 / 255, alpha: 1)
    )
    // Text on a filled accent button.
    static let onAccent = dynamic(.white, .black)
}

// The Appearance setting. Stored in UserDefaults under storageKey; AppStorage
// maps an unknown stored value back to the .system default.
enum Appearance: String, CaseIterable {
    case system
    case light
    case dark

    var label: String {
        switch self {
        case .system: return "System"
        case .light: return "Light"
        case .dark: return "Dark"
        }
    }

    var colorScheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }

    static let storageKey = "appearance"
}
