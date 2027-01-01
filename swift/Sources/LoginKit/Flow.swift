// The sign-in and sign-up form without its pixels: which step is shown and which call a press makes. It holds no rule.
import Foundation

public enum Side: String, Sendable { case signIn = "sign-in", signUp = "sign-up" }
public enum WayIn: String, Sendable { case password, mail }

public struct Way: Sendable, Equatable, Identifiable {
    public var id: String
    public var group: Int
}

public enum Step: Sendable, Equatable {
    /// The first screen: the list of ways and the field or fields of the chosen one.
    case form
    case closed
    /// A code went by mail. `why` says what it is for: "common_password", "provider", "reset", "confirm".
    case code(email: String, why: String?)
    case create(email: String)
    case whose(email: String)
    case earlierWay
    case newPassword(reset: Bool)
    case secondStep
    case keep
    /// Before a provider makes a new account: an email as a second way in.
    case addEmail(String)
    /// The way back with an authenticator app alone.
    case authenticator
    /// A link opened on this device belongs to another: its code is typed there.
    case showCode(String)
    case signedIn
}

/// The ways an app shows of those it was given. In an app from Apple's store Google and Facebook never stand without
/// Apple (rule 4.8), so hiding Apple hides them too.
public func shownIds(_ ids: [String], hidden: Set<String>) -> [String] {
    ids.filter { !hidden.contains($0) && !(hidden.contains("apple") && ($0 == "google" || $0 == "facebook")) }
}

/// What a button says while its call is under way. A press that only turns the screen keeps its words.
public func workingTitle(_ title: String) -> String {
    let local = ["Back to", "Cancel", "Choose another", "Use another address", "Use my authenticator app", "Forgot", "Can’t get in"]
    if local.contains(where: title.hasPrefix) { return title }
    let last = title.split(separator: " ").last.map(String.init) ?? ""
    if ["Google", "Apple", "Facebook"].contains(last) { return "Opening \(last)" }
    let words = [("Sign in", "Signing in"), ("Sign up", "Signing up"), ("Sign out", "Signing out"), ("Save", "Saving"), ("Change", "Saving"),
                 ("Set password", "Saving"), ("Send", "Sending"), ("Email me", "Sending"), ("Remove", "Removing"), ("Add", "Adding"),
                 ("Create", "Creating"), ("Confirm", "Checking"), ("Close", "Closing"), ("Turn on", "Turning on"), ("Turn the", "Saving"), ("Try again", "Trying"),
                 ("Open", "Opening"), ("Use a passkey", "Waiting for your device")]
    return words.first { title.hasPrefix($0.0) }?.1 ?? "One moment"
}

/// The passkey's own pane on the first screen: the device is asking, or no passkey got in and these words say so.
public enum PasskeyPane: Sendable, Equatable { case asking, ended(String) }

@MainActor public final class SignInFlow {
    public private(set) var side: Side = .signIn
    public var way: WayIn = .password
    /// Set while Passkey is the picked way: it stands where the fields did.
    public private(set) var passkeyPane: PasskeyPane?
    public private(set) var step: Step = .form { didSet { changed() } }
    public private(set) var ways: [Way] = []
    public private(set) var hints = Hints()
    public private(set) var company = ""
    /// The refusal to show, under its field where it has one.
    public private(set) var refusal: Answer.Refusal?
    /// What "Continue anyway" is about.
    public private(set) var warnings: [(field: String, say: String, use: String?, id: String, more: String?)] = []
    /// A sentence to show once, such as after signing in.
    public private(set) var notice: String?
    /// That another mail went out on "Send again", until the next press.
    public private(set) var sent: String?
    public private(set) var busy = false { didSet { changed() } }
    /// What the login said of a field that was left on the sign-up form (R-IN-4). It changes no button.
    private var left: [String: (say: String, taken: Bool)] = [:]
    /// The count of `edits` each field was last asked about at, so that the same text is not asked about twice.
    private var askedAt: [String: Int] = [:]
    /// Ways left out on this app: "password", "mail", "passkey", "google", "apple", "facebook" (`shownIds`). It hides what
    /// the user can pick; a step the login itself asks for, such as a mailed code to confirm an address, still comes.
    public var hidden: Set<String> = [] { didSet { settle(); changed() } }
    public var onChange: (() -> Void)?

    private let session: LoginSession
    private var signIn: String?
    /// What "Continue anyway" accepted, and about which field.
    private var accept: [(field: String, id: String)] = []
    /// How often each field was typed in: what the login says of an earlier text is dropped. The text itself is not kept,
    /// passwords and codes least of all (R-APP-6).
    private var edits: [String: Int] = [:]
    /// The fields typed in while the last call was under way: what it says of them is about text that is gone.
    private var stale: Set<String> = []
    private var purpose: String?
    private var typed = ""
    private var beforeShown: Step = .form
    /// Until when the mail of the code screen works: the app asks about its link until then.
    public private(set) var mailedUntil = Date.distantPast
    /// A mailed link is being taken in: the form's opening leaves what it shows alone.
    private var linking = false
    /// The form has been opened. Before that, a link may already have put it on a step.
    private var opened = false
    /// Counts "Back", the side switch and links that worked: a reply to a call made before the last of them is dropped.
    private var turn = 0
    /// The call of this turn that is under way: a second press waits for nothing and is not sent.
    private var sending: Int?
    /// Sent with a sign-up: where it came from, as the app knows it.
    public var source: [String: String] = [:]

    public init(_ session: LoginSession) { self.session = session }

    private func changed() { onChange?() }

    /// The Sign in / Sign up switch: on the first screen, also when it says that new accounts are closed.
    public var showsSides: Bool { step == .form || step == .closed }
    /// A warning waits for "Continue anyway", which sends the same password again. Otherwise the form's fields that hold
    /// a password or a code are emptied after every press (R-APP-6).
    /// The sign-up form keeps both as long as a press did not lead on, also when its refusal was already typed away.
    public var holdsPassword: Bool { !warnings.isEmpty || (side == .signUp && step == .form) }

    /// The sentence for under a field of the sign-up form, from when it was left.
    public func early(_ field: String) -> String? { side == .signUp && step == .form ? left[field]?.say : nil }

    /// The address on the sign-up form already has an account: the screen offers "Sign in" under it.
    public var addressTaken: Bool {
        side == .signUp && step == .form && (left["email"]?.taken == true || (refusal?.code == "taken" && refusal?.field == "email"))
    }

    /// A field of the sign-up form lost the cursor: the login is asked what "Create account" would say of it. Nothing on
    /// the screen waits for it, and no answer, or a limit, says nothing.
    public func leave(_ field: String, _ text: String) async {
        let value = field == "email" ? text.trimmingCharacters(in: .whitespaces) : text
        let edit = edits[field, default: 0]
        guard side == .signUp, step == .form, !value.isEmpty, field != "password" || way == .password, askedAt[field] != edit else { return }
        askedAt[field] = edit
        let asked = turn
        let answer = await session.client.call("/api/sign-up/check", .object([field: .string(value)]))
        // The field or the screen has moved on since.
        guard asked == turn, edit == edits[field, default: 0] else { return }
        switch answer {
        case .no(let no) where no.code == "taken" || no.code == "closed_signup" || (no.code == "invalid" && no.field == field): left[field] = (no.say, no.code == "taken")
        case .ask("accept", let body):
            guard let say = body["warnings"].list.first?["say"].text else { return }
            left[field] = (say, false)
        case .no: askedAt[field] = nil; return
        default: return
        }
        changed()
    }

    public func open(_ side: Side) async {
        self.side = side
        passkeyPane = nil
        await session.release()
        if !linking && (opened || step == .form) {
            clear()
            // The app was ended while the mail was read: on from the code.
            resume()
        }
        opened = true
        let answer = await run("/api/ways", ["side": .string(self.side.rawValue)], always: true)
        // A sign-out the login has not confirmed stays in sight.
        notice = await session.signedOutNotice
        changed()
        guard let answer, case .done(let done) = answer else { return }
        hints = Hints(done["hints"])
        company = done["brand"].text ?? ""
        ways = done["ways"].list.compactMap { w in w["id"].text.map { Way(id: $0, group: w["group"].integer ?? 1) } }
        settle()
        // A step already past the first screen stays.
        guard signIn == nil, step == .form || step == .closed else { return }
        step = Shows.after("/api/ways", answer).screen == "closed" && side == .signUp ? .closed : .form
    }

    /// What this app shows of the login's ways, whichever side: Google and Facebook only where the login offers Apple.
    public var offeredWays: [Way] {
        let apple = ways.contains { $0.id == "apple" }
        let ids = Set(shownIds(ways.map(\.id), hidden: hidden))
        return ways.filter { ids.contains($0.id) && (apple || ($0.id != "google" && $0.id != "facebook")) }
    }

    /// The ways of the side that shows. No passkey at sign-up, whatever the server lists: there is no account to hold one yet.
    public var shownWays: [Way] { offeredWays.filter { !(side == .signUp && $0.id == "passkey") } }

    /// Whether the first screen has fields: the password or the emailed code is shown.
    public var showsFields: Bool {
        if hidden.contains("password") && hidden.contains("mail") { return false }
        return ways.isEmpty || shownWays.contains { $0.id == "password" || $0.id == "mail" }
    }

    /// `hidden` has left nothing to press: the screen says so, so that the app's developer sees it.
    public var noWayIn: Bool { !hidden.isEmpty && !ways.isEmpty && shownWays.isEmpty }

    /// A hidden way is never the picked one.
    private func settle() {
        if way == .password && hidden.contains("password") { way = .mail }
        else if way == .mail && hidden.contains("mail") { way = .password }
    }

    /// The buttons a screen draws. On a narrow screen the form stands above them, so while it shows the password
    /// there is no button for the password.
    public func listedWays(narrow: Bool) -> [Way] {
        shownWays.filter { !(narrow && passkeyPane == nil && way == .password && $0.id == "password") }
    }

    /// Picks a way that has fields.
    public func pick(_ way: WayIn) {
        self.way = way
        passkeyPane = nil
        // What was said was about the way left behind.
        refusal = nil
        warnings = []
        changed()
    }

    /// Passkey on the first screen: picked like a way, and the same press asks the device. `sheet` is the system's own,
    /// and gives nil when it was closed or failed.
    public func signInWithPasskey(_ sheet: @MainActor (JSON) async -> JSON?) async {
        passkeyPane = .asking
        refusal = nil
        warnings = []
        changed()
        if let options = await passkeyOptions(), let credential = await sheet(options) { await passkey(credential) }
        // Another way was picked while the device was asking: that one stays.
        guard passkeyPane != nil else { return }
        if step == .form {
            passkeyPane = .ended(refusal?.say ?? "No passkey used.")
            refusal = nil
        } else {
            passkeyPane = nil
        }
        changed()
    }

    /// A field was typed in: what the login said about its earlier text goes, and with it what "Continue anyway" accepted.
    /// An emptied password or code keeps it, as the screens empty those themselves after a press. An emptied address, or
    /// password of the sign-up form, was emptied by the person: that form keeps its fields after a press.
    public func edited(_ field: String, _ text: String) {
        guard !text.isEmpty || field == "email" || (field == "password" && side == .signUp && step == .form) else { return }
        edits[field, default: 0] += 1
        drop(field)
    }

    /// Also for "Choose another".
    public func drop(_ field: String) {
        let had = warnings.contains { $0.field == field } || refusal?.field == field || left[field] != nil
        left[field] = nil
        accept.removeAll { $0.field == field }
        guard had else { return }
        warnings.removeAll { $0.field == field }
        if refusal?.field == field { refusal = nil }
        changed()
    }

    /// The telling of the login that a sign-in was given up, while it is on its way.
    private(set) var leaving: Task<Void, Never>?

    /// Gives up the sign-in under way, such as on "Back": its mail opens nothing from here on (R-MAIL-2).
    public func reset() {
        if let signed {
            let client = session.client
            leaving = Task { _ = await client.call("/api/sign-in/check", .object(["signIn": signed, "back": true])) }
        }
        forgetWaiting()
        clear()
    }

    /// Drops the saved step of this form's own sign-in. Another window of the app may have saved a newer one since: that
    /// one stays.
    private func forgetWaiting() {
        if session.waiting?.signIn == signIn { session.wait(nil) }
    }

    private func clear() {
        turn += 1
        sent = nil
        signIn = nil
        accept = []
        purpose = nil
        refusal = nil
        warnings = []
        left = [:]
        askedAt = [:]
        passkeyPane = nil
        step = .form
    }

    // MARK: the first screen

    public func submit(email: String, password: String) async {
        typed = email
        // The press judges these texts: leaving a field unchanged asks nothing more.
        for field in ["email", "password"] { askedAt[field] = edits[field, default: 0] }
        switch (side, way) {
        case (.signUp, .password):
            // Without a password the login signs up by an emailed code. An app that hid the emailed way must not make an
            // account that has no password either, so it asks for one.
            if password.isEmpty && hidden.contains("mail") {
                refusal = .init(code: "invalid", say: "Enter your password.", field: "password")
                changed()
                return
            }
            await send("/api/sign-up", [("email", .string(email)), ("password", password.isEmpty ? nil : .string(password)), ("accept", list(accept.map(\.id))), ("source", sourced)])
        case (.signUp, .mail):
            await send("/api/sign-in/code", [("email", .string(email)), ("purpose", "sign-up"), ("source", sourced)])
        case (.signIn, .password):
            await send("/api/sign-in/password", [("email", .string(email)), ("password", .string(password))])
        case (.signIn, .mail):
            await send("/api/sign-in/code", [("email", .string(email)), ("purpose", "sign-in")])
        }
    }

    public func continueAnyway(email: String, password: String) async {
        accept += warnings.map { (field: $0.field, id: $0.id) }
        if case .newPassword = step { await newPassword(password) }
        else if case .addEmail = step { await addEmail(email) }
        else { await submit(email: email, password: password) }
    }

    public func forgot(email: String) async {
        typed = email
        signIn = nil
        purpose = "reset"
        await send("/api/sign-in/code", [("email", .string(email)), ("purpose", "reset")])
    }

    // MARK: the steps after it

    public func enter(code: String) async {
        if purpose == "confirm" {
            await confirming("/api/account/confirm/code", .object(["code": .string(code)]))
            return
        }
        await send("/api/code", [("signIn", signed), ("code", .string(code))])
    }

    /// On "Check your mail" the link may be tapped in another browser: the login is asked whether it was (R-MAIL-2).
    public var listens: Bool {
        if case .code(_, let why) = step { return why != "confirm" && signIn != nil }
        return false
    }

    private var checking = false

    /// While the code screen shows and its mail works: asks at once, then after each pause. Run again on each return to
    /// the front and for each new mail (`mailedUntil`).
    public func listen(every seconds: Double = 3) async {
        while listens && !Task.isCancelled && Date() < mailedUntil {
            // A task of its own: the answer that leaves this screen cancels the loop, not the sign-in it brings.
            await Task { await check() }.value
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
        }
    }

    /// Asks once. Until there is an answer to act on, nothing on the screen changes: what is typed stays, and so does
    /// what the login said about it.
    public func check() async {
        guard listens, !busy, !checking, let signed else { return }
        checking = true
        defer { checking = false }
        let asked = turn
        let answer = await session.client.call("/api/sign-in/check", .object(["signIn": signed]))
        guard asked == turn, listens else { return }
        stale = []
        // A code sent or typed meanwhile gets an answer that is older than this one: it is dropped.
        if case .ask("wait", _) = answer {} else if case .no = answer {} else { turn += 1 }
        switch answer {
        case .ask("wait", _): return
        case .no(let no) where ["limit", "unreachable", "invalid"].contains(no.code): return
        case .no(let no) where no.code == "link_over":
            // A typed code under way has its own answer. Else this one is over, or what it led to was lost: start again.
            if busy { return }
            forgetWaiting()
            clear()
            refusal = no
            return
        case .no(let no): refusal = no
        default: refusal = nil; warnings = []
        }
        await finish(answer, "/api/sign-in/check")
    }

    public func resend() async {
        if purpose == "confirm" { await confirming("/api/account/confirm") }
        else { await send("/api/sign-in/code", [("signIn", signed)]) }
        guard case .code = step, refusal == nil, warnings.isEmpty else { return }
        sent = "Sent again. Only the newest mail works."
        changed()
    }

    /// A call of the confirmation step. Only the login's "done" leaves it.
    private func confirming(_ path: String, _ body: JSON = .object([:])) async {
        let answer = await run(path, body, inside: true)
        if case .done? = answer { await confirmed() }
        else if case .no(let no)? = answer, no.code == "signed_out" { reset(); refusal = no }
        changed()
    }

    private func confirmed() async {
        await session.refresh()
        await session.release()
        purpose = nil
        if await session.person != nil { step = .signedIn } else { reset() }
    }

    /// "Later" on the confirmation: the account is in already.
    public func later() async {
        await session.release()
        step = .signedIn
    }

    public func createAccount() async { await send("/api/sign-in/create", [("signIn", signed)]) }
    /// A second press may run after the first was answered: it is sent only while the step still asks.
    public func whose(mine: Bool) async {
        if case .whose = step {} else if step != .earlierWay || mine { return }
        await send("/api/sign-in/whose", [("signIn", signed), ("mine", .bool(mine))])
    }
    public func earlier(password: String) async { await send("/api/sign-in/password", [("signIn", signed), ("password", .string(password))]) }
    public func secondStep(code: String) async { await send("/api/sign-in/second-step", [("signIn", signed), ("code", .string(code))]) }
    public func keep(_ yes: Bool) async {
        await send("/api/sign-in/keep", [("signIn", signed), ("keep", .bool(yes))])
        if !yes { reset() }
    }
    public func newPassword(_ password: String?) async {
        await send("/api/sign-in/new-password", [("signIn", signed), ("password", password.map(JSON.string)), ("skip", password == nil ? true : nil), ("accept", list(accept.map(\.id)))])
    }
    public func addEmail(_ email: String?) async {
        typed = email ?? ""
        await send("/api/sign-in/email", [("signIn", signed), ("email", email.map(JSON.string)), ("skip", email == nil ? true : nil), ("accept", list(accept.map(\.id)))])
    }
    public func useAuthenticator() { refusal = nil; step = .authenticator }
    public func authenticatorBack(email: String, code: String) async {
        await send("/api/authenticator/sign-in", [("email", .string(email)), ("code", .string(code))])
    }

    /// A mailed link that opened the app: what stands after its `#`.
    public func open(link: URL) async {
        refusal = nil
        linking = true
        defer { linking = false }
        // The link may be what started the app.
        if signIn == nil && step == .form { resume() }
        busy = true
        let answer = await session.open(link: link, signIn: signIn)
        busy = false
        guard let answer else { return }
        // A link that was refused changes nothing that is under way; one of another device only shows its code.
        switch answer {
        case .no(let no): refusal = no
        case .ask("show_code", _): break
        default: turn += 1
        }
        if case .done(let done) = answer, !done["session"].exists, !done["proved"].exists {
            // It confirmed the address of the account that is in.
            await session.release()
            purpose = nil
            step = .signedIn
            return
        }
        await finish(answer, "/api/link")
    }

    /// Where "Back to …" goes from that code.
    public var shownCodeBack: String { if case .code = beforeShown { return "your code" }; return "sign in" }

    /// Back from the code of a link that was not this sign-in's: to the step it interrupted.
    public func leaveShownCode() {
        if case .code = beforeShown { step = beforeShown } else { reset() }
    }

    // MARK: passkeys and providers, whose sheets the screens show

    public func passkeyOptions() async -> JSON? {
        // Past the first screen it proves the sign-in under way, such as "it was me".
        let answer = await run("/api/passkey/options", .object([("signIn", step == .form ? nil : signed)]))
        guard case .done(let done)? = answer else { return nil }
        signIn = done["signIn"].text
        return done["options"]
    }
    public func passkey(_ credential: JSON) async { await send("/api/passkey/verify", [("signIn", signed), ("credential", credential)]) }

    /// Begins a provider sign-in. For the system's own sheet: the nonce. For the browser: the address to open.
    public func provider(_ name: String, challenge: String? = nil, returning: String? = nil) async -> (nonce: String?, url: URL?)? {
        var body: [(String, JSON?)] = [("provider", .string(name)), ("challenge", challenge.map(JSON.string)), ("return", returning.map(JSON.string))]
        body.append(("source", sourced))
        body.append(("signIn", step == .form ? nil : signed))
        let answer = await run("/api/provider/start", .object(body))
        guard case .done(let done)? = answer else { return nil }
        signIn = done["signIn"].text
        return (done["nonce"].text, done["url"].text.flatMap(URL.init(string:)))
    }
    public func providerToken(_ token: String, code: String?, name: String?) async {
        await send("/api/provider/token", [("signIn", signed), ("token", .string(token)), ("code", code.map(JSON.string)), ("name", name.map(JSON.string))])
    }
    public func providerReturn(code: String, verifier: String) async {
        await send("/api/provider/return", [("signIn", signed), ("code", .string(code)), ("verifier", .string(verifier))])
    }

    // MARK: what an answer does

    private var signed: JSON? { signIn.map(JSON.string) }
    private var sourced: JSON? { source.isEmpty ? nil : .object(source.mapValues(JSON.string)) }
    private func list(_ items: [String]) -> JSON? { items.isEmpty ? nil : .array(items.map(JSON.string)) }

    /// nil: the user has moved on since the call was made, so its reply changes nothing. `always`: a reply that is no
    /// step of the sign-in, such as the list of ways.
    private func run(_ path: String, _ body: JSON, inside: Bool = false, always: Bool = false) async -> Answer? {
        let asked = turn
        let before = edits
        refusal = nil
        warnings = []
        notice = nil
        sent = nil
        busy = true
        defer { busy = false }
        // Signed in already: a proof inside the account goes with its session.
        let answer: Answer
        let signedInAlready = await session.person != nil
        if inside || (signedInAlready && signIn != nil) { answer = await session.call(path, body) }
        else { answer = await session.client.call(path, body) }
        // The login is in reach again: a sign-out still waiting goes now.
        if answer != LoginClient.unreachable { await session.sendPending() }
        guard always || asked == turn else { return nil }
        stale = Set(edits.filter { before[$0.key] != $0.value }.keys)
        // Also over what a refused link said meanwhile.
        if case .no(let no) = answer { refusal = stale.contains(no.field ?? "") ? nil : no } else if !always { refusal = nil }
        return answer
    }

    private func send(_ path: String, _ body: [(String, JSON?)]) async {
        let mine = turn
        guard sending != mine else { return }
        sending = mine
        defer { if sending == mine { sending = nil } }
        guard let answer = await run(path, .object(body)) else { return }
        await finish(answer, path)
    }

    private func finish(_ answer: Answer, _ path: String) async {
        switch answer {
        case .done(let done):
            if done["session"].exists { await signedIn(done["session"]) }
            else if done["proved"].exists { step = .signedIn }
        case .ask(let ask, let body):
            if let next = body["signIn"].text { signIn = next }
            switch ask {
            case "accept":
                warnings = body["warnings"].list.map {
                    ($0["field"].text ?? "email", $0["say"].text ?? "", $0["use"].text, $0["id"].text ?? "", $0["more"].text)
                }.filter { !stale.contains($0.field) }
            case "code":
                let why = body["why"].text ?? (purpose == "reset" || purpose == "confirm" ? purpose : nil)
                step = .code(email: body["email"].text ?? typed, why: why)
                // The mail works this long, a new password's longer.
                mailedUntil = Date().addingTimeInterval(why == "reset" ? 30 * 60 : 10 * 60)
            case "create": step = .create(email: typed)
            case "whose": step = .whose(email: typed)
            case "earlier_way": step = .earlierWay
            case "new_password": step = .newPassword(reset: purpose == "reset")
            case "second_step": step = .secondStep
            case "keep": step = .keep
            case "email": step = .addEmail(body["email"].text ?? "")
            case "show_code":
                if case .showCode = step {} else { beforeShown = step }
                step = .showCode(body["code"].text ?? "")
            default: break
            }
            if ask == "code", case .code(let email, let why) = step { keepWaiting(email, why) }
        case .no(let no):
            // The sign-in is over: back to the start, with the sentence. A spent link does not say that of the sign-in.
            if path != "/api/link", no.code == "link_over", no.field == nil, step != .form { reset(); refusal = no }
        }
        // Past the code, there is nothing left to come back to.
        switch step {
        case .form, .closed, .code, .showCode: break
        default: forgetWaiting()
        }
        changed()
    }

    /// The confirmation of a new account is not kept: that account is in already.
    private func keepWaiting(_ email: String, _ why: String?) {
        guard let signIn, why != "confirm" else { return forgetWaiting() }
        // Sent again, the mail does not make the sign-in live longer.
        let kept = session.waiting
        let until = kept?.signIn == signIn ? kept?.until : nil
        session.wait(Waiting(signIn: signIn, email: email, why: why, purpose: purpose, side: side.rawValue, way: way.rawValue,
                             until: until ?? Date().addingTimeInterval(30 * 60), mail: mailedUntil))
    }

    private func resume() {
        guard let kept = session.waiting else { return }
        signIn = kept.signIn
        typed = kept.email
        purpose = kept.purpose
        side = Side(rawValue: kept.side) ?? side
        way = WayIn(rawValue: kept.way) ?? way
        step = .code(email: kept.email, why: kept.why)
        mailedUntil = kept.mail ?? kept.until
    }

    private func signedIn(_ answer: JSON) async {
        let confirm = answer["offer"].text == "confirm_email"
        // Came in by mail or by the app alone: what the web pages say then is said here too (R-IN-2, R-BACK-3).
        let offer: String? = switch answer["offer"].text {
        case "second_step_off": "You came in by email. Turn the second step off, or set the app up again."
        case "new_password": answer["way"].text == "authenticator" ? "You came in with your authenticator app. Choose a new password."
            : answer["said"].text ?? "Choose a new password in your account."
        default: nil
        }
        // Before the app is told of the person, so that it finds the offer there.
        await session.offer(offer)
        guard await session.adopt(answer, waiting: confirm) else {
            reset()
            refusal = .init(code: "not_saved", say: "This device couldn’t save your sign-in. Try again.")
            return
        }
        signIn = nil
        accept = []
        notice = offer ?? answer["said"].text
        if confirm {
            purpose = "confirm"
            step = .code(email: answer["email_unconfirmed"].text ?? typed, why: "confirm")
        } else {
            step = .signedIn
        }
    }
}
