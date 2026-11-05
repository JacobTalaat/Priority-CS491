import SwiftUI

// Placeholder home screen until the Today list lands in Sprint 3.
// Colors match the website's theme tokens in src/app/globals.css.
struct ContentView: View {
    @ObservedObject var model: AuthModel
    @ObservedObject var notifications: NotificationsModel

    private let background = Color(red: 8 / 255, green: 9 / 255, blue: 10 / 255)
    private let secondary = Color(red: 155 / 255, green: 161 / 255, blue: 163 / 255)

    private var version: String {
        let info = Bundle.main.infoDictionary
        let marketing = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "Version \(marketing) (\(build))"
    }

    var body: some View {
        ZStack {
            background.ignoresSafeArea()

            VStack(spacing: 20) {
                HStack(spacing: 10) {
                    Text("P.")
                        .font(.system(size: 18, weight: .heavy))
                        .foregroundStyle(Color.accentColor)
                        .frame(width: 36, height: 36)
                        .overlay(RoundedRectangle(cornerRadius: 3).stroke(Color.accentColor, lineWidth: 1))
                    Text("PRIORITY")
                        .font(.system(size: 14, weight: .semibold))
                        .tracking(2.2)
                        .foregroundStyle(.white)
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel("Priority")

                Text("Your classes, in the order that matters today.")
                    .font(.body)
                    .foregroundStyle(secondary)
                    .multilineTextAlignment(.center)

                if notifications.status == .denied {
                    VStack(spacing: 8) {
                        Text("Notifications are off. Turn them on in Settings to get reminders.")
                            .font(.footnote)
                            .foregroundStyle(secondary)
                            .multilineTextAlignment(.center)
                        Button {
                            if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                                UIApplication.shared.open(url, options: [:], completionHandler: nil)
                            }
                        } label: {
                            Text("Open Settings")
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(Color.accentColor)
                        }
                    }
                }
            }
            .padding(.horizontal, 32)

            VStack {
                Spacer()
                Button {
                    Task { await model.signOut() }
                } label: {
                    Text("Log out")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(secondary)
                }
                .accessibilityLabel("Log out")
                Text(version)
                    .font(.footnote)
                    .foregroundStyle(secondary.opacity(0.7))
                    .padding(.bottom, 12)
            }
        }
        .preferredColorScheme(.dark)
    }
}

#Preview {
    ContentView(model: AuthModel(), notifications: NotificationsModel(authModel: AuthModel(), apiClient: nil))
}
