// One call to the login: the headers every call carries, and nothing that writes a request or an answer anywhere.
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct LoginConfiguration: Sendable {
    /// The login's address, such as https://app.company.com. Plain HTTP only for a developer's own machine.
    public var address: URL
    /// This app's name in the login's settings.
    public var app: String

    public init(address: URL, app: String) {
        let host = address.host ?? ""
        precondition(address.scheme == "https" || host == "localhost" || host.hasSuffix(".localhost") || host == "127.0.0.1", "The login is reached by https.")
        self.address = address
        self.app = app
    }
}

/// How a request travels. The tests put their own login here.
typealias Transport = @Sendable (URLRequest) async throws -> (Data, URLResponse)

public actor LoginClient {
    public let configuration: LoginConfiguration
    private let store: SecureStore
    private let transport: Transport

    public init(_ configuration: LoginConfiguration, store: SecureStore) {
        self.init(configuration, store: store, transport: nil)
    }

    init(_ configuration: LoginConfiguration, store: SecureStore, transport: Transport?) {
        self.configuration = configuration
        self.store = store
        let own = URLSessionConfiguration.ephemeral
        own.timeoutIntervalForRequest = 20
        // The kit keeps its tokens itself: no cookies, no cache on the disk.
        own.httpCookieStorage = nil
        own.urlCache = nil
        let session = URLSession(configuration: own)
        self.transport = transport ?? { try await session.data(for: $0) }
    }

    public static let unreachable = Answer.no(.init(code: "unreachable", say: "Can’t reach the server. Check your connection."))

    public func call(_ path: String, _ body: JSON = .object([:]), access: String? = nil) async -> Answer {
        guard let url = URL(string: path, relativeTo: configuration.address) else { return Self.unreachable }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.setValue(configuration.app, forHTTPHeaderField: "x-app")
        request.setValue("1", forHTTPHeaderField: "x-version")
        if let device = store.read("device") { request.setValue(device, forHTTPHeaderField: "x-device") }
        if let access { request.setValue("Bearer \(access)", forHTTPHeaderField: "authorization") }
        do {
            request.httpBody = try JSONEncoder().encode(body)
            let (data, response) = try await transport(request)
            if let device = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "x-device") { store.write("device", device) }
            return Answer(try JSONDecoder().decode(JSON.self, from: data))
        } catch {
            return Self.unreachable
        }
    }
}
