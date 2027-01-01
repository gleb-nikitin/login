// Who is signed in on this device: the tokens, one refresh at a time, and a sign-out that does not stop halfway.
import Foundation

public struct Person: Sendable, Equatable, Codable {
    public var user: String
    public var session: String
    public var name: String?
    /// The address, only once its owner has confirmed it.
    public var email: String?
    public var emailUnconfirmed: String?
    /// Whether the login has answered for this sign-in since the app started. Until then this is what the device
    /// remembers, and the sign-in may have been ended elsewhere: show nothing of the person.
    public var checked = false

    private enum CodingKeys: String, CodingKey { case user, session, name, email, emailUnconfirmed }
}

/// A sign-in that waits for the code in a mail: enough to show that step again after the system ended the app. Never a
/// password, never the code.
struct Waiting: Codable, Equatable {
    var signIn: String
    var email: String
    var why: String?
    var purpose: String?
    var side: String
    var way: String
    /// When the login forgets the sign-in: 30 minutes after it began.
    var until: Date
    /// Until when its mail works. An app of an earlier release kept none.
    var mail: Date? = nil
}

public actor LoginSession {
    public let client: LoginClient
    private let store: SecureStore
    private var access: String?
    private var accessUntil: Date = .distantPast
    private var refreshing: Task<Bool, Never>?
    /// Told when a sign-in appears or ends, such as when another device signed this one out.
    private var listeners: [@Sendable (Person?) -> Void] = []
    private var linked: [@Sendable () async -> Void] = []
    private var checked = false
    /// The sentence of the last sign-out, also here: a key store that loses the write must not lose the warning.
    private var left: String?

    public init(_ client: LoginClient, store: SecureStore) {
        self.client = client
        self.store = store
    }

    /// A new account is in at once, but the app is not told while the form still waits for its code.
    private var held = false

    /// What the login offered on this sign-in, as a sentence for the account screen or the app's own. nil once done.
    public private(set) var offered: String?
    func offer(_ sentence: String?) { offered = sentence }

    /// The sentences of a sign-out the login has not confirmed (R-SES-7).
    static let thisAppFollows = "Signed out of this app only. The other apps follow when we are connected again."
    static let thisAppOnly = "Signed out of this app only."
    static let notEverywhere = "Other devices are NOT signed out. Sign in and try again."

    /// Told now, and whenever a sign-in appears, changes or ends. What was kept from last time is checked with the login.
    public func onChange(_ listener: @escaping @Sendable (Person?) -> Void) {
        listeners.append(listener)
        let now = held ? nil : person
        listener(now)
        Task { if now != nil { await self.refresh() } else { await self.sendPending() } }
    }

    public var person: Person? {
        guard let text = store.read("person") else { return nil }
        var who = try? JSONDecoder().decode(Person.self, from: Data(text.utf8))
        who?.checked = checked
        return who
    }

    /// What the sign-in form says about the last sign-out, until somebody signs in.
    public var signedOutNotice: String? { left ?? store.read("left") }

    /// Kept in the key store, as the sign-in's secret is in it. Gone once it is over or somebody is in.
    nonisolated var waiting: Waiting? {
        guard let text = store.read("waiting") else { return nil }
        if let kept = try? JSONDecoder().decode(Waiting.self, from: Data(text.utf8)), kept.until > Date(), store.read("person") == nil { return kept }
        store.write("waiting", nil)
        return nil
    }
    nonisolated func wait(_ step: Waiting?) {
        store.write("waiting", step.flatMap { try? JSONEncoder().encode($0) }.flatMap { String(data: $0, encoding: .utf8) })
    }

    /// Told after a mailed link changed the account, so that a screen which shows it can load it again.
    func onLinked(_ again: @escaping @Sendable () async -> Void) { linked.append(again) }

    private func announce() {
        let now = person
        if held && now != nil { return }
        for listener in listeners { listener(now) }
    }

    /// The form left its waiting step: the app is told who is signed in.
    public func release() {
        guard held else { return }
        held = false
        announce()
    }

    private func keep(_ who: Person) -> Bool {
        guard let data = try? JSONEncoder().encode(who), let text = String(data: data, encoding: .utf8) else { return false }
        store.write("person", text)
        return store.read("person") == text
    }

    /// Keeps the session an answer carries. The new refresh token is stored before anything uses it; where the device
    /// can't keep it, nobody is signed in and the session is ended again.
    @discardableResult public func adopt(_ session: JSON, waiting: Bool = false) async -> Bool {
        guard let user = session["user"].text, let id = session["session"].text, let refresh = session["refresh"].text else { return false }
        held = held || waiting
        store.write("refresh", refresh)
        let who = Person(user: user, session: id, name: session["name"].text, email: session["email"].text, emailUnconfirmed: session["email_unconfirmed"].text)
        guard store.read("refresh") == refresh, keep(who) else {
            forget()
            _ = await client.call("/api/sign-out", .object(["refresh": .string(refresh), "everywhere": false]))
            return false
        }
        store.write("left", nil)
        wait(nil)
        left = nil
        checked = true
        access = session["access"].text
        accessUntil = Date(timeIntervalSince1970: Double(session["accessUntil"].integer ?? 0) / 1000)
        announce()
        return true
    }

    /// The account as the login just answered it: its name and address are the ones to show.
    public func learned(_ account: JSON) {
        guard var who = person, account["user"].text == who.user else { return }
        let before = who
        who.name = account["name"].text
        who.email = account["email"].text
        who.emailUnconfirmed = account["email_unconfirmed"].text
        if who != before && keep(who) { announce() }
    }

    public func forget() {
        held = false
        checked = false
        offered = nil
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
            return await adopt(done["session"])
        case .no(let refusal) where ["signed_out", "restored", "blocked"].contains(refusal.code):
            // After a restore the user has something to redo: the form says so (R-RST-2). Kept before the app is told.
            if refusal.code == "restored" {
                store.write("left", refusal.say)
                left = refusal.say
            }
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

    /// A mailed link that opened the app: what stands after its `#`. A link that confirms an address does so only with the
    /// session that asked for it, so that session goes along.
    public func open(link: URL, signIn: String? = nil) async -> Answer? {
        guard let token = link.fragment, !token.isEmpty else { return nil }
        let body = JSON.object([("token", .string(token)), ("signIn", signIn.map(JSON.string))])
        if person == nil { return await client.call("/api/link", body) }
        let answer = await call("/api/link", body)
        // Confirmed or changed: ask who this is now.
        if case .done(let done) = answer, !done["session"].exists, !done["proved"].exists {
            await refresh()
            for again in linked { await again() }
        }
        return answer
    }

    /// The same for a screen that only has a sentence to show, such as the app's own while somebody is signed in.
    public func said(link: URL) async -> String? {
        switch await open(link: link) {
        case nil: return nil
        case .done: return "Your email is confirmed."
        case .ask(let ask, let body): return ask == "show_code" ? "Type this code where you started: \(body["code"].text ?? "")" : nil
        case .no(let refusal): return refusal.say
        }
    }

    /// Returns a sentence for the user unless the login confirmed the sign-out.
    public func signOut(everywhere: Bool = false) async -> String? {
        _ = await refreshing?.value
        var say: String? = everywhere ? Self.notEverywhere : Self.thisAppOnly
        if let token = store.read("refresh") {
            switch await client.call("/api/sign-out", .object(["refresh": .string(token), "everywhere": .bool(everywhere)])) {
            case .done: say = nil
            case .no(let refusal) where !everywhere && ["signed_out", "restored"].contains(refusal.code): say = nil
            // "Everywhere" is never sent later: the user is told instead.
            default:
                if !everywhere {
                    let pending = "\(Int(Date().timeIntervalSince1970 * 1000)) \(token)"
                    store.write("pending", pending)
                    if store.read("pending") == pending { say = Self.thisAppFollows }
                }
            }
        }
        // Kept before the app is told, so that the form which follows can show it.
        store.write("left", say)
        left = say
        forget()
        return say
    }

    /// A sign-out the login has not confirmed yet; sent again until it is.
    public func sendPending() async {
        guard let pending = store.read("pending") else { return }
        let parts = pending.split(separator: " ", maxSplits: 1)
        guard parts.count == 2, let pressed = Int(parts[0]) else { return }
        let token = String(parts[1]), ago = max(0, Int(Date().timeIntervalSince1970 * 1000) - pressed)
        let answer = await client.call("/api/sign-out", .object(["refresh": .string(token), "everywhere": false, "ago": .number(Double(ago))]))
        switch answer {
        case .done: break
        case .no(let refusal) where ["signed_out", "restored"].contains(refusal.code): break
        default: return
        }
        guard store.read("pending") == pending else { return }
        store.write("pending", nil)
        if store.read("left") == Self.thisAppFollows { store.write("left", nil) }
        if left == Self.thisAppFollows { left = nil }
    }
}
