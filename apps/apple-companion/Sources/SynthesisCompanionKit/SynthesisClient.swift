import Foundation

/// Minimal client for the SYNTHESIS Ω server: session login and streamed answers (SSE).
/// Uses the same account and the same CSRF header as the web app.
public actor SynthesisClient {
    public enum Event: Sendable, Equatable {
        case text(String)
        case completed
        case failed(String)
    }

    private let base: URL
    private let session: URLSession

    public init(baseURL: URL) {
        self.base = baseURL
        let config = URLSessionConfiguration.default
        config.httpCookieStorage = .shared
        self.session = URLSession(configuration: config)
    }

    private func request(_ path: String, method: String = "POST", body: [String: Any]? = nil) throws -> URLRequest {
        var r = URLRequest(url: base.appending(path: path))
        r.httpMethod = method
        r.setValue("application/json", forHTTPHeaderField: "content-type")
        r.setValue("1", forHTTPHeaderField: "x-synthesis-request")
        if let body { r.httpBody = try JSONSerialization.data(withJSONObject: body) }
        return r
    }

    public func login(email: String, password: String) async throws {
        let (_, res) = try await session.data(for: try request("api/auth/login", body: ["email": email, "password": password]))
        guard (res as? HTTPURLResponse)?.statusCode == 200 else { throw CompanionError.server("登入失敗") }
    }

    /// Creates a conversation and streams the answer as events.
    public func ask(_ text: String, mode: String = "max") async throws -> AsyncThrowingStream<Event, Error> {
        let (convData, _) = try await session.data(for: try request("api/conversations", body: ["mode": mode]))
        guard let conv = try JSONSerialization.jsonObject(with: convData) as? [String: Any], let id = conv["id"] as? String else {
            throw CompanionError.server("無法建立對話")
        }
        let (bytes, _) = try await session.bytes(for: try request("api/conversations/\(id)/messages", body: ["content": text, "mode": mode]))
        return AsyncThrowingStream { continuation in
            Task {
                do {
                    for try await line in bytes.lines where line.hasPrefix("data: ") {
                        guard let data = line.dropFirst(6).data(using: .utf8),
                              let e = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                              let type = e["type"] as? String else { continue }
                        switch type {
                        case "response.delta": continuation.yield(.text(e["text"] as? String ?? ""))
                        case "response.completed": continuation.yield(.completed)
                        case "error": continuation.yield(.failed(e["message"] as? String ?? "error"))
                        default: break
                        }
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
        }
    }
}
