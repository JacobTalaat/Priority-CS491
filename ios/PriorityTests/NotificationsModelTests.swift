import XCTest
import UserNotifications
@testable import Priority

// Fakes for the three system touch points behind notifications.
final class NotificationCenterFake: NotificationCenterClient {
    private let lock = NSLock()
    var currentStatus: UNAuthorizationStatus = .notDetermined
    var requestResult = true
    var requestThrows = false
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
        if requestThrows { throw URLError(.badServerResponse) }
        return requestResult
    }
}

final class RemoteRegistrarFake: RemoteRegistrar {
    private(set) var registerCount = 0

    func registerForRemoteNotifications() {
        registerCount += 1
    }
}

// Mutable: identifierForVendor can be nil, and the id may show up later.
final class DeviceIdFake: DeviceIdProvider {
    private let lock = NSLock()
    var value: UUID?

    init(_ id: UUID? = UUID()) { value = id }

    func deviceId() -> UUID? {
        lock.lock()
        defer { lock.unlock() }
        return value
    }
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

    private func freshSession(access: String = "at-old", expiresIn: TimeInterval = 3_600) -> AuthSession {
        AuthSession(
            accessToken: access,
            refreshToken: "rt-old",
            accessTokenExpiresAt: Date().addingTimeInterval(expiresIn)
        )
    }

    // A realistic 32-byte APNs token (64 hex chars); bodies in POST tests use
    // it so a length regression would fail.
    private let tokenBytes32 = Data((0x00...0x1f).map { UInt8($0) })
    private let tokenHex32 = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"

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

    private func settle() async {
        try? await Task.sleep(nanoseconds: 100_000_000)
    }

    // 1. Without onSignedIn nothing happens, exactly like the log-in screen.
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

    // 2. Already authorized: no prompt, straight to registration, no API call.
    func testAuthorizedRegistersWithoutAsking() async {
        let center = NotificationCenterFake()
        center.currentStatus = .authorized
        let defaults = freshTestDefaults()
        let (model, _, registrar, _) = makeNotificationsModel(
            authModel: makeAuthModel(store: StoreFake(), defaults: defaults),
            defaults: defaults,
            center: center
        )
        await model.onSignedIn()
        XCTAssertEqual(center.requestCount, 0)
        XCTAssertEqual(registrar.registerCount, 1)
        XCTAssertEqual(PolicyURLProtocol.calls(toPath: "/api/devices"), 0)
        XCTAssertEqual(model.status, .idle)
        XCTAssertFalse(defaults.bool(forKey: "priority.notificationsAsked"), "no prompt means no asked flag")
    }

    // 3. Denied: no prompt attempt, no registration, and no API call either,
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
        let (refusedModel, refusedCenter, refusedRegistrar, _) = makeNotificationsModel(
            authModel: makeAuthModel(store: StoreFake(), defaults: defaults),
            defaults: defaults,
            center: refusing
        )
        await refusedModel.onSignedIn()
        XCTAssertEqual(refusedModel.status, .denied)
        XCTAssertEqual(refusedCenter.requestCount, 1)
        XCTAssertEqual(refusedRegistrar.registerCount, 0)
        XCTAssertEqual(PolicyURLProtocol.calls(toPath: "/api/devices"), 0)
        XCTAssertTrue(defaults.bool(forKey: "priority.notificationsAsked"))

        // A later sign-in must not try again.
        await refusedModel.onSignedIn()
        XCTAssertEqual(refusedCenter.requestCount, 1)
    }

    // 4. A prompt that throws is not recorded as asked: it happens again on
    // the next sign-in.
    func testRequestAuthorizationThrowDoesNotSetAskedFlag() async {
        let center = NotificationCenterFake()
        center.requestThrows = true
        let defaults = freshTestDefaults()
        let (model, _, registrar, _) = makeNotificationsModel(
            authModel: makeAuthModel(store: StoreFake(), defaults: defaults),
            defaults: defaults,
            center: center
        )
        await model.onSignedIn()
        XCTAssertEqual(center.requestCount, 1)
        XCTAssertFalse(defaults.bool(forKey: "priority.notificationsAsked"))
        XCTAssertEqual(registrar.registerCount, 0)
        XCTAssertEqual(model.status, .idle)

        await model.onSignedIn()
        XCTAssertEqual(center.requestCount, 2, "an interrupted prompt is asked again")
    }

    // 5. A granted prompt registers; a fresh upgraded install never sees a
    // second prompt because of the fixed install-scope flag.
    func testAskedOncePerInstallNeverTwice() async {
        let defaults = freshTestDefaults()
        let first = makeNotificationsModel(
            authModel: makeAuthModel(store: StoreFake(), defaults: defaults),
            defaults: defaults
        )
        await first.model.onSignedIn()
        XCTAssertEqual(first.center.requestCount, 1)
        XCTAssertEqual(first.registrar.registerCount, 1)
        XCTAssertTrue(defaults.bool(forKey: "priority.notificationsAsked"))

        // Second sign-in under the same install: still notDetermined, but the
        // flag blocks both the prompt and the registration.
        let second = makeNotificationsModel(
            authModel: makeAuthModel(store: StoreFake(), defaults: defaults),
            defaults: defaults
        )
        await second.model.onSignedIn()
        XCTAssertEqual(second.center.requestCount, 0)
        XCTAssertEqual(second.registrar.registerCount, 0)
    }

    // 6. The token hex-encodes lowercase: Data([0xAB,0x01]) posts as "ab01",
    // with the lowercased deviceId and the current bearer.
    func testEncodingPostsAB01() async {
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

        let body = DeviceCapture.shared.lastBody
        XCTAssertEqual(body["token"] as? String, "ab01")
        XCTAssertEqual(body["platform"] as? String, "ios")
        XCTAssertEqual(body["deviceId"] as? String, device.deviceId()?.uuidString.lowercased())
        XCTAssertEqual(PolicyURLProtocol.bearersOfCalls(toPath: "/api/devices"), ["Bearer at-old"])
    }

    // 7. Every sign-in POSTs the current token, even (especially) when the
    // very same token was posted before.
    func testEverySignInPostsEvenTheSameToken() async {
        XCTAssertEqual(tokenHex32.count, 64, "the fixture is a full-size APNs token")
        answerDeviceRequests(200)
        let defaults = freshTestDefaults()
        let store = StoreFake()
        store.seed(freshSession())
        let device = DeviceIdFake()
        let (model, _, _, _) = makeNotificationsModel(
            authModel: makeAuthModel(store: store, defaults: defaults),
            defaults: defaults,
            deviceId: device
        )
        model.didRegister(tokenData: tokenBytes32)
        let first = await waitUntilMainActor { DeviceCapture.shared.count == 1 }
        XCTAssertTrue(first)
        let settled = await waitUntilMainActor { DeviceCapture.shared.methodList == ["POST"] }
        XCTAssertTrue(settled)
        await settle()
        XCTAssertEqual(model.currentToken, tokenHex32)

        // A second launch/sign-in with the same install and token must post
        // again: nothing is remembered, so a silently vanished server row is
        // repaired.
        model.didRegister(tokenData: tokenBytes32)
        let reposted = await waitUntilMainActor { DeviceCapture.shared.count == 2 }
        XCTAssertTrue(reposted, "each registration posts; only concurrent duplicates are deduped")
        await settle()
        XCTAssertEqual(DeviceCapture.shared.methodList, ["POST", "POST"])
        XCTAssertEqual(DeviceCapture.shared.lastBody["token"] as? String, tokenHex32)
        XCTAssertEqual(DeviceCapture.shared.lastBody["deviceId"] as? String, device.value?.uuidString.lowercased())
        XCTAssertFalse(defaults.dictionaryRepresentation().keys.contains("priority.pushToken.\(device.value!.uuidString.lowercased())"), "no token is kept in UserDefaults")
    }

    // 8. Two concurrent didRegister calls with the same token -> one POST.
    func testConcurrentDidRegisterSameTokenPostsOnce() async {
        answerDeviceRequests(200)
        let defaults = freshTestDefaults()
        let store = StoreFake()
        store.seed(freshSession())
        let (model, _, _, _) = makeNotificationsModel(
            authModel: makeAuthModel(store: store, defaults: defaults),
            defaults: defaults
        )
        PolicyURLProtocol.gateRequest(toPath: "/api/devices")
        model.didRegister(tokenData: tokenBytes32)
        let started = await waitUntilMainActor { PolicyURLProtocol.calls(toPath: "/api/devices") == 1 }
        XCTAssertTrue(started)
        model.didRegister(tokenData: tokenBytes32)
        await settle()
        XCTAssertEqual(DeviceCapture.shared.count, 0, "the second POST must not start while the first is in flight")
        PolicyURLProtocol.releaseGate()
        let finished = await waitUntilMainActor { DeviceCapture.shared.count == 1 }
        XCTAssertTrue(finished)
        await settle()
        XCTAssertEqual(DeviceCapture.shared.methodList, ["POST"])
        XCTAssertEqual(DeviceCapture.shared.lastBody["token"] as? String, tokenHex32)
    }

    // 9. Sign-out while a POST is in flight: the POST completes before the
    // DELETE, the DELETE goes out before the revoke, and the stale
    // completion marks nothing (no remembered state, no extra POST).
    func testSignOutWhilePostInFlightCompletesBeforeDeleteAndRevoke() async {
        answerDeviceRequests(200)
        let defaults = freshTestDefaults()
        let store = StoreFake()
        store.seed(freshSession())
        let authModel = makeAuthModel(store: store, defaults: defaults)
        let (model, _, _, _) = makeNotificationsModel(authModel: authModel, defaults: defaults)
        authModel.signingOutHook = { [weak model] in model?.beginSigningOut() }

        PolicyURLProtocol.gateRequest(toPath: "/api/devices")
        model.didRegister(tokenData: tokenBytes32)
        let started = await waitUntilMainActor { PolicyURLProtocol.calls(toPath: "/api/devices") == 1 }
        XCTAssertTrue(started)

        let signingOut = Task { await authModel.signOut() }
        // The hook is waiting on the in-flight POST; nothing else may have
        // gone out yet.
        await settle()
        XCTAssertEqual(DeviceCapture.shared.methodList, [])
        XCTAssertEqual(PolicyURLProtocol.calls(toPath: tokenLogoutPath), 0)
        // The student is already out; only the cleanup is still waiting.
        XCTAssertEqual(authModel.state, .signedOut)
        XCTAssertNil(store.readSession())

        PolicyURLProtocol.releaseGate()
        _ = await signingOut.value

        // The POST completed before the DELETE, the DELETE went out before
        // the revoke, and the stale POST completion marked nothing.
        XCTAssertEqual(DeviceCapture.shared.methodList, ["POST", "DELETE"])
        let requests = PolicyURLProtocol.requests
        XCTAssertEqual(requests.count, 3)
        XCTAssertEqual(requests.first, "/api/devices")
        XCTAssertEqual(requests[1], "/api/devices")
        XCTAssertEqual(requests.last, tokenLogoutPath)
        XCTAssertNil(model.currentToken, "a stale completion must not mark anything")
    }

    // The next account's POST waits for the last account's, so a slow old POST
    // can't take the phone back from the new account.
    func testNextAccountsPostWaitsForTheOldOne() async {
        answerDeviceRequests(200)
        let defaults = freshTestDefaults()
        let store = StoreFake()
        store.seed(freshSession())
        let authModel = makeAuthModel(store: store, defaults: defaults)
        let (model, _, _, _) = makeNotificationsModel(authModel: authModel, defaults: defaults)
        authModel.signingOutHook = { [weak model] in model?.beginSigningOut() }

        PolicyURLProtocol.gateRequest(toPath: "/api/devices")
        model.didRegister(tokenData: tokenBytes32)
        let started = await waitUntilMainActor { PolicyURLProtocol.calls(toPath: "/api/devices") == 1 }
        XCTAssertTrue(started)
        let signingOut = Task { await authModel.signOut() }
        await settle()

        store.seed(freshSession(access: "at-b"))
        model.didRegister(tokenData: tokenBytes32)
        await settle()
        XCTAssertEqual(PolicyURLProtocol.calls(toPath: "/api/devices"), 1, "B must wait for A's POST")
        XCTAssertEqual(model.currentToken, tokenHex32, "signing A out must not clear B's token")

        PolicyURLProtocol.releaseGate()
        _ = await signingOut.value
        let done = await waitUntilMainActor { DeviceCapture.shared.count == 3 }
        XCTAssertTrue(done)
        XCTAssertEqual(DeviceCapture.shared.methodList.first, "POST")
        XCTAssertEqual(DeviceCapture.shared.methodList.filter { $0 == "POST" }.count, 2)
        XCTAssertTrue(PolicyURLProtocol.bearersOfCalls(toPath: "/api/devices").contains("Bearer at-b"))
        XCTAssertEqual(model.currentToken, tokenHex32)
    }

    // 10. A signs out, B signs in on the same phone: B's registration POSTs
    // even though it is the identical token A just posted.
    func testSignInAfterSignOutPostsForTheNextAccount() async {
        answerDeviceRequests(200)
        let defaults = freshTestDefaults()
        let store = StoreFake()
        store.seed(freshSession())
        let authModel = makeAuthModel(store: store, defaults: defaults)
        let device = DeviceIdFake()
        let (model, _, registrar, _) = makeNotificationsModel(
            authModel: authModel,
            defaults: defaults,
            deviceId: device
        )
        authModel.signingOutHook = { [weak model] in model?.beginSigningOut() }

        model.didRegister(tokenData: tokenBytes32)
        let first = await waitUntilMainActor { DeviceCapture.shared.count == 1 }
        XCTAssertTrue(first)
        await settle()
        let settled = await waitUntilMainActor { DeviceCapture.shared.methodList == ["POST"] }
        XCTAssertTrue(settled)

        await authModel.signOut()
        let forgotten = await waitUntilMainActor { DeviceCapture.shared.methodList == ["POST", "DELETE"] }
        XCTAssertTrue(forgotten)

        // B's session takes over the same phone.
        store.seed(freshSession(access: "at-b"))
        let center = NotificationCenterFake()
        center.currentStatus = .authorized
        let (freshModel, _, _, _) = makeNotificationsModel(
            authModel: makeAuthModel(store: store, defaults: defaults),
            defaults: defaults,
            center: center,
            deviceId: device
        )
        freshModel.didRegister(tokenData: tokenBytes32)
        let reposted = await waitUntilMainActor { DeviceCapture.shared.count == 3 }
        XCTAssertTrue(reposted)
        XCTAssertEqual(DeviceCapture.shared.methodList, ["POST", "DELETE", "POST"])
        XCTAssertEqual(DeviceCapture.shared.lastBody["token"] as? String, tokenHex32)
        XCTAssertEqual(PolicyURLProtocol.bearersOfCalls(toPath: "/api/devices").last, "Bearer at-b")
        _ = registrar // registration is asserted via center in onSignedIn tests
    }

    // 11. An access token about to expire is refreshed before the DELETE; when
    // the DELETE still fails, sign-out and the Supabase revoke still happen.
    // The current token arrives as memory state without a device id, so no
    // POST precedes the DELETEs.
    func testDeleteUsesARefreshedTokenAndItsFailureDoesNotStopSignOut() async {
        answerDeviceRequests(401)
        let defaults = freshTestDefaults()
        let store = StoreFake()
        // Near expiry, so the refresh path really swaps the token.
        store.seed(freshSession(access: "at-exp", expiresIn: 30))
        let authModel = makeAuthModel(store: store, defaults: defaults)
        let device = DeviceIdFake(nil)
        let (model, _, _, _) = makeNotificationsModel(
            authModel: authModel,
            defaults: defaults,
            deviceId: device
        )
        authModel.signingOutHook = { [weak model] in model?.beginSigningOut() }
        PolicyURLProtocol.setTokenResponse(200, access: "at-fresh", refresh: "rt-fresh", expiresIn: 3_600, forPath: tokenRefreshPath)

        model.didRegister(tokenData: tokenBytes32)
        await settle()
        XCTAssertEqual(model.currentToken, tokenHex32, "the token is remembered even without a device id")
        XCTAssertEqual(DeviceCapture.shared.count, 0, "no POST without a device id")

        await authModel.signOut()

        XCTAssertEqual(DeviceCapture.shared.methodList, ["DELETE"])
        let bearers = PolicyURLProtocol.bearersOfCalls(toPath: "/api/devices")
        XCTAssertEqual(bearers, ["Bearer at-fresh"])
        XCTAssertEqual(PolicyURLProtocol.calls(toPath: tokenRefreshPath), 1)
        XCTAssertTrue(PolicyURLProtocol.requests.last == tokenLogoutPath)
        XCTAssertNil(store.readSession(), "sign-out completes even when the DELETE keeps failing")
        XCTAssertNil(model.currentToken)
    }

    // 12. refresh() never prompts; denial becomes cleared when the system
    // reports authorized again.
    func testRefreshClearsDeniedAndNeverPrompts() async {
        let center = NotificationCenterFake()
        center.currentStatus = .denied
        let (model, _, _, _) = makeNotificationsModel(
            authModel: makeAuthModel(store: StoreFake(), defaults: freshTestDefaults()),
            defaults: freshTestDefaults(),
            center: center
        )
        await model.onSignedIn()
        XCTAssertEqual(model.status, .denied)

        await model.refresh() // still denied
        XCTAssertEqual(model.status, .denied)
        XCTAssertEqual(center.requestCount, 0, "refresh never prompts")

        center.currentStatus = .authorized
        await model.refresh()
        XCTAssertEqual(model.status, .idle, "a stale .denied is cleared")
        XCTAssertEqual(center.requestCount, 0)
        XCTAssertEqual(PolicyURLProtocol.requests.count, 0)
    }

    // 13. nil identifierForVendor: the token is kept, nothing is posted yet,
    // and the next refresh (device id now present) posts it.
    func testNilVendorIdKeepsTokenAndPostsOnNextRefresh() async {
        answerDeviceRequests(200)
        let defaults = freshTestDefaults()
        let center = NotificationCenterFake()
        center.currentStatus = .authorized
        let store = StoreFake()
        store.seed(freshSession())
        let device = DeviceIdFake(nil)
        let (model, _, _, _) = makeNotificationsModel(
            authModel: makeAuthModel(store: store, defaults: defaults),
            defaults: defaults,
            center: center,
            deviceId: device
        )
        model.didRegister(tokenData: tokenBytes32)
        await settle()
        XCTAssertEqual(DeviceCapture.shared.count, 0, "no POST without a device id")
        XCTAssertEqual(model.currentToken, tokenHex32, "but the token is kept in memory")

        device.value = UUID()
        await model.refresh()
        let posted = await waitUntilMainActor { DeviceCapture.shared.count == 1 }
        XCTAssertTrue(posted)
        XCTAssertEqual(DeviceCapture.shared.lastBody["token"] as? String, tokenHex32)
        XCTAssertEqual(DeviceCapture.shared.lastBody["deviceId"] as? String, device.value?.uuidString.lowercased())
    }

    // 14. A failed APNs registration is surfaced and nothing is sent.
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
