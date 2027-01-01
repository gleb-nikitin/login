// What the account screen shows and does. A change that needs a fresh proof asks for one and is made after it.
import Foundation

public struct AccountInfo: Sendable, Equatable {
    public struct Item: Sendable, Equatable, Identifiable {
        public var id: String
        public var label: String
        public var current = false
    }
    public var name = ""
    public var email: String?
    public var emailUnconfirmed: String?
    public var hasPassword = false
    public var passkeys: [Item] = []
    public var authenticatorOn = false
    public var secondStep = false
    public var providers: [String] = []
    public var devices: [Item] = []
    public var events: [String] = []
    /// A sentence when the account has one way in only.
    public var onlyWay: String?
    /// What "Secure my account" does has changed since it was read, so the press did nothing.
    public var changed = false

    public init(_ a: JSON) {
        name = a["name"].text ?? ""
        email = a["email"].text
        emailUnconfirmed = a["email_unconfirmed"].text
        hasPassword = a["password"].flag
        passkeys = a["passkeys"].list.compactMap { p in p["id"].text.map { Item(id: $0, label: p["label"].text ?? "Passkey") } }
        authenticatorOn = a["authenticator"]["on"].flag
        secondStep = a["authenticator"]["second_step"].flag
        providers = a["providers"].list.compactMap { $0["provider"].text }
        devices = a["devices"].list.compactMap { d in d["session"].text.map { Item(id: $0, label: d["label"].text ?? "", current: d["current"].flag) } }
        events = a["activity"].list.compactMap { $0["text"].text }
        onlyWay = a["only_way"].text
    }

    /// Without a confirmed address the password may be the only way in, so "Secure my account" leaves it (R-ACC-4).
    public var keepsPassword: Bool { hasPassword && email == nil }
    /// To show on the screen itself after such a press.
    public var changedSays: String? { changed ? "Your account has changed, so nothing was done. Press again to see what happens now." : nil }
    /// What the question before "Secure my account" says.
    public var secureSays: String {
        let start = "Signs out every other browser, device and app at once"
        if keepsPassword { return start + ". Your password keeps working, because your email address is not confirmed: set a new one right after. You stay signed in here." }
        return start + " and switches your password off. You stay signed in here."
    }
}

@MainActor public final class AccountModel {
    public let session: LoginSession
    public private(set) var account: AccountInfo?
    public private(set) var refusal: Answer.Refusal?
    public private(set) var warnings: [(field: String, say: String)] = []
    /// A fresh proof is asked for: the sign-in under way and the ways this account has. The change waits.
    public private(set) var proof: (signIn: String, ways: [String])?
    /// A code went to the address: the next thing typed confirms it.
    public private(set) var awaiting: Awaited? { didSet { if awaiting != .newEmail { undo = nil } } }
    /// While a new address waits for its code: whether the change can be undone from the old one (R-ACC-2).
    public private(set) var undo: Bool?
    public var undoSays: String? {
        undo.map { $0 ? "The old address will get an “Undo this change” link, good for 7 days." : "The old address will only get a notice. There is no undo." }
    }
    /// What the login offered when they signed in, until it is done.
    public private(set) var offered: String?
    public private(set) var authenticator: (secret: String, uri: String, qr: String)?
    public private(set) var closedUntil: Date?
    public private(set) var busy = false { didSet { onChange?() } }
    public var onChange: (() -> Void)?
    private var waiting: (@MainActor () async -> Void)?
    /// How often each field was typed in: what is said of an earlier text is dropped. The text itself is not kept (R-APP-6).
    private var edits: [String: Int] = [:]
    /// Whether the field was typed in since `before`.
    private func typed(_ field: String?, since before: [String: Int]) -> Bool { field.map { edits[$0] != before[$0] } ?? false }
    /// What the proof asks on top: "second_step" for the authenticator app's code, "code" for a mailed one.
    public private(set) var proofAsks: String?
    /// A sentence about what the login just did, where what was pressed is gone from the screen.
    public private(set) var said: String?
    /// The part of the screen the last press came from, so that its answer stands there: "name", "email", "confirm",
    /// "password", "passkey", "passkey:<id>", "passkeys", "provider:<name>", "providers", "app", "devices:<id>",
    /// "devices", "close".
    public private(set) var at = ""
    /// The password was set and nothing has been typed since: its button says so.
    public private(set) var passwordSaved = false
    /// The new address that waits for its code.
    public private(set) var sentTo = ""
    /// Whether the last press was carried out: nothing refused it, and nothing is asked first.
    public var carried: Bool { refusal == nil && proof == nil && warnings.isEmpty && sendSays == nil && codeSays == nil }
    /// Why the confirmation mail was not sent, and why an emailed code was not taken: each stands where it was asked,
    /// whichever part of the account is open, until the next press.
    public private(set) var sendSays: String?
    public private(set) var codeSays: String?
    /// What the last press said goes when the screen turns to another part of the account.
    public func clearSaid() {
        said = nil
        at = ""
        passwordSaved = false
        refusal = nil
        warnings = []
        onChange?()
    }
    /// A field was typed in: what was said about its earlier text goes. An emptied field keeps it, as the screen empties
    /// passwords and codes itself.
    public func edited(_ field: String, _ text: String) {
        // The screen never empties the address itself: emptied, it was the person.
        guard !text.isEmpty || field == "email" else { return }
        edits[field, default: 0] += 1
        if field == "password" && passwordSaved {
            passwordSaved = false
            onChange?()
        }
        let code = field == "code" && (codeSays != nil || refusal?.field == "code")
        guard code || warnings.contains(where: { $0.field == field }) || refusal?.field == field else { return }
        warnings.removeAll { $0.field == field }
        if refusal?.field == field { refusal = nil }
        if field == "code" { codeSays = nil }
        onChange?()
    }
    /// "Cancel" while an authenticator app is set up. The one that is on stays as it is: the login turns to a new one only
    /// after its first right code.
    public func cancelAuthenticator() {
        authenticator = nil
        refusal = nil
        onChange?()
    }
    /// A warning waits for "Continue anyway"; otherwise the password field is emptied after the press (R-APP-6).
    public var holdsPassword: Bool { warnings.contains { $0.field == "password" } }

    public enum Awaited: Sendable { case confirm, newEmail }

    public init(_ session: LoginSession) { self.session = session }

    private var follows = false
    public func load() async {
        if !follows {
            follows = true
            await session.onLinked { [weak self] in await self?.reload() }
        }
        offered = await session.offered
        await run("/api/account")
    }
    /// A mailed link confirmed or changed the address while the screen was up.
    private func reload() async {
        awaiting = nil
        await load()
    }
    public func rename(_ name: String) async { await run("/api/account/name", ["name": .string(name)], at: "name", then: { await self.reread() }) }
    /// Reads the account again after a change, keeping where the press came from.
    private func reread() async {
        let from = at
        await load()
        at = from
    }
    /// Reads the account again and says, where it was pressed, what the press did.
    private func told(_ say: String, at place: String) async {
        await load()
        at = place
        said = say
        onChange?()
    }
    public func confirmEmail() async {
        await run("/api/account/confirm", at: "confirm", then: {
            if case .ask = self.last { self.awaiting = .confirm } else { await self.told("Your email is confirmed.", at: "confirm") }
        })
        if let no = refusal { sendSays = no.say; onChange?() }
    }
    public func changeEmail(_ email: String, accept: [String] = []) async {
        await run("/api/account/email", .object([("email", .string(email)), ("accept", accept.isEmpty ? nil : .array(accept.map(JSON.string)))]), at: "email", asking: { await self.changeEmail(email, accept: accept) }, then: {
            if case .ask(_, let body) = self.last {
                self.awaiting = .newEmail
                self.sentTo = email
                self.undo = body["undo"].flag
            } else { await self.reread() }
        })
    }
    /// "Send again" for the new address that waits. Whether the mail went.
    public func sendAgain() async -> Bool {
        await changeEmail(sentTo, accept: ["doubtful_email"])
        return awaiting == .newEmail && carried
    }
    public func enter(code: String) async {
        let path = awaiting == .newEmail ? "/api/account/email/code" : "/api/account/confirm/code"
        // A new address shows on "Email saved"; a confirmed one is said, its button being gone.
        let changes = awaiting == .newEmail
        await run(path, ["code": .string(code)], at: changes ? "email" : "confirm", then: {
            self.awaiting = nil
            if changes { await self.reread() } else { await self.told("Your email is confirmed.", at: "confirm") }
        })
        if awaiting != nil, let no = refusal { codeSays = no.say; onChange?() }
    }
    public func setPassword(_ password: String, accept: [String] = []) async {
        await run("/api/account/password", .object([("password", .string(password)), ("accept", accept.isEmpty ? nil : .array(accept.map(JSON.string)))]),
                  at: "password", asking: { await self.setPassword(password, accept: accept) }, then: { await self.done(); self.passwordSaved = true })
    }
    /// A change that is what was offered: nothing more to offer.
    private func done(_ say: String? = nil) async {
        if case .done = last { await session.offer(nil) }
        await reread()
        said = say
        onChange?()
    }
    public func removePasskey(_ id: String) async { await run("/api/account/passkey/remove", ["id": .string(id)], at: "passkey:\(id)", asking: { await self.removePasskey(id) }, then: { await self.told("The passkey is removed.", at: "passkeys") }) }
    public func startAuthenticator() async { await run("/api/account/authenticator/start", at: "app:start", asking: { await self.startAuthenticator() }) }
    public func confirmAuthenticator(_ code: String) async {
        await run("/api/account/authenticator/confirm", ["code": .string(code)], at: "app:confirm", asking: { await self.confirmAuthenticator(code) }, then: { self.authenticator = nil; await self.done("The authenticator app is on.") })
    }
    public func secondStep(_ on: Bool) async { await run("/api/account/authenticator/second-step", ["on": .bool(on)], at: "app:second-step", asking: { await self.secondStep(on) }, then: { await self.done() }) }
    public func removeAuthenticator() async { await run("/api/account/authenticator/remove", at: "app:remove", asking: { await self.removeAuthenticator() }, then: { await self.told("The app is removed.", at: "app") }) }
    public func removeProvider(_ name: String) async { await run("/api/account/provider/remove", ["provider": .string(name)], at: "provider:\(name)", asking: { await self.removeProvider(name) }, then: { await self.told("Removed.", at: "providers") }) }
    public func endDevice(_ id: String) async { await run("/api/account/devices/end", ["session": .string(id)], at: "devices:\(id)", asking: { await self.endDevice(id) }, then: { await self.told("Signed out on that device.", at: "devices") }) }
    /// `keeps` is `keepsPassword` as the screen showed it when pressed, never read again from the model: the account may
    /// be loaded anew before this runs. It goes with every retry, and the login does nothing if it no longer holds.
    public func secure(keeps: Bool) async {
        await run("/api/account/secure", ["password": keeps ? "stays" : "goes"], asking: { await self.secure(keeps: keeps) }, then: {
            guard case .done = self.last else { return }
            self.said = keeps
                ? "Everything else is signed out. Your old password still works: set a new one now."
                : "Everything else is signed out. Set a new password, then check your ways in."
        })
        guard case .no(let no) = last, no.code == "refused", no.field == "password" else { return }
        await load()
        guard case .done = last else { return }
        account?.changed = true
        onChange?()
    }
    public static let closeSays = "You’re signed out everywhere at once. It is deleted after 7 days.\nSign in before then to keep it."
    public func close() async { await run("/api/account/close", at: "close", asking: { await self.close() }) }

    /// The options a new passkey is made with, or nil while a fresh proof is asked for.
    public func passkeyOptions() async -> JSON? {
        var options: JSON?
        await run("/api/account/passkey/options", at: "passkey", asking: {})
        if case .done(let done) = last { options = done["options"] }
        return options
    }
    /// The system's sheet was closed or failed: the press is answered all the same.
    public func noPasskey() {
        at = "passkey"
        said = nil
        refusal = .init(code: "refused", say: "No passkey used.")
        onChange?()
    }
    public func addPasskey(_ credential: JSON, label: String) async {
        await run("/api/account/passkey/add", ["credential": credential, "label": .string(label)], at: "passkey", then: { await self.reread() })
    }

    /// Begins connecting a provider: the address for the browser, or the nonce for the system's sheet.
    public func connect(_ provider: String, challenge: String?, returning: String?) async -> (signIn: String, nonce: String?, url: URL?)? {
        await run("/api/account/provider/connect", .object([("provider", .string(provider)), ("challenge", challenge.map(JSON.string)), ("return", returning.map(JSON.string))]),
                  at: "provider:\(provider)", asking: { })
        guard case .done(let done) = last, let signIn = done["signIn"].text else { return nil }
        return (signIn, done["nonce"].text, done["url"].text.flatMap(URL.init(string:)))
    }
    public func connected(_ path: String, _ body: JSON) async { await run(path, body, at: at, then: { await self.told("Connected.", at: "providers") }) }
    /// The address that opens one of the company's web apps signed in, once and within a minute; else why not.
    public func webPass(_ app: String) async -> (url: URL?, say: String?) {
        switch await session.call("/api/web/pass", .object(["app": .string(app)])) {
        case .done(let done): return (done["url"].text.flatMap(URL.init(string:)), nil)
        case .no(let no): return (nil, no.say)
        case .ask: return (nil, "Something went wrong. Try again.")
        }
    }

    /// Sets a proof under way apart from the change that waits for it.
    public func cancelProof() { proof = nil; proofAsks = nil; waiting = nil; onChange?() }

    /// The proof's sign-in: password, mailed code, passkey or provider, and the app's code where the login asks for it;
    /// then the change that waited is made.
    public func prove(_ path: String, _ body: JSON) async -> Answer {
        guard let proof else { return LoginClient.unreachable }
        let before = edits
        var full: [String: JSON] = ["signIn": .string(proof.signIn)]
        if case .object(let o) = body { full.merge(o) { $1 } }
        let answer = await session.call(path, .object(full))
        refusal = nil
        if case .no(let no) = answer, !typed(no.field, since: before) { refusal = no }
        if case .ask(let ask, _) = answer, ask == "second_step" || ask == "code" { proofAsks = ask }
        // This proof is over: nothing more can be typed into it.
        if case .no(let no) = answer, no.code == "link_over", no.field == nil { cancelProof(); refusal = no }
        if case .done(let done) = answer, done["proved"].exists {
            self.proof = nil
            proofAsks = nil
            let change = waiting
            waiting = nil
            await change?()
        }
        onChange?()
        return answer
    }

    private var last: Answer = .done([:])

    private func run(_ path: String, _ body: JSON = [:], at place: String = "", asking: (@MainActor () async -> Void)? = nil, then: @MainActor () async -> Void = {}) async {
        at = place
        if place == "password" { passwordSaved = false }
        refusal = nil
        sendSays = nil
        codeSays = nil
        warnings = []
        said = nil
        let before = edits
        busy = true
        let answer = await session.call(path, body)
        busy = false
        last = answer
        switch answer {
        case .done(let done):
            if done["account"].exists { account = AccountInfo(done["account"]); await session.learned(done["account"]) }
            if done["qr"].exists { authenticator = (done["secret"].text ?? "", done["uri"].text ?? "", done["qr"].text ?? "") }
            if let at = done["deleteAt"].integer { closedUntil = Date(timeIntervalSince1970: Double(at) / 1000); await session.forget() }
            if done["session"].exists, !(await session.adopt(done["session"])) {
                refusal = .init(code: "not_saved", say: "This device couldn’t save your sign-in. Sign in again.")
            }
            await then()
        case .ask(let ask, let body):
            if ask == "fresh_proof" {
                waiting = asking
                await begin()
            } else if ask == "accept" {
                warnings = body["warnings"].list.map { ($0["field"].text ?? "", $0["say"].text ?? "") }
                    .filter { !typed($0.field, since: before) }
            } else if ask == "code" {
                await then()
            }
        case .no(let no):
            refusal = typed(no.field, since: before) ? nil : no
        }
        onChange?()
    }

    private func begin() async {
        let answer = await session.call("/api/account/prove")
        guard case .done(let done) = answer, let signIn = done["signIn"].text else {
            // Said, and the change is dropped with what was typed for it (R-APP-6).
            if case .no(let no) = answer { refusal = no }
            else if case .no(let no) = LoginClient.unreachable { refusal = no }
            waiting = nil
            return
        }
        proofAsks = nil
        proof = (signIn, done["ways"].list.compactMap { $0["id"].text })
    }
}
