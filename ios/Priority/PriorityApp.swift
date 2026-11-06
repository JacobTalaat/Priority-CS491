import SwiftUI

// Forwards APNs registration results to the notifications model.
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        if let model = NotificationsModel.current {
            model.didRegister(tokenData: deviceToken)
        } else {
            // Registration callbacks can fire before SwiftUI builds the model
            // graph; hold the token for the next model to consume.
            NotificationsModel.pendingToken = deviceToken
        }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationsModel.current?.didFailToRegister(error: error)
    }
}

@main
struct PriorityApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase
    // Session state lives here so the Keychain restore and screen switches
    // happen in exactly one place.
    @StateObject private var model: AuthModel
    @StateObject private var notifications: NotificationsModel

    init() {
        let authModel = AuthModel()
        let notifications = NotificationsModel(
            authModel: authModel,
            apiClient: ConfigLoader.load().map { config in
                APIClient(config: config, urlSession: URLSession(configuration: .ephemeral))
            }
        )
        _model = StateObject(wrappedValue: authModel)
        _notifications = StateObject(wrappedValue: notifications)
        // Forget this device's push token before the session is revoked.
        authModel.signingOutHook = { [weak notifications] in
            await notifications?.onSigningOut()
        }
    }

    var body: some Scene {
        WindowGroup {
            Group {
                switch model.state {
                case .restoring:
                    // The Keychain check takes a frame, so this repeats the
                    // launch screen (the mark on the launch background, centred
                    // on the whole screen) instead of flashing a spinner.
                    ZStack {
                        Color("LaunchBackground")
                        Image("LaunchMark")
                    }
                    .ignoresSafeArea()
                case .signedOut:
                    LogInView(model: model)
                case .signedIn:
                    ContentView(model: model, notifications: notifications)
                }
            }
            .task { model.restoreSession() }
            // Restore and log in both land here; the only screens where asking
            // for notification permission is allowed.
            .onChange(of: model.state) { _, state in
                if state == .signedIn {
                    Task { await notifications.onSignedIn() }
                }
            }
            // A foreground return may have changed permission or lost the
            // server row; re-check and re-register, never prompting.
            .onChange(of: scenePhase) { _, phase in
                guard phase == .active, model.state == .signedIn else { return }
                Task { await notifications.refresh() }
            }
        }
    }
}
