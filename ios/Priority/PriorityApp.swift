import SwiftUI

@main
struct PriorityApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase
    // Session state lives here so the Keychain restore and screen switches
    // happen in exactly one place.
    @StateObject private var model: AuthModel
    @StateObject private var notifications: NotificationsModel
    // The Appearance setting lives here so every screen follows it.
    @AppStorage(Appearance.storageKey) private var appearance = Appearance.system

    init() {
        let authModel = AuthModel()
        let notifications = NotificationsModel(
            authModel: authModel,
            apiClient: ConfigLoader.load().map { config in
                APIClient(config: config, urlSession: URLSession(configuration: .ephemeral))
            }
        )
        authModel.snapshots = LiveTodaySnapshots()
        _model = StateObject(wrappedValue: authModel)
        _notifications = StateObject(wrappedValue: notifications)
        authModel.signingOutHook = { [weak notifications] in notifications?.beginSigningOut() }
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
                    MainView(auth: model, router: appDelegate.router)
                        .environmentObject(notifications)
                }
            }
            .task { model.restoreSession() }
            // priority:///today records Today for when the session is up. Any
            // other URL is ignored, and a signed-out launch stays on log-in.
            .onOpenURL { url in appDelegate.router.open(url: url) }
            .onChange(of: model.state) { before, after in
                if before == .signedIn, after == .signedOut { appDelegate.router.reset() }
                // Restore and log in both land here, the only moments asking
                // for notification permission is allowed.
                if after == .signedIn { Task { await notifications.onSignedIn() } }
            }
            // Permission may have changed while away; re-check, never prompt.
            .onChange(of: scenePhase) { _, phase in
                guard phase == .active, model.state == .signedIn else { return }
                Task { await notifications.refresh() }
            }
            .preferredColorScheme(appearance.colorScheme)
        }
    }
}
