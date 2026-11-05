import UIKit
import UserNotifications

// The system pieces behind push registration, small enough to fake in tests.
protocol NotificationCenterClient {
    func authorizationStatus() async -> UNAuthorizationStatus
    func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool
}

extension UNUserNotificationCenter: NotificationCenterClient {
    func authorizationStatus() async -> UNAuthorizationStatus {
        await notificationSettings().authorizationStatus
    }
    // requestAuthorization(options:) is already an async instance method, so
    // it satisfies the protocol as-is.
}

protocol RemoteRegistrar {
    func registerForRemoteNotifications()
}

extension UIApplication: RemoteRegistrar {}

protocol DeviceIdProvider {
    func deviceId() -> UUID?
}

extension UIDevice: DeviceIdProvider {
    func deviceId() -> UUID? { identifierForVendor }
}

// Push notifications: permission, APNs registration and the /api/devices
// round-trip. All system touch points sit behind the protocols above.
@MainActor
final class NotificationsModel: ObservableObject {
    // Only the states the signed-in screen needs to react to.
    enum Status: Equatable {
        case idle
        case denied
        case failed
    }

    @Published private(set) var status: Status = .idle

    // The app delegate finds the live model here; SwiftUI builds the adaptor
    // before the StateObject graph exists, so the instance cannot be handed
    // to it directly. StateObject holds the strong reference.
    private(set) static weak var current: NotificationsModel?

    private let authModel: AuthModel
    private let apiClient: APIClient?
    private let center: (any NotificationCenterClient)?
    private let remote: (any RemoteRegistrar)?
    private let deviceIdProvider: (any DeviceIdProvider)?
    private let defaults: UserDefaults

    init(
        authModel: AuthModel,
        apiClient: APIClient?,
        center: (any NotificationCenterClient)? = nil,
        remoteRegistrar: (any RemoteRegistrar)? = nil,
        deviceIdProvider: (any DeviceIdProvider)? = nil,
        defaults: UserDefaults = .standard
    ) {
        self.authModel = authModel
        self.apiClient = apiClient
        self.center = center ?? UNUserNotificationCenter.current()
        self.remote = remoteRegistrar ?? UIApplication.shared
        self.deviceIdProvider = deviceIdProvider ?? UIDevice.current
        self.defaults = defaults
        Self.current = self
    }

    // identifierForVendor is reinstall-scoped, so keys derived from it reset
    // with the app install instead of surviving one forever.
    private static func askedKey(deviceId: String) -> String {
        "priority.pushAsked.\(deviceId)"
    }

    private static func sentTokenKey(deviceId: String) -> String {
        "priority.pushToken.\(deviceId)"
    }

    private var currentDeviceId: String? {
        deviceIdProvider?.deviceId()?.uuidString.lowercased()
    }

    // The only moment the app may ask for permission or register: a fresh
    // sign-in or a restored session, never the log-in screen.
    func onSignedIn() async {
        guard let center, let remote else { return }
        switch await center.authorizationStatus() {
        case .notDetermined:
            guard let deviceId = currentDeviceId, !defaults.bool(forKey: Self.askedKey(deviceId: deviceId)) else { return }
            defaults.set(true, forKey: Self.askedKey(deviceId: deviceId))
            let granted = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
            if granted {
                remote.registerForRemoteNotifications()
            } else {
                status = .denied
            }
        case .authorized, .provisional, .ephemeral:
            remote.registerForRemoteNotifications()
        case .denied:
            status = .denied
        @unknown default:
            break
        }
    }

    // From the app delegate, once APNs hands back a token.
    func didRegister(tokenData: Data) {
        let token = tokenData.map { String(format: "%02x", $0) }.joined()
        guard let deviceId = currentDeviceId else { return }
        if defaults.string(forKey: Self.sentTokenKey(deviceId: deviceId)) == token { return }
        Task { await send(token: token, deviceId: deviceId) }
    }

    private func send(token: String, deviceId: String) async {
        guard let apiClient else { return }
        guard case .ready(let session) = await authModel.sessionOutcomeForRequest() else { return }
        switch await apiClient.registerDevice(token: token, deviceId: deviceId, session: session) {
        case .ok:
            defaults.set(token, forKey: Self.sentTokenKey(deviceId: deviceId))
        case .unauthorized, .unreachable:
            // A 401 is left to AuthModel's refresh-or-sign-out rules on its own
            // requests; failures here just wait for the next launch's register
            // to resend instead of hammering the API.
            break
        }
    }

    func didFailToRegister(error: Error) {
        status = .failed
    }

    // Runs first in the sign-out sequence, while the access token still works.
    func onSigningOut() async {
        defer {
            if let deviceId = currentDeviceId {
                defaults.removeObject(forKey: Self.sentTokenKey(deviceId: deviceId))
            }
        }
        guard let deviceId = currentDeviceId,
              let token = defaults.string(forKey: Self.sentTokenKey(deviceId: deviceId)),
              let apiClient,
              case .ready(let session) = await authModel.sessionOutcomeForRequest() else { return }
        // Best-effort: clearing the memory unconditionally is safe, because the
        // next launch re-registers the same token if it is still ours.
        _ = await apiClient.forgetDevice(token: token, session: session)
    }
}
