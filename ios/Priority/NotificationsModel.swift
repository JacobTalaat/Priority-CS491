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

    // An APNs token that arrived while no model existed yet; the next model
    // consumes it.
    nonisolated(unsafe) static var pendingToken: Data?

    private let authModel: AuthModel
    private let apiClient: APIClient?
    private let center: (any NotificationCenterClient)?
    private let remote: (any RemoteRegistrar)?
    private let deviceIdProvider: (any DeviceIdProvider)?
    private let defaults: UserDefaults

    // One fixed install-scope flag: the prompt is shown at most once, no
    // matter what the device identifier is.
    private static let askedKey = "priority.notificationsAsked"

    // The APNs token from the most recent registration, memory only. The API
    // re-registration is idempotent and the token is resent on every launch
    // and foreground, so a remembered old success could only block repairing
    // a row that vanished under the 10-device cap.
    private(set) var currentToken: String?

    // In-flight registration POSTs; completed entries remove themselves. Two
    // same-token calls must never race each other, so a token with a POST in
    // flight is not started twice.
    private struct PendingPost {
        let token: String
        let task: Task<Void, Never>
    }
    private var pendingPosts: [PendingPost] = []

    // Bumped on every sign-in and sign-out. A registration completion from an
    // older session is ignored, so a POST cannot outlive the session it was
    // sent with.
    private var generation = 0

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
        if let pending = Self.pendingToken {
            Self.pendingToken = nil
            didRegister(tokenData: pending)
        }
    }

    private var currentDeviceId: String? {
        deviceIdProvider?.deviceId()?.uuidString.lowercased()
    }

    // Called on a fresh sign-in or restored session: the only moment a prompt
    // may happen.
    func onSignedIn() async {
        generation += 1
        guard let center else { return }
        switch await center.authorizationStatus() {
        case .notDetermined:
            guard !defaults.bool(forKey: Self.askedKey) else { return }
            do {
                let granted = try await center.requestAuthorization(options: [.alert, .sound, .badge])
                // Only a completed answer counts as asked; an interrupted
                // prompt leaves the flag unset and is asked again next
                // sign-in.
                defaults.set(true, forKey: Self.askedKey)
                if granted {
                    remote?.registerForRemoteNotifications()
                } else {
                    status = .denied
                }
            } catch {
                break
            }
        case .authorized, .provisional, .ephemeral:
            status = .idle
            remote?.registerForRemoteNotifications()
        case .denied:
            status = .denied
        @unknown default:
            break
        }
    }

    // Foreground recheck: mirrors what the system now says and re-registers,
    // which re-delivers the token and so re-POSTs it for the current
    // session. Never prompts.
    func refresh() async {
        guard let center else { return }
        switch await center.authorizationStatus() {
        case .authorized, .provisional, .ephemeral:
            status = .idle
            remote?.registerForRemoteNotifications()
            postCurrentToken()
        case .denied:
            status = .denied
        case .notDetermined:
            break
        @unknown default:
            break
        }
    }

    // From the app delegate, once APNs hands back a token.
    func didRegister(tokenData: Data) {
        let token = tokenData.map { String(format: "%02x", $0) }.joined()
        currentToken = token
        guard currentDeviceId != nil else {
            // No steady device id yet: keep the token for the next refresh
            // instead of dropping the registration.
            return
        }
        startPost(for: token)
    }

    private func startPost(for token: String) {
        guard let deviceId = currentDeviceId,
              !pendingPosts.contains(where: { $0.token == token }) else { return }
        let gen = generation
        pendingPosts.append(PendingPost(
            token: token,
            task: Task { await self.send(token: token, deviceId: deviceId, generation: gen) }
        ))
    }

    private func postCurrentToken() {
        guard let token = currentToken else { return }
        startPost(for: token)
    }

    private func send(token: String, deviceId: String, generation: Int) async {
        defer { pendingPosts.removeAll { $0.token == token } }
        guard case .ready(let session) = await authModel.sessionOutcomeForRequest() else { return }
        // Anything started under an older session must not land after sign-out
        // handed the phone to the next account.
        guard self.generation == generation else { return }
        await postDevice(token: token, deviceId: deviceId, session: session)
    }

    private func postDevice(token: String, deviceId: String, session: AuthSession) async {
        guard let apiClient else { return }
        switch await apiClient.registerDevice(token: token, deviceId: deviceId, session: session) {
        case .ok, .unauthorized, .unreachable:
            // There is nothing to remember: the token is resent on every
            // launch and foreground, so a failed POST repairs itself next
            // time, and a 401 is left to AuthModel's own refresh rules.
            break
        }
    }

    func didFailToRegister(error: Error) {
        status = .failed
    }

    // Runs first in the sign-out sequence, before the Supabase revoke.
    func onSigningOut() async {
        generation += 1
        // Let (or stop) the current session's POSTs finish here so none of
        // them completes as a signed-out party.
        let outstanding = pendingPosts.map(\.task)
        for task in outstanding { await task.value }
        pendingPosts = []

        guard let token = currentToken else { return }
        currentToken = nil
        guard let apiClient,
              case .ready(let session) = await authModel.sessionOutcomeForRequest() else { return }
        let first = await apiClient.forgetDevice(token: token, session: session)
        guard case .unauthorized = first,
              case .ready(let refreshed) = await authModel.sessionOutcomeForRequest() else { return }
        // Exactly one retry through whatever session refresh the model offers.
        // Past that, give up: POST /api/devices reassigns a token globally, so
        // this row moves to the next account that registers this phone.
        _ = await apiClient.forgetDevice(token: token, session: refreshed)
    }
}
