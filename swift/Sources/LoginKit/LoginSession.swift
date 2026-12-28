// Who is signed in on this device: the tokens, one refresh at a time, and a sign-out that does not stop halfway.
import Foundation

public struct Person: Sendable, Equatable, Codable {
    public var user: String
    public var session: String
    public var name: String?
    /// The address, only once its owner has confirmed it.
    public var email: String?
    public var emailUnconfirmed: String?
}

public actor LoginSession {
    public let client: LoginClient
    private let store: SecureStore
    private var access: String?
    private var accessUntil: Date = .distantPast
    private var refreshing: Task<Bool, Never>?
    /// Told when a sign-in appears or ends, such as when another device signed this one out.
    private var listeners: [@Sendable (Person?) -> Void] = []

    public init(_ client: LoginClient, store: SecureStore) {
        self.client = client
        self.store = store
    }

    public func onChange(_ listener: @escaping @Sendable (Person?) -> Void) {
        listeners.append(listener)
        listener(person)
    }

    public var person: Person? {
        guard let text = store.read("person") else { return nil }
        return try? JSONDecoder().decode(Person.self, from: Data(text.utf8))
    }

    private func announce() { for listener in listeners { listener(person) } }

    /// Keeps the session an answer carries. The new refresh token is stored before anything uses it.
    public func adopt(_ session: JSON) {
        guard let user = session["user"].text, let id = session["session"].text, let refresh = session["refresh"].text else { return }
        store.write("refresh", refresh)
        access = session["access"].text
        accessUntil = Date(timeIntervalSince1970: Double(session["accessUntil"].integer ?? 0) / 1000)
        let who = Person(user: user, session: id, name: session["name"].text, email: session["email"].text, emailUnconfirmed: session["email_unconfirmed"].text)
        store.write("person", (try? JSONEncoder().encode(who)).flatMap { String(data: $0, encoding: .utf8) })
        announce()
    }

    public func forget() {
        access = nil
        accessUntil = .distantPast
        store.write("refresh", nil)
        store.write("person", nil)
        announce()
    }

    /// A token for calls to the login and to the company's own API, or nil when signed out or out of reach.
    /// The company's API checks it with `/api/who`.
    public func accessToken() async -> String? {
        if let access, accessUntil.timeIntervalSinceNow > 60 { return access }
        return await refresh() ? access : nil
    }

    /// One at a time: a refresh token works once, so two calls must never spend it twice.
    @discardableResult public func refresh() async -> Bool {
        if let refreshing { return await refreshing.value }
        let task = Task { await self.spend() }
        refreshing = task
        let done = await task.value
        refreshing = nil
        return done
    }

    private func spend() async -> Bool {
        await sendPending()
        guard let token = store.read("refresh") else { return false }
        let answer = await client.call("/api/refresh", .object(["refresh": .string(token)]))
        // Signed out meanwhile: what came back is not wanted.
        guard store.read("refresh") == token else { return false }
        switch answer {
        case .done(let done):
            adopt(done["session"])
            return true
        case .no(let refusal) where ["signed_out", "restored", "blocked"].contains(refusal.code):
            forget()
            return false
        default:
            // Out of reach is not signed out: the sign-in stays.
            return false
        }
    }

    /// A call inside the account. An access token that ran out is renewed once.
    public func call(_ path: String, _ body: JSON = .object([:])) async -> Answer {
        guard let token = await accessToken() else {
            return person == nil ? .no(.init(code: "signed_out", say: "Please sign in again.")) : LoginClient.unreachable
        }
        var answer = await client.call(path, body, access: token)
        if case .no(let refusal) = answer, refusal.code == "signed_out" {
            access = nil
            if await refresh(), let again = access { answer = await client.call(path, body, access: again) }
        }
        return answer
    }

    /// Returns a sentence for the user while the login has not confirmed it.
    public func signOut(everywhere: Bool = false) async -> String? {
        guard let token = store.read("refresh") else { forget(); return nil }
        let answer = await client.call("/api/sign-out", .object(["refresh": .string(token), "everywhere": .bool(everywhere)]))
        forget()
        if case .done = answer { return nil }
        // "Everywhere" is never sent later: the user is told instead.
        if everywhere { return "Other devices are NOT signed out. Sign in and try again." }
        store.write("pending", "\(Int(Date().timeIntervalSince1970 * 1000)) \(token)")
        return "Signed out of this app only. The other apps follow when we are connected again."
    }

    /// A sign-out the login has not confirmed yet; sent again until it is.
    public func sendPending() async {
        guard let parts = store.read("pending")?.split(separator: " ", maxSplits: 1), parts.count == 2, let pressed = Int(parts[0]) else { return }
        let token = String(parts[1]), ago = max(0, Int(Date().timeIntervalSince1970 * 1000) - pressed)
        let answer = await client.call("/api/sign-out", .object(["refresh": .string(token), "everywhere": false, "ago": .number(Double(ago))]))
        switch answer {
        case .done: store.write("pending", nil)
        case .no(let refusal) where ["signed_out", "restored"].contains(refusal.code): store.write("pending", nil)
        default: break
        }
    }
}
