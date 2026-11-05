import XCTest
import UserNotifications
@testable import Priority

// Fakes for the three system touch points behind notifications.
final class NotificationCenterFake: NotificationCenterClient {
    private let lock = NSLock()
    var currentStatus: UNAuthorizationStatus = .notDetermined
    var requestResult = true
    private(set) var requestCount = 0

    func authorizationStatus() async -> UNAuthorizationStatus {
        lock.lock()
        defer { lock.unlock() }
        return currentStatus
    }

    func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool {
        lock.lock()
        defer { lock.unlock() }
        requestCount += 1
        return requestResult
    }
}

final class RemoteRegistrarFake: RemoteRegistrar {
    private(set) var registerCount = 0

    func registerForRemoteNotifications() {
        registerCount += 1
    }
}

final class DeviceIdFake: DeviceIdProvider {
    let id = UUID()

    func deviceId() -> UUID? { id }
}

// Records what the production code actually sent to /api/devices through the
// stubbed transport, method and JSON body included.
final class DeviceCapture: @unchecked Sendable {
    static let shared = DeviceCapture()

    private let lock = NSLock()
    private var methods: [String] = []
    private var bodies: [[String: Any]] = []

    var count: Int {
        lock.lock()
        defer { lock.unlock() }
        return methods.count
    }

    var methodList: [String] {
        lock.lock()
        defer { lock.unlock() }
        return methods
    }

    var lastBody: [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        return bodies.last ?? [:]
    }

    func record(method: String, body: Data?) {
        let object = (body.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:]
        lock.lock()
        defer { lock.unlock() }
        methods.append(method)
        bodies.append(object)
    }

    func reset() {
        lock.lock()
        defer { lock.unlock() }
        methods = []
        bodies = []
    }
}

@MainActor
final class NotificationsModelTests: XCTestCase {
    override func setUp() {
        super.setUp()
        PolicyURLProtocol.reset()
        DeviceCapture.shared.reset()
    }

    private func makeNotificationsModel(
        authModel: AuthModel,
        defaults: UserDefaults,
        center: NotificationCenterFake = NotificationCenterFake(),
        registrar: RemoteRegistrarFake = RemoteRegistrarFake(),
        deviceId: DeviceIdFake = DeviceIdFake()
    ) -> (model: NotificationsModel, center: NotificationCenterFake, registrar: RemoteRegistrarFake, device: DeviceIdFake) {
        let apiClient = APIClient(config: testAppConfig, urlSession: TestTransport.urlSession())
        let model = NotificationsModel(
            authModel: authModel,
            apiClient: apiClient,
            center: center,
            remoteRegistrar: registrar,
            deviceIdProvider: deviceId,
            defaults: defaults
        )
        return (model, center, registrar, deviceId)
    }

    private func makeAuthModel(store: StoreFake, defaults: UserDefaults) -> AuthModel {
        AuthModel(config: testAppConfig, tokenStore: store, urlSession: TestTransport.urlSession(), defaults: defaults)
    }

    private func freshSession(access: String = "at-old") -> AuthSession {
        AuthSession(
            accessToken: access,
            refreshToken: "rt-old",
            accessTokenExpiresAt: Date().addingTimeInterval(3_600)
        )
    }

    // URLRequest bodies arrive as a body stream through the URLProtocol stub.
    private static func body(of request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        let bufferSize = 4096
        let buffer = UnsafeMutablePointer<UInt8>.allocate(capacity: bufferSize)
        defer { buffer.deallocate() }
        while stream.hasBytesAvailable {
            let read = stream.read(buffer, maxLength: bufferSize)
            if read <= 0 { break }
            data.append(buffer, count: read)
        }
        return data
    }

    private func answerDeviceRequests(_ status: Int) {
        PolicyURLProtocol.handlers["/api/devices"] = { request in
            DeviceCapture.shared.record(method: request.httpMethod ?? "", body: Self.body(of: request))
            let json = status == 200 ? #"{"registered":true}"# : "{}"
            return PolicyURLProtocol.Response(status: status, body: Data(json.utf8))
        }
    }

    private func sentTokenKey(for device: DeviceIdFake) -> String {
        "priority.pushToken.\(device.id.uuidString.lowercased())"
    }

    // 1. The log-in screen never triggers a prompt: without onSignedIn the
    // model stays hands-off.
    func testNotAskedOnTheLogInScreen() async {
        let (model, center, registrar, _) = makeNotificationsModel(
            authModel: makeAuthModel(store: StoreFake(), defaults: freshTestDefaults()),
            defaults: freshTestDefaults()
        )
        XCTAssertEqual(model.status, .idle)
        XCTAssertEqual(center.requestCount, 0)
        XCTAssertEqual(registrar.registerCount, 0)
        XCTAssertEqual(PolicyURLProtocol.requests.count, 0)
    }

    // 2. A sign-in asks exactly once per install; the second sign-in (even a
    // restored one, new model instance) never asks again.
    func testAskedOnceAfterSignInAndNeverTwice() async {
        let defaults = freshTestDefaults()
        let sharedDevice = DeviceIdFake()
        let first = makeNotificationsModel(
            authModel: makeAuthModel(store: StoreFake(), defaults: defaults),
            defaults: defaults,
            deviceId: sharedDevice
        )
        await first.model.onSignedIn()
        XCTAssertEqual(first.center.requestCount, 1)
        XCTAssertEqual(first.registrar.registerCount, 1, "granted means register right away")

        // Same install, still notDetermined on the fake: the asked flag blocks
        // a second prompt and a second registration attempt.
        let second = makeNotificationsModel(
            authModel: makeAuthModel(store: StoreFake(), defaults: defaults),
            defaults: defaults,
            deviceId: sharedDevice
        )
        await second.model.onSignedIn()
        XCTAssertEqual(second.center.requestCount, 0)
        XCTAssertEqual(second.registrar.registerCount, 0)
    }

    // 3. Already authorized: no prompt, straight to registration, no API call
    // (that only happens when APNs answers with a token).
    func testAuthorizedRegistersWithoutAsking() async {
        let center = NotificationCenterFake()
        center.currentStatus = .authorized
        let defaults = freshTestDefaults()
        let (model, _, registrar, device) = makeNotificationsModel(
            authModel: makeAuthModel(store: StoreFake(), defaults: defaults),
            defaults: defaults,
            center: center
        )
        await model.onSignedIn()
        XCTAssertEqual(center.requestCount, 0)
        XCTAssertEqual(registrar.registerCount, 1)
        XCTAssertEqual(PolicyURLProtocol.calls(toPath: "/api/devices"), 0)
        XCTAssertEqual(model.status, .idle)
        XCTAssertFalse(defaults.bool(forKey: "priority.pushAsked.\(device.id.uuidString.lowercased())"))
    }

    // 4. Denied: no prompt attempt, no registration, and no API call either,
    // whether the system already reports denied or the user says no live.
    func testDeniedNeedsNoRequestAndNoAPICall() async {
        let preDenied = NotificationCenterFake()
        preDenied.currentStatus = .denied
        let (preDeniedModel, preDeniedCenter, preDeniedRegistrar, _) = makeNotificationsModel(
            authModel: makeAuthModel(store: StoreFake(), defaults: freshTestDefaults()),
            defaults: freshTestDefaults(),
            center: preDenied
        )
        await preDeniedModel.onSignedIn()
        XCTAssertEqual(preDeniedModel.status, .denied)
        XCTAssertEqual(preDeniedCenter.requestCount, 0)
        XCTAssertEqual(preDeniedRegistrar.registerCount, 0)
        XCTAssertEqual(PolicyURLProtocol.calls(toPath: "/api/devices"), 0)

        let refusing = NotificationCenterFake()
        refusing.requestResult = false
        let defaults = freshTestDefaults()
        let (refusedModel, refusedCenter, refusedRegistrar, refusedDevice) = makeNotificationsModel(
            authModel: makeAuthModel(store: StoreFake(), defaults: defaults),
            defaults: defaults,
            center: refusing
        )
        await refusedModel.onSignedIn()
        XCTAssertEqual(refusedModel.status, .denied)
        XCTAssertEqual(refusedCenter.requestCount, 1)
        XCTAssertEqual(refusedRegistrar.registerCount, 0)
        XCTAssertEqual(PolicyURLProtocol.calls(toPath: "/api/devices"), 0)
        XCTAssertTrue(defaults.bool(forKey: "priority.pushAsked.\(refusedDevice.id.uuidString.lowercased())"))

        // A later sign-in must not try again.
        await refusedModel.onSignedIn()
        XCTAssertEqual(refusedCenter.requestCount, 1)
    }

    // 5. The token is hex-encoded lowercase and posted with platform ios, the
    // lowercased deviceId and the current bearer token.
    func testDeviceTokenIsPostBodyWithHexTokenPlatformAndDeviceId() async {
        answerDeviceRequests(200)
        let defaults = freshTestDefaults()
        let store = StoreFake()
        store.seed(freshSession())
        let (model, _, _, device) = makeNotificationsModel(
            authModel: makeAuthModel(store: store, defaults: defaults),
            defaults: defaults
        )
        model.didRegister(tokenData: Data([0xAB, 0x01]))
        let captured = await waitUntilMainActor { DeviceCapture.shared.count == 1 }
        XCTAssertTrue(captured)
        let sent = await waitUntilMainActor { defaults.string(forKey: sentTokenKey(for: device)) != nil }
        XCTAssertTrue(sent)
        XCTAssertEqual(defaults.string(forKey: sentTokenKey(for: device)), "ab01")

        let body = DeviceCapture.shared.lastBody
        XCTAssertEqual(body["token"] as? String, "ab01")
        XCTAssertEqual(body["platform"] as? String, "ios")
        XCTAssertEqual(body["deviceId"] as? String, device.id.uuidString.lowercased())
        let bearers = PolicyURLProtocol.bearersOfCalls(toPath: "/api/devices")
        XCTAssertEqual(bearers, ["Bearer at-old"])
    }

    // 6. The same token is never posted twice for the same device.
    func testSameTokenIsNotResent() async {
        answerDeviceRequests(200)
        let defaults = freshTestDefaults()
        let (model, _, _, device) = makeNotificationsModel(
            authModel: makeAuthModel(store: StoreFake(), defaults: defaults),
            defaults: defaults
        )
        defaults.set("ab01", forKey: sentTokenKey(for: device))
        model.didRegister(tokenData: Data([0xAB, 0x01]))
        try? await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(DeviceCapture.shared.count, 0)
        XCTAssertEqual(PolicyURLProtocol.calls(toPath: "/api/devices"), 0)
    }

    // 7. Only a 200 is remembered; anything else retries on the next launch.
    func testNon200IsNotRemembered() async {
        answerDeviceRequests(503)
        let defaults = freshTestDefaults()
        let store = StoreFake()
        store.seed(freshSession())
        let (model, _, _, device) = makeNotificationsModel(
            authModel: makeAuthModel(store: store, defaults: defaults),
            defaults: defaults
        )
        model.didRegister(tokenData: Data([0xAB, 0x01]))
        let reached = await waitUntilMainActor { PolicyURLProtocol.calls(toPath: "/api/devices") == 1 }
        XCTAssertTrue(reached)
        try? await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertNil(defaults.string(forKey: sentTokenKey(for: device)))
        XCTAssertEqual(DeviceCapture.shared.lastBody["token"] as? String, "ab01")
    }

    // 8. Sign-out forgets the device token before the session is revoked.
    func testSignOutSendsDeleteBeforeRevoke() async {
        answerDeviceRequests(200)
        let store = StoreFake()
        store.seed(freshSession())
        let defaults = freshTestDefaults()
        let authModel = makeAuthModel(store: store, defaults: defaults)
        let (model, _, _, device) = makeNotificationsModel(authModel: authModel, defaults: defaults)
        defaults.set("ab01", forKey: sentTokenKey(for: device))
        authModel.signingOutHook = { [weak model] in await model?.onSigningOut() }

        await authModel.signOut()

        XCTAssertEqual(DeviceCapture.shared.methodList, ["DELETE"])
        let requests = PolicyURLProtocol.requests
        let deviceIndex = requests.count - 2
        XCTAssertEqual(requests.count, 2)
        XCTAssertEqual(requests[deviceIndex], "/api/devices")
        XCTAssertEqual(requests[deviceIndex + 1], tokenLogoutPath)
        let bearers = PolicyURLProtocol.bearersOfCalls(toPath: "/api/devices")
        XCTAssertEqual(bearers.count, 1)
        XCTAssertEqual(bearers[0], "Bearer at-old")
        XCTAssertNil(defaults.string(forKey: sentTokenKey(for: device)))
    }

    // 9. A failed APNs registration is surfaced and nothing is sent.
    func testDidFailToRegisterSetsFailedStatusAndSendsNothing() {
        let (model, _, _, _) = makeNotificationsModel(
            authModel: makeAuthModel(store: StoreFake(), defaults: freshTestDefaults()),
            defaults: freshTestDefaults()
        )
        model.didFailToRegister(error: URLError(.badServerResponse))
        XCTAssertEqual(model.status, .failed)
        XCTAssertEqual(PolicyURLProtocol.requests.count, 0)
    }
}
