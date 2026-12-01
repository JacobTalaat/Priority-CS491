import Foundation

// Sends requests to the Priority API. Deliberately thin: it returns what the
// API actually said (status included) and leaves the refresh-or-sign-out
// decision to AuthModel, which owns the session.
final class APIClient {
    enum MeAttempt: Equatable {
        case ok(email: String)
        case unauthorized
        case unreachable
    }

    enum DeviceAttempt: Equatable {
        case ok
        case unauthorized
        case unreachable
    }

    private let config: AppConfig
    let urlSession: URLSession

    var apiBaseURL: URL { config.apiBaseURL }

    init(config: AppConfig, urlSession: URLSession = URLSession(configuration: .ephemeral)) {
        self.config = config
        self.urlSession = urlSession
    }

    static func meURL(apiBase: URL) -> URL? {
        var components = URLComponents(url: apiBase, resolvingAgainstBaseURL: false)!
        components.path = "/api/auth/me"
        return components.url
    }

    static func devicesURL(apiBase: URL) -> URL? {
        var components = URLComponents(url: apiBase, resolvingAgainstBaseURL: false)!
        components.path = "/api/devices"
        return components.url
    }

    static func parseMe(_ data: Data) -> (id: String, email: String)? {
        guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let id = object["id"] as? String,
              let email = object["email"] as? String else { return nil }
        return (id, email)
    }

    func me(_ session: AuthSession) async -> MeAttempt {
        guard let url = Self.meURL(apiBase: config.apiBaseURL) else { return .unreachable }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        do {
            let (data, response) = try await urlSession.data(for: request)
            switch (response as? HTTPURLResponse)?.statusCode {
            case 200:
                if let me = Self.parseMe(data) { return .ok(email: me.email) }
                // 200 with a body we can't read is an API problem, not proof the
                // token is dead.
                return .unreachable
            case 401:
                return .unauthorized
            default:
                // 404, 500, 503: an outage keeps the session (same rule as the
                // website's offline handling).
                return .unreachable
            }
        } catch {
            return .unreachable
        }
    }

    // Same 200/401/other split as me(), because the decision to refresh or
    // sign out stays with AuthModel, not here.
    private static func send(_ request: URLRequest, urlSession: URLSession) async -> DeviceAttempt {
        do {
            let (_, response) = try await urlSession.data(for: request)
            switch (response as? HTTPURLResponse)?.statusCode {
            case 200:
                return .ok
            case 401:
                return .unauthorized
            default:
                return .unreachable
            }
        } catch {
            return .unreachable
        }
    }

    static func registerDeviceBody(token: String, deviceId: String) -> Data? {
        let object: [String: String] = ["token": token, "platform": "ios", "deviceId": deviceId]
        return try? JSONSerialization.data(withJSONObject: object)
    }

    // The API lowercases both fields, so any casing the caller sends is fine,
    // but the model sends them already lowercased for predictable matching.
    func registerDevice(token: String, deviceId: String, session: AuthSession) async -> DeviceAttempt {
        guard let url = Self.devicesURL(apiBase: config.apiBaseURL),
              let body = Self.registerDeviceBody(token: token, deviceId: deviceId) else { return .unreachable }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        return await Self.send(request, urlSession: urlSession)
    }

    func forgetDevice(token: String, session: AuthSession) async -> DeviceAttempt {
        guard let url = Self.devicesURL(apiBase: config.apiBaseURL),
              let body = try? JSONSerialization.data(withJSONObject: ["token": token]) else { return .unreachable }
        var request = URLRequest(url: url)
        request.httpMethod = "DELETE"
        request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        return await Self.send(request, urlSession: urlSession)
    }
}
