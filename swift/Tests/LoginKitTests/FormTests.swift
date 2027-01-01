// What the screens are told, against a login played by the test: nothing is shown as saved, confirmed or signed out
// unless the login said so. Needs no server.
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import LoginKit

/// Answers by path. `away` makes every call fail as a lost connection does.
private final class Played: @unchecked Sendable {
    private let lock = NSLock()
    private var answers: [String: JSON] = [:]
    private var made: [(path: String, access: String?, body: JSON)] = []
    private var lost = false
    private var down: Set<String> = []
    private var rules: [String: (JSON) -> JSON] = [:]

    /// An answer made when the call arrives.
    func when(_ path: String, _ make: @escaping (JSON) -> JSON) { lock.withLock { rules[path] = make } }

    /// This path alone gets no answer.
    func lose(_ path: String) { lock.withLock { _ = down.insert(path) } }
    func on(_ path: String, _ answer: JSON) { lock.withLock { answers[path] = answer } }
    var away: Bool { get { lock.withLock { lost } } set { lock.withLock { lost = newValue } } }
    func calls(_ path: String) -> [(path: String, access: String?, body: JSON)] { lock.withLock { made.filter { $0.path == path } } }

    func answer(_ request: URLRequest) throws -> (Data, URLResponse) {
        let path = request.url!.path
        let body = (try? JSONDecoder().decode(JSON.self, from: request.httpBody ?? Data())) ?? .null
        let access = request.value(forHTTPHeaderField: "authorization")
        // The rule runs outside the lock: it may let another call arrive.
        let taken: (rule: ((JSON) -> JSON)?, fixed: JSON)? = lock.withLock {
            if lost || down.contains(path) { return nil }
            made.append((path, access, body))
            return (rules[path], answers[path] ?? .object(["done": .object([:])]))
        }
        guard let taken else { throw URLError(.cannotConnectToHost) }
        let found = taken.rule?(body) ?? taken.fixed
        return (try JSONEncoder().encode(found), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
}

/// A key store that loses what is written under one name, without saying so.
private final class Lossy: SecureStore, @unchecked Sendable {
    private let kept = MemoryStore()
    let loses: String
    init(_ loses: String) { self.loses = loses }
    func read(_ name: String) -> String? { kept.read(name) }
    func write(_ name: String, _ value: String?) { if name != loses || value == nil { kept.write(name, value) } }
}

/// What the app's listener was told, in order.
private final class Told: @unchecked Sendable {
    private let lock = NSLock()
    private var all: [Person?] = []
    func add(_ person: Person?) { lock.withLock { all.append(person) } }
    var last: Person? { lock.withLock { all.last ?? nil } }
    var everSignedIn: Bool { lock.withLock { all.contains { $0 != nil } } }
}

private func session(_ login: Played, _ store: SecureStore) -> LoginSession {
    let configuration = LoginConfiguration(address: URL(string: "http://127.0.0.1:1")!, app: "iphone")
    return LoginSession(LoginClient(configuration, store: store, transport: { try login.answer($0) }), store: store)
}

private func signedIn(offer: String? = nil, confirmed: Bool = true) -> JSON {
    var one: [String: JSON] = ["user": "usr_1", "session": "ses_1", "refresh": "ses_1.a", "access": "acc",
                               "accessUntil": .number((Date().timeIntervalSince1970 + 900) * 1000)]
    one[confirmed ? "email" : "email_unconfirmed"] = "rita@company.example"
    if let offer { one["offer"] = .string(offer) }
    return .object(["done": .object(["session": .object(one)])])
}

private func account(email: String? = "rita@company.example", unconfirmed: String? = nil, password: Bool = true) -> JSON {
    var one: [String: JSON] = ["user": "usr_1", "password": .bool(password),
                               "activity": .array([.object(["at": .number(1), "text": "Signed in"]), .object(["at": .number(2), "text": "Password set"])])]
    if let email { one["email"] = .string(email) }
    if let unconfirmed { one["email_unconfirmed"] = .string(unconfirmed) }
    return .object(["done": .object(["account": .object(one)])])
}

/// The login's side of "Secure my account" for one person who has a password and has not confirmed the address yet.
private final class Unconfirmed: @unchecked Sendable {
    var confirmed = false, password = true, proofFirst = false
    /// Run as the request arrives: what happens between the press and the login's work.
    var meanwhile: () -> Void = {}
    /// Run once the account has been read: the answer is already out of date when it arrives.
    var behindTheRead: () -> Void = {}

    func play(_ login: Played) {
        login.when("/api/account") { _ in
            let was = self.screen
            self.behindTheRead()
            return was
        }
        login.when("/api/account/secure") { body in
            self.meanwhile()
            if self.proofFirst { self.proofFirst = false; return ["ask": "fresh_proof"] }
            if let told = body["password"].text, self.password, (told == "stays") == self.confirmed {
                return ["no": "refused", "say": "Your account has changed, so nothing was done.", "field": "password"]
            }
            if self.confirmed { self.password = false }
            return self.screen
        }
        login.on("/api/account/prove", ["done": ["signIn": "sig_1", "ways": .array([["id": "password"]])]])
        login.on("/api/sign-in/password", ["done": ["proved": true]])
        login.on("/api/refresh", signedIn())
    }
    private var screen: JSON {
        account(email: confirmed ? "rita@company.example" : nil, unconfirmed: confirmed ? nil : "rita@company.example", password: password)
    }
}

private let wrong: JSON = ["no": "wrong", "say": "That code is not right.", "field": "code"]

@MainActor private func waiting() async -> (Played, LoginSession, SignInFlow, Told) {
    let login = Played(), told = Told()
    let session = session(login, MemoryStore())
    await session.onChange { told.add($0) }
    login.on("/api/sign-up", signedIn(offer: "confirm_email", confirmed: false))
    let flow = SignInFlow(session)
    await flow.open(.signUp)
    await flow.submit(email: "rita@company.example", password: "a passphrase")
    return (login, session, flow, told)
}

@Suite @MainActor struct Form {
    @Test func aSignInTheDeviceCannotKeepIsNoSignIn() async {
        for lost in ["refresh", "person"] {
            let login = Played(), told = Told()
            let session = session(login, Lossy(lost))
            await session.onChange { told.add($0) }
            login.on("/api/sign-in/password", signedIn())
            let flow = SignInFlow(session)
            await flow.open(.signIn)
            await flow.submit(email: "rita@company.example", password: "a passphrase")
            #expect(!told.everSignedIn)
            #expect(flow.step == .form && flow.refusal?.code == "not_saved")
            // The session the login made is ended again.
            #expect(login.calls("/api/sign-out").count == 1)
        }
    }

    @Test func signingOutEverywhereWithoutATokenDoesNotClaimIt() async {
        let login = Played(), store = MemoryStore()
        store.write("person", #"{"user":"usr_1","session":"ses_1"}"#)
        let session = session(login, store)
        let said = await session.signOut(everywhere: true)
        #expect(said == LoginSession.notEverywhere)
        #expect(login.calls("/api/sign-out").isEmpty)
    }

    @Test func theFormThatFollowsAFailedSignOutSaysSo() async {
        let login = Played(), store = MemoryStore()
        let session = session(login, store)
        await session.adopt(signedIn()["done"]["session"])
        login.away = true
        _ = await session.signOut(everywhere: true)
        let flow = SignInFlow(session)
        await flow.open(.signIn)
        #expect(flow.notice == LoginSession.notEverywhere)
        // It is never sent later.
        login.away = false
        await flow.open(.signIn)
        #expect(login.calls("/api/sign-out").isEmpty)
        #expect(flow.notice == LoginSession.notEverywhere)
    }

    @Test func aWaitingSignOutGoesWhenTheLoginIsBack() async {
        let login = Played(), store = MemoryStore()
        let session = session(login, store)
        await session.adopt(signedIn()["done"]["session"])
        login.away = true
        #expect(await session.signOut() == LoginSession.thisAppFollows)
        let flow = SignInFlow(session)
        await flow.open(.signIn)
        #expect(flow.notice == LoginSession.thisAppFollows)
        login.away = false
        await flow.open(.signUp)
        #expect(login.calls("/api/sign-out").count == 1)
        #expect(store.read("pending") == nil && flow.notice == nil)
    }

    @Test func aRememberedSignInIsCheckedWithTheLogin() async throws {
        let login = Played(), store = MemoryStore(), told = Told()
        store.write("refresh", "ses_1.a")
        store.write("person", #"{"user":"usr_1","session":"ses_1"}"#)
        login.on("/api/refresh", ["no": "signed_out", "say": "Please sign in again."])
        let session = session(login, store)
        await session.onChange { told.add($0) }
        for _ in 0..<100 where told.last != nil { try await Task.sleep(nanoseconds: 10_000_000) }
        #expect(told.everSignedIn && told.last == nil)
    }

    @Test func theAppIsNotToldWhileTheConfirmationCodeIsAwaited() async {
        let (login, session, flow, told) = await waiting()
        #expect(flow.step == .code(email: "rita@company.example", why: "confirm"))
        #expect(!told.everSignedIn)
        login.on("/api/account/confirm/code", wrong)
        await flow.enter(code: "1")
        #expect(flow.step == .code(email: "rita@company.example", why: "confirm"))
        #expect(flow.refusal?.field == "code")
        login.away = true
        await flow.enter(code: "12345678")
        #expect(flow.step == .code(email: "rita@company.example", why: "confirm") && flow.refusal?.code == "unreachable")
        login.away = false
        login.on("/api/account/confirm/code", ["done": .object([:])])
        login.on("/api/refresh", signedIn())
        await flow.enter(code: "12345678")
        #expect(flow.step == .signedIn)
        #expect(told.last?.email == "rita@company.example")
        #expect(await session.person?.emailUnconfirmed == nil)
    }

    @Test func leavingTheCodeForLaterTellsTheAppWithTheAddressUnconfirmed() async {
        let (_, _, flow, told) = await waiting()
        await flow.later()
        #expect(told.last?.emailUnconfirmed == "rita@company.example" && told.last?.email == nil)
    }

    @Test func theConfirmationLinkGoesWithTheSessionThatAskedForIt() async {
        let (login, _, flow, told) = await waiting()
        login.on("/api/link", ["ask": "show_code", "code": "11112222"])
        await flow.open(link: URL(string: "https://app.company.com/mail-link#other")!)
        flow.leaveShownCode()
        #expect(flow.step == .code(email: "rita@company.example", why: "confirm"))
        login.on("/api/link", ["done": .object([:])])
        login.on("/api/refresh", signedIn())
        await flow.open(link: URL(string: "https://app.company.com/mail-link#token")!)
        #expect(login.calls("/api/link").last?.access == "Bearer acc")
        #expect(flow.step == .signedIn && told.last?.email == "rita@company.example")
    }

    @Test func secureMyAccountNamesThePasswordThatKeepsWorking() async {
        let login = Played()
        let session = session(login, MemoryStore())
        await session.adopt(signedIn(confirmed: false)["done"]["session"])
        let model = AccountModel(session)
        for path in ["/api/account", "/api/account/secure"] {
            login.on(path, account(email: nil, unconfirmed: "rita@company.example"))
        }
        await model.load()
        #expect(model.account?.events == ["Signed in", "Password set"])
        #expect(model.account?.secureSays.contains("Your password keeps working") == true)
        await press(model)
        #expect(model.said?.contains("old password still works") == true)
        login.on("/api/account", account())
        await model.load()
        #expect(model.account?.secureSays.contains("switches your password off") == true)
    }

    @Test func aChangedAddressLeavesTheCodeStepAndIsShownEverywhere() async {
        let login = Played(), told = Told()
        let session = session(login, MemoryStore())
        await session.onChange { told.add($0) }
        await session.adopt(signedIn()["done"]["session"])
        let model = AccountModel(session)
        login.on("/api/account/email", ["ask": "code"])
        await model.changeEmail("new@company.example")
        #expect(model.awaiting == .newEmail)
        login.on("/api/account/email/code", wrong)
        await model.enter(code: "1")
        #expect(model.awaiting == .newEmail && model.refusal?.field == "code")
        login.on("/api/account/email/code", ["done": .object([:])])
        login.on("/api/account", account(email: "new@company.example"))
        await model.enter(code: "12345678")
        #expect(model.awaiting == nil && model.account?.email == "new@company.example")
        #expect(told.last?.email == "new@company.example")
    }

    @Test func aProofThatAsksForTheAuthenticatorCodeHasAWayToGiveIt() async {
        let login = Played()
        let session = session(login, MemoryStore())
        await session.adopt(signedIn()["done"]["session"])
        login.on("/api/account/authenticator/remove", ["ask": "fresh_proof"])
        login.on("/api/account/prove", ["done": .object(["signIn": "s1", "ways": .array([.object(["id": "password"])])])])
        login.on("/api/sign-in/password", ["ask": "second_step"])
        login.on("/api/sign-in/second-step", ["done": .object(["proved": true])])
        let model = AccountModel(session)
        await model.removeAuthenticator()
        _ = await model.prove("/api/sign-in/password", ["password": "a passphrase"])
        #expect(model.proofAsks == "second_step" && model.proof != nil)
        login.on("/api/account/authenticator/remove", account())
        _ = await model.prove("/api/sign-in/second-step", ["code": "123456"])
        #expect(model.proof == nil && model.proofAsks == nil)
        #expect(login.calls("/api/account/authenticator/remove").count == 2)
    }

    @Test func closedSignUpKeepsTheWayBack() async {
        let login = Played()
        let flow = SignInFlow(session(login, MemoryStore()))
        login.on("/api/ways", ["done": .object(["signUp": false, "ways": .array([])])])
        await flow.open(.signUp)
        #expect(flow.step == .closed && flow.showsSides)
        await flow.open(.signIn)
        #expect(flow.step == .form && flow.side == .signIn)
    }

    @Test func thePasswordIsHeldOnlyWhileTheSamePressCanBeTriedAgain() async {
        let login = Played()
        let flow = SignInFlow(session(login, MemoryStore()))
        login.on("/api/ways", ["done": .object(["signUp": true, "ways": .array([])])])
        await flow.open(.signUp)
        login.on("/api/sign-up", ["ask": "accept", "warnings": .array([.object(["id": "short_password", "field": "password", "say": "Short."])])])
        await flow.submit(email: "rita@company.example", password: "123")
        #expect(flow.holdsPassword)
        // Refused at sign-up, whatever for: nothing typed is lost.
        login.on("/api/sign-up", ["no": "taken", "say": "This email has an account.", "field": "email"])
        await flow.submit(email: "rita@company.example", password: "123")
        #expect(flow.holdsPassword && flow.addressTaken)
        await flow.open(.signIn)
        #expect(!flow.addressTaken)
        login.on("/api/sign-in/password", ["no": "wrong", "say": "Wrong email or password.", "field": "password"])
        await flow.submit(email: "rita@company.example", password: "123")
        #expect(!flow.holdsPassword)
    }

    @Test func aFieldThatIsLeftOnTheSignUpFormIsAskedAboutAndSaysItsWord() async {
        let login = Played()
        let flow = SignInFlow(session(login, MemoryStore()))
        login.on("/api/ways", ["done": .object(["signUp": true, "ways": .array([])])])
        await flow.open(.signIn)
        await flow.leave("email", "rita@company.example")
        #expect(login.calls("/api/sign-up/check").isEmpty)
        await flow.open(.signUp)
        login.on("/api/sign-up/check", ["no": "taken", "say": "This email has an account.", "field": "email"])
        await flow.leave("email", " rita@company.example ")
        #expect(flow.early("email") == "This email has an account." && flow.addressTaken)
        #expect(login.calls("/api/sign-up/check").last?.body["email"].text == "rita@company.example")
        // The same text is not asked about twice.
        await flow.leave("email", "rita@company.example")
        #expect(login.calls("/api/sign-up/check").count == 1)
        flow.edited("email", "rit@company.example")
        #expect(flow.early("email") == nil && !flow.addressTaken)
        login.on("/api/sign-up/check", ["ask": "accept", "warnings": .array([.object(["id": "common_password", "field": "password", "say": "Easy to guess."])])])
        await flow.leave("password", "ltybcrj1992")
        #expect(flow.early("password") == "Easy to guess." && flow.warnings.isEmpty)
        // At a limit or offline nothing is said, and the field is asked about again.
        flow.edited("password", "another")
        login.on("/api/sign-up/check", ["no": "limit", "say": "Too many."])
        await flow.leave("password", "another")
        #expect(flow.early("password") == nil && flow.refusal == nil)
        login.lose("/api/sign-up/check")
        await flow.leave("password", "another")
        #expect(flow.early("password") == nil && flow.refusal == nil)
    }

    @Test func anEmptiedFieldDropsItsWordAndACorrectedAddressKeepsThePassword() async {
        let login = Played()
        let flow = SignInFlow(session(login, MemoryStore()))
        login.on("/api/ways", ["done": .object(["signUp": true, "ways": .array([])])])
        await flow.open(.signUp)
        login.on("/api/sign-up/check", ["no": "taken", "say": "This email has an account.", "field": "email"])
        flow.edited("email", "rita@company.example")
        await flow.leave("email", "rita@company.example")
        flow.edited("email", "")
        #expect(flow.early("email") == nil && !flow.addressTaken)
        // The same text again is asked about again.
        flow.edited("email", "rita@company.example")
        await flow.leave("email", "rita@company.example")
        #expect(flow.addressTaken && login.calls("/api/sign-up/check").count == 2)
        login.on("/api/sign-up/check", ["no": "invalid", "say": "Use 256 characters or fewer.", "field": "password"])
        await flow.leave("password", "long")
        #expect(flow.early("password") == "Use 256 characters or fewer.")
        flow.edited("password", "")
        #expect(flow.early("password") == nil)
        // A press that was refused, its refusal already typed away: both fields stay.
        login.on("/api/sign-up", ["no": "taken", "say": "This email has an account.", "field": "email"])
        await flow.submit(email: "rita@company.example", password: "a long enough phrase")
        flow.edited("email", "rit@company.example")
        #expect(flow.refusal == nil && flow.holdsPassword)
    }

    @Test func leavingAFieldAsThePressJudgedItAsksNothing() async {
        let login = Played()
        let flow = SignInFlow(session(login, MemoryStore()))
        login.on("/api/ways", ["done": .object(["signUp": true, "ways": .array([])])])
        await flow.open(.signUp)
        flow.edited("email", "rita@company.example")
        flow.edited("password", "123")
        login.on("/api/sign-up", ["ask": "accept", "warnings": .array([.object(["id": "short_password", "field": "password", "say": "Short."])])])
        await flow.submit(email: "rita@company.example", password: "123")
        await flow.leave("email", "rita@company.example")
        await flow.leave("password", "123")
        #expect(login.calls("/api/sign-up/check").isEmpty)
    }

    @Test func aLostKeyStoreWriteDoesNotLoseTheWarningOfSignOutEverywhere() async {
        let login = Played()
        let session = session(login, Lossy("left"))
        await session.adopt(signedIn()["done"]["session"])
        login.away = true
        _ = await session.signOut(everywhere: true)
        login.away = false
        let flow = SignInFlow(session)
        await flow.open(.signIn)
        #expect(flow.notice == LoginSession.notEverywhere)
        await session.adopt(signedIn()["done"]["session"])
        #expect(await session.signedOutNotice == nil)
    }

    @Test func aFreshProofTheLoginCannotBeAskedForIsSaid() async {
        let login = Played()
        let session = session(login, MemoryStore())
        await session.adopt(signedIn()["done"]["session"])
        login.on("/api/account/password", ["ask": "fresh_proof"])
        login.lose("/api/account/prove")
        let model = AccountModel(session)
        await model.setPassword("a new passphrase")
        #expect(model.refusal?.code == "unreachable" && model.proof == nil)
    }

    @Test func aCodeThatIsNotTakenIsSaidAtItsFieldInWhicheverPartIsOpen() async {
        let login = Played()
        let session = session(login, MemoryStore())
        await session.adopt(signedIn(confirmed: false)["done"]["session"])
        login.on("/api/account", account(email: nil, unconfirmed: "rita@company.example"))
        login.on("/api/account/confirm", ["ask": "code"])
        login.on("/api/account/confirm/code", ["no": "wrong_code", "field": "code", "say": "That code isn’t right."])
        let model = AccountModel(session)
        await model.load()
        await model.confirmEmail()
        await model.enter(code: "00000000")
        model.clearSaid()
        #expect(model.awaiting == .confirm && model.codeSays == "That code isn’t right.")
        login.on("/api/account/confirm", ["no": "limit", "say": "Try again in 15 minutes."])
        await model.confirmEmail()
        model.clearSaid()
        #expect(model.codeSays == nil && model.sendSays == "Try again in 15 minutes.")
    }

    @Test func aMailedLinkOpenedOverTheAccountScreenLoadsItAgain() async {
        let login = Played()
        let session = session(login, MemoryStore())
        await session.adopt(signedIn(confirmed: false)["done"]["session"])
        let model = AccountModel(session)
        login.on("/api/account", account(email: nil, unconfirmed: "rita@company.example"))
        await model.load()
        login.on("/api/account", account())
        login.on("/api/refresh", signedIn())
        _ = await session.said(link: URL(string: "https://app.company.com/mail-link#token")!)
        #expect(model.account?.email == "rita@company.example")
        #expect(model.account?.secureSays.contains("switches your password off") == true)
    }

    @Test func aRememberedSignInIsMarkedUncheckedAndOfflineStaysSignedIn() async throws {
        let login = Played(), store = MemoryStore(), told = Told()
        store.write("refresh", "ses_1.a")
        store.write("person", #"{"user":"usr_1","session":"ses_1","name":"Rita"}"#)
        login.away = true
        let session = session(login, store)
        await session.onChange { told.add($0) }
        #expect(await session.refresh() == false)
        #expect(told.last?.name == "Rita" && told.last?.checked == false)
        login.away = false
        login.on("/api/refresh", signedIn())
        await session.refresh()
        #expect(told.last?.checked == true)
    }

    /// The screen has told an unconfirmed person that the password stays.
    private func toldItStays() async -> (Played, LoginSession, Unconfirmed, AccountModel) {
        let login = Played(), server = Unconfirmed()
        server.play(login)
        let session = session(login, MemoryStore())
        await session.adopt(signedIn(confirmed: false)["done"]["session"])
        let model = AccountModel(session)
        await model.load()
        #expect(model.account?.keepsPassword == true)
        return (login, session, server, model)
    }
    /// A press on the screen as it is now.
    private func press(_ model: AccountModel) async { await model.secure(keeps: model.account?.keepsPassword == true) }
    /// One press must leave the password and say why; the next one goes by what is now on the screen.
    private func keptThenRemoved(_ server: Unconfirmed, _ model: AccountModel) async {
        #expect(server.password && model.said == nil)
        #expect(model.account?.changed == true && model.account?.keepsPassword == false)
        await press(model)
        #expect(!server.password && model.said?.contains("Set a new password") == true)
    }

    @Test func aLinkOpenedDuringThePasswordPromptDoesNotCostThePromisedPassword() async {
        let (_, session, server, model) = await toldItStays()
        server.proofFirst = true
        await press(model)
        #expect(model.proof != nil)
        server.confirmed = true
        _ = await session.said(link: URL(string: "https://app.company.com/mail-link#token")!)
        _ = await model.prove("/api/sign-in/password", ["password": "a passphrase"])
        await keptThenRemoved(server, model)
    }

    @Test func aPressThatRunsAfterAReloadStillSaysWhatTheScreenShowed() async {
        let (login, _, server, model) = await toldItStays()
        // What the button was drawn with; the account is loaded anew before the press's task runs.
        let shown = model.account?.keepsPassword == true
        server.confirmed = true
        await model.load()
        #expect(model.account?.keepsPassword == false)
        await model.secure(keeps: shown)
        #expect(login.calls("/api/account/secure").map { $0.body["password"].text } == ["stays"])
        await keptThenRemoved(server, model)
    }

    @Test func aConfirmationThatLandsBehindAnAccountReadDoesNotCostThePromisedPassword() async {
        let (_, _, server, model) = await toldItStays()
        server.behindTheRead = { server.confirmed = true }
        await press(model)
        #expect(server.password)
    }

    @Test func aConfirmationThatLandsBeforeTheRequestDoesNotCostThePromisedPassword() async {
        let (login, _, server, model) = await toldItStays()
        server.meanwhile = { server.confirmed = true }
        await press(model)
        #expect(login.calls("/api/account/secure").map { $0.body["password"].text } == ["stays"])
        await keptThenRemoved(server, model)
    }

    // MARK: a sign-in that waits for its code, across a restart

    private let mailed: JSON = ["ask": "code", "signIn": "sig_1.secret", "email": "rita@company.example"]

    /// Asks for a code, then starts the app anew on the same key store.
    private func restarted(after: (SignInFlow) async -> Void = { _ in }, reset: Bool = false) async -> (Played, MemoryStore, SignInFlow) {
        let login = Played(), store = MemoryStore()
        login.on("/api/sign-in/code", .object(["ask": "code", "signIn": "sig_1.secret", "email": "rita@company.example"]))
        let first = SignInFlow(session(login, store))
        await first.open(.signIn)
        first.way = .mail
        if reset { await first.forgot(email: "rita@company.example") }
        else { await first.submit(email: "rita@company.example", password: "") }
        await after(first)
        let next = SignInFlow(session(login, store))
        await next.open(.signIn)
        return (login, store, next)
    }

    @Test func aSignInWaitingForItsCodeIsThereAfterARestart() async {
        let (login, store, flow) = await restarted()
        #expect(flow.step == .code(email: "rita@company.example", why: nil))
        #expect(store.read("waiting")?.contains("password") == false)
        login.on("/api/code", signedIn())
        await flow.enter(code: "12345678")
        #expect(login.calls("/api/code").first?.body["signIn"].text == "sig_1.secret")
        #expect(flow.step == .signedIn && store.read("waiting") == nil)
    }

    @Test func aTapOnTheMailedLinkElsewhereIsHeardOfByAsking() async {
        let (login, store, flow) = await restarted()
        #expect(flow.listens && flow.mailedUntil > Date())
        login.on("/api/sign-in/check", ["ask": "wait", "signIn": "sig_1.secret"])
        await flow.check()
        #expect(login.calls("/api/sign-in/check").first?.body["signIn"].text == "sig_1.secret")
        #expect(flow.step == .code(email: "rita@company.example", why: nil))
        login.on("/api/sign-in/check", signedIn())
        await flow.check()
        #expect(flow.step == .signedIn && store.read("waiting") == nil && !flow.listens)
    }

    @Test func aNewPasswordsCodeIsThereAfterARestartAndGoesOnToThePassword() async {
        let (login, _, flow) = await restarted(reset: true)
        #expect(flow.step == .code(email: "rita@company.example", why: "reset"))
        login.on("/api/code", ["ask": "new_password"])
        await flow.enter(code: "12345678")
        #expect(flow.step == .newPassword(reset: true))
    }

    @Test func offlineTheWaitingCodeStepStillShows() async {
        let login = Played(), store = MemoryStore()
        login.on("/api/sign-in/code", mailed)
        let first = SignInFlow(session(login, store))
        await first.open(.signIn)
        first.way = .mail
        await first.submit(email: "rita@company.example", password: "")
        login.away = true
        let next = SignInFlow(session(login, store))
        await next.open(.signIn)
        #expect(next.step == .code(email: "rita@company.example", why: nil))
    }

    @Test func aMailedLinkThatStartsTheAppGoesWithTheWaitingSignIn() async {
        let login = Played(), store = MemoryStore()
        login.on("/api/sign-in/code", mailed)
        let first = SignInFlow(session(login, store))
        await first.open(.signIn)
        first.way = .mail
        await first.submit(email: "rita@company.example", password: "")
        login.on("/api/link", signedIn())
        let next = SignInFlow(session(login, store))
        await next.open(link: URL(string: "https://app.company.com/mail-link#token")!)
        #expect(login.calls("/api/link").first?.body["signIn"].text == "sig_1.secret")
        #expect(next.step == .signedIn && store.read("waiting") == nil)
    }

    @Test func backGivesTheWaitingSignInUp() async {
        let (login, store, flow) = await restarted()
        flow.reset()
        await flow.leaving?.value
        #expect(flow.step == .form && store.read("waiting") == nil)
        #expect(login.calls("/api/sign-in/check").last?.body["signIn"].text == "sig_1.secret")
        #expect(login.calls("/api/sign-in/check").last?.body["back"] == true)
    }

    @Test func backInAnOlderWindowKeepsTheNewerWaitingSignIn() async {
        let login = Played(), store = MemoryStore()
        login.when("/api/sign-in/code") { body in
            let own = body["email"].text == "old@company.example" ? "sig_old.secret" : "sig_new.secret"
            return ["ask": "code", "signIn": .string(own), "email": body["email"]]
        }
        let shared = session(login, store)
        let older = SignInFlow(shared), newer = SignInFlow(shared)
        for (flow, email) in [(older, "old@company.example"), (newer, "new@company.example")] {
            await flow.open(.signIn)
            flow.way = .mail
            await flow.submit(email: email, password: "")
        }
        #expect(shared.waiting?.signIn == "sig_new.secret")
        older.reset()
        await older.leaving?.value
        #expect(older.step == .form && shared.waiting?.signIn == "sig_new.secret")
        let next = SignInFlow(session(login, store))
        await next.open(.signIn)
        #expect(next.step == .code(email: "new@company.example", why: nil))
    }

    @Test func anOlderWindowThatEndsOrGoesOnKeepsTheNewerWaitingSignIn() async {
        for over in [true, false] {
            let login = Played(), store = MemoryStore()
            login.when("/api/sign-in/code") { body in
                let own = body["email"].text == "old@company.example" ? "sig_old.secret" : "sig_new.secret"
                return ["ask": "code", "signIn": .string(own), "email": body["email"]]
            }
            login.on("/api/sign-in/check", ["no": "link_over", "say": "That sign-in is over. Start again."])
            login.on("/api/code", ["ask": "second_step", "signIn": "sig_old.secret"])
            let shared = session(login, store)
            let older = SignInFlow(shared), newer = SignInFlow(shared)
            for (flow, email) in [(older, "old@company.example"), (newer, "new@company.example")] {
                await flow.open(.signIn)
                flow.way = .mail
                await flow.submit(email: email, password: "")
            }
            #expect(shared.waiting?.signIn == "sig_new.secret")
            if over { await older.check() } else { await older.enter(code: "12345678") }
            #expect(older.step == (over ? .form : .secondStep))
            #expect(shared.waiting?.signIn == "sig_new.secret")
        }
    }

    @Test func aLostAnswerEndsTheWaitingWithWords() async {
        let (login, store, flow) = await restarted()
        login.on("/api/sign-in/check", ["no": "link_over", "say": "That sign-in is over. Start again."])
        await flow.check()
        #expect(flow.step == .form && flow.refusal?.say == "That sign-in is over. Start again." && store.read("waiting") == nil)
    }

    @Test func aRestartKeepsTheMailsOwnTimeAndListeningEndsWithIt() async throws {
        let (login, store, flow) = await restarted()
        let mail = try #require(session(login, store).waiting?.mail)
        #expect(flow.mailedUntil == mail && mail.timeIntervalSinceNow <= 10 * 60)
        var kept = try #require(session(login, store).waiting)
        kept.mail = Date().addingTimeInterval(-1)
        session(login, store).wait(kept)
        let late = SignInFlow(session(login, store))
        await late.open(.signIn)
        await late.listen(every: 0)
        #expect(login.calls("/api/sign-in/check").isEmpty)
        // A new mail is listened for again.
        await late.resend()
        login.on("/api/sign-in/check", signedIn())
        await late.listen(every: 0)
        #expect(late.step == .signedIn)
    }

    @Test func aWaitingSignInIsDroppedOnceItIsOver() async throws {
        let (login, store, _) = await restarted()
        var kept = try #require(session(login, store).waiting)
        kept.until = Date().addingTimeInterval(-1)
        session(login, store).wait(kept)
        let flow = SignInFlow(session(login, store))
        await flow.open(.signIn)
        #expect(flow.step == .form && store.read("waiting") == nil)
    }

    @Test func sendingTheCodeAgainDoesNotMakeItWaitLonger() async throws {
        let (login, store, flow) = await restarted()
        let until = try #require(session(login, store).waiting?.until)
        await flow.resend()
        #expect(session(login, store).waiting?.until == until)
    }

    @Test func aReplyThatArrivesAfterBackChangesNothing() async {
        let login = Played(), store = MemoryStore()
        login.on("/api/sign-in/code", mailed)
        let flow = SignInFlow(session(login, store))
        await flow.open(.signIn)
        flow.way = .mail
        await flow.submit(email: "rita@company.example", password: "")
        // "Back" is pressed while "Send again" is on its way.
        login.when("/api/sign-in/code") { _ in
            DispatchQueue.main.sync { MainActor.assumeIsolated { flow.reset() } }
            return self.mailed
        }
        await flow.resend()
        #expect(flow.step == .form && store.read("waiting") == nil)
    }

    /// The link of the same mail is opened while the reply to the typed code is on its way.
    @Test func aRefusedLinkDoesNotCostTheReplyToTheCode() async {
        for reset in [false, true] {
            let login = Played(), store = MemoryStore()
            login.on("/api/sign-in/code", mailed)
            login.on("/api/link", ["no": "link_over", "say": "That link is over."])
            let flow = SignInFlow(session(login, store))
            await flow.open(.signIn)
            flow.way = .mail
            if reset { await flow.forgot(email: "rita@company.example") }
            else { await flow.submit(email: "rita@company.example", password: "") }
            login.when("/api/code") { _ in
                let landed = DispatchSemaphore(value: 0)
                Task { @MainActor in
                    await flow.open(link: URL(string: "https://app.company.com/mail-link#token")!)
                    landed.signal()
                }
                #expect(landed.wait(timeout: .now() + 5) == .success)
                return reset ? ["ask": "new_password"] : signedIn()
            }
            await flow.enter(code: "12345678")
            #expect(flow.step == (reset ? .newPassword(reset: true) : .signedIn))
            #expect(flow.refusal == nil)
        }
    }

    @Test func aResetLinkThatFinishesBeforeTheFormOpensKeepsItsNewPassword() async {
        let login = Played(), store = MemoryStore()
        login.on("/api/link", ["ask": "new_password", "signIn": "sig_1.secret"])
        login.on("/api/ways", ["done": ["ways": .array([["id": "password"]])]])
        let flow = SignInFlow(session(login, store))
        await flow.open(link: URL(string: "https://app.company.com/mail-link#token")!)
        await flow.open(.signIn)
        #expect(flow.step == .newPassword(reset: false))
        #expect(flow.shownWays.map(\.id) == ["password"])
        // Once the form is open, "Back to sign in" still leaves that step.
        await flow.open(.signIn)
        #expect(flow.step == .form)
    }

    @Test func aLinkThatLandsWhileTheWaysLoadDoesNotLoseThem() async {
        let login = Played(), flow = SignInFlow(session(login, MemoryStore()))
        login.on("/api/link", ["ask": "new_password", "signIn": "sig_1.secret"])
        login.when("/api/ways") { _ in
            let landed = DispatchSemaphore(value: 0)
            Task { @MainActor in
                await flow.open(link: URL(string: "https://app.company.com/mail-link#token")!)
                landed.signal()
            }
            #expect(landed.wait(timeout: .now() + 5) == .success)
            return ["done": ["ways": .array([["id": "password"]])]]
        }
        await flow.open(.signIn)
        #expect(flow.shownWays.map(\.id) == ["password"])
        #expect(flow.step == .newPassword(reset: false))
    }

    @Test func onANarrowScreenTheChosenPasswordHasNoButton() async {
        let login = Played(), flow = SignInFlow(session(login, MemoryStore()))
        login.on("/api/ways", ["done": ["ways": .array([["id": "password"], ["id": "mail"], ["id": "passkey"]])]])
        await flow.open(.signIn)
        #expect(flow.listedWays(narrow: true).map(\.id) == ["mail", "passkey"])
        #expect(flow.listedWays(narrow: false).map(\.id) == ["password", "mail", "passkey"])
        flow.way = .mail
        #expect(flow.listedWays(narrow: true).map(\.id) == ["password", "mail", "passkey"])
    }

    @Test func thePickedPasskeyHasItsOwnPaneAndSaysWhenNoneWasUsed() async {
        let login = Played(), flow = SignInFlow(session(login, MemoryStore()))
        login.on("/api/ways", ["done": ["ways": .array([["id": "password"], ["id": "passkey"]])]])
        login.on("/api/passkey/options", ["done": ["signIn": "sig_1.secret", "options": ["rpId": "company.com"]]])
        await flow.open(.signIn)
        var asked: PasskeyPane?
        await flow.signInWithPasskey { _ in
            asked = flow.passkeyPane
            return nil
        }
        #expect(asked == .asking)
        #expect(flow.passkeyPane == .ended("No passkey used."))
        // Password is not the picked way now, so a narrow screen has its button again.
        #expect(flow.listedWays(narrow: true).map(\.id) == ["password", "passkey"])
        flow.pick(.password)
        #expect(flow.passkeyPane == nil)
        // Another way picked while the device still asks: its answer changes nothing on the screen.
        await flow.signInWithPasskey { _ in
            flow.pick(.mail)
            return nil
        }
        #expect(flow.passkeyPane == nil)
        #expect(flow.way == .mail)
    }

    @Test func secureMyAccountSaysOnTheScreenThatNothingWasDone() async {
        let (_, _, server, model) = await toldItStays()
        server.confirmed = true
        await model.secure(keeps: true)
        #expect(model.account?.changedSays?.contains("nothing was done") == true)
        #expect(model.account?.secureSays.contains("nothing was done") == false)
    }

    @Test func aHiddenWayIsGoneAndNeverThePickedOne() async {
        let login = Played(), flow = SignInFlow(session(login, MemoryStore()))
        login.on("/api/ways", ["done": ["ways": .array([["id": "password"], ["id": "mail"], ["id": "passkey"], ["id": "google"], ["id": "apple"]])]])
        flow.hidden = ["password", "passkey", "apple"]
        await flow.open(.signIn)
        // Google never stands without Apple, also where the app is the one hiding Apple.
        #expect(flow.shownWays.map(\.id) == ["mail"])
        #expect(flow.offeredWays.map(\.id) == ["mail"])
        #expect(flow.way == .mail && flow.showsFields && !flow.noWayIn)
        flow.hidden = ["password", "mail"]
        #expect(!flow.showsFields && flow.shownWays.map(\.id) == ["passkey", "google", "apple"])
        flow.hidden = ["password", "mail", "passkey", "apple"]
        #expect(flow.noWayIn)
    }

    @Test func aWarningGoesOnceItsFieldIsFixed() async {
        let login = Played(), flow = SignInFlow(session(login, MemoryStore()))
        login.on("/api/sign-up", ["ask": "accept", "warnings": .array([["id": "doubtful_email", "field": "email", "say": "Is this an email address?"],
                                                                     ["id": "short_password", "field": "password", "say": "Short."]])])
        await flow.open(.signUp)
        await flow.submit(email: "rita@company", password: "abcdef")
        // What the screen does itself is no fix: a field emptied after the press.
        flow.edited("password", "")
        #expect(flow.warnings.count == 2)
        flow.edited("email", "rita@company.example")
        #expect(flow.warnings.map(\.field) == ["password"])
        await flow.continueAnyway(email: "rita@company.example", password: "abcdef")
        #expect(login.calls("/api/sign-up").last?.body["accept"] == .array(["short_password"]))
        flow.edited("password", "abcdefgh")
        #expect(flow.warnings.map(\.field) == ["email"])
        await flow.submit(email: "rita@company.example", password: "abcdefgh")
        #expect(login.calls("/api/sign-up").last?.body["accept"] == .null)
    }

    @Test func aReplyAboutTextSinceChangedIsNotShown() async {
        let login = Played(), flow = SignInFlow(session(login, MemoryStore()))
        await flow.open(.signUp)
        // The user corrects the address while the login is answering about the old one.
        login.when("/api/sign-up") { _ in
            DispatchQueue.main.sync { MainActor.assumeIsolated { flow.edited("email", "rita@company.example") } }
            return ["ask": "accept", "warnings": .array([["id": "doubtful_email", "field": "email", "say": "Is this an email address?"]])]
        }
        await flow.submit(email: "rita@company", password: "a long enough one")
        #expect(flow.warnings.isEmpty && flow.refusal == nil)
    }

    @Test func anAppThatHidTheEmailedWayMakesNoAccountWithoutAPassword() async {
        let login = Played(), flow = SignInFlow(session(login, MemoryStore()))
        flow.hidden = ["mail", "passkey"]
        await flow.open(.signUp)
        await flow.submit(email: "rita@company.example", password: "")
        #expect(flow.refusal?.say == "Enter your password.")
        #expect(login.calls("/api/sign-up").isEmpty && login.calls("/api/sign-in/code").isEmpty)
    }

    @Test func anotherWayDoesNotKeepWhatWasSaidOfTheLast() async {
        let login = Played(), flow = SignInFlow(session(login, MemoryStore()))
        login.on("/api/sign-in/password", ["no": "invalid", "field": "email", "say": "Enter your email address."])
        await flow.open(.signIn)
        await flow.submit(email: "", password: "")
        #expect(flow.refusal?.say == "Enter your email address.")
        flow.pick(.mail)
        #expect(flow.refusal == nil)
    }

    @Test func settingTheAuthenticatorUpAgainCanBeCancelled() async {
        let login = Played()
        let session = session(login, MemoryStore())
        await session.adopt(signedIn()["done"]["session"])
        login.on("/api/account/authenticator/start", ["done": ["secret": "ABCD", "uri": "otpauth://totp/x", "qr": "<svg/>"]])
        let model = AccountModel(session)
        await model.startAuthenticator()
        #expect(model.authenticator != nil)
        model.cancelAuthenticator()
        #expect(model.authenticator == nil)
        #expect(login.calls("/api/account/authenticator/remove").isEmpty)
    }

    @Test func aWarnedNewPasswordInTheAccountIsJudgedAgainOnceChanged() async {
        let login = Played()
        let session = session(login, MemoryStore())
        await session.adopt(signedIn()["done"]["session"])
        login.on("/api/account/password", ["ask": "accept", "warnings": .array([["id": "short_password", "field": "password", "say": "Short."]])])
        let model = AccountModel(session)
        await model.setPassword("abc")
        model.edited("password", "")
        #expect(model.holdsPassword)
        model.edited("password", "abcd")
        #expect(!model.holdsPassword)
        #expect(Hints().password("abc") == nil)
    }
}

@MainActor @Test func aRestoreIsSaidAfterItSignsOut() async {
    let login = Played(), store = MemoryStore()
    let session = session(login, store)
    login.on("/api/refresh", ["no": "restored", "say": "Redo what you changed."])
    store.write("refresh", "ses_1.a")
    store.write("person", "{\"user\":\"usr_1\",\"session\":\"ses_1\"}")
    await session.refresh()
    #expect(await session.person == nil)
    #expect(await session.signedOutNotice == "Redo what you changed.")
    #expect(store.read("left") == "Redo what you changed.")
}

@MainActor @Test func anOfferOfASignInIsShown() async {
    for (offer, says) in [("new_password", "Choose a new password in your account."),
                          ("second_step_off", "You came in by email. Turn the second step off, or set the app up again.")] {
        let login = Played()
        let session = session(login, MemoryStore())
        login.on("/api/sign-in/password", signedIn(offer: offer))
        let flow = SignInFlow(session)
        await flow.submit(email: "rita@company.example", password: "x")
        #expect(flow.step == .signedIn && flow.notice == says)
        #expect(await session.offered == says)
        let model = AccountModel(session)
        await model.load()
        #expect(model.offered == says)
        login.on("/api/account/password", account())
        await model.setPassword("another long password")
        #expect(await session.offered == nil)
    }
}

@MainActor @Test func whetherAChangeOfAddressCanBeUndoneIsReadable() async {
    let login = Played()
    let session = session(login, MemoryStore())
    await session.adopt(signedIn()["done"]["session"])
    let model = AccountModel(session)
    for undo in [false, true] {
        login.on("/api/account/email", ["ask": "code", "undo": .bool(undo)])
        await model.changeEmail("new@company.example")
        #expect(model.undo == undo)
        #expect(model.undoSays != nil)
    }
    login.on("/api/account/email/code", account())
    await model.enter(code: "1")
    #expect(model.undo == nil)
}

@MainActor @Test func pressingItWasSomeoneElseTwiceEndsOnTheNewPassword() async {
    let login = Played()
    let session = session(login, MemoryStore())
    login.on("/api/sign-in/code", ["ask": "code", "signIn": "sig_1"])
    login.on("/api/code", ["ask": "whose", "signIn": "sig_1"])
    let flow = SignInFlow(session)
    await flow.submit(email: "rita@company.example", password: "x")
    login.on("/api/sign-in/password", ["ask": "whose", "signIn": "sig_1"])
    await flow.submit(email: "rita@company.example", password: "x")
    #expect(flow.step == .whose(email: "rita@company.example"))
    // The login takes the first and refuses a second, as it does once the step has moved on.
    let taken = Counter()
    login.when("/api/sign-in/whose") { _ in
        taken.next() == 1 ? ["ask": "new_password", "signIn": "sig_1"] : ["no": "link_over", "say": "That link is over."]
    }
    async let first: Void = flow.whose(mine: false)
    async let second: Void = flow.whose(mine: false)
    _ = await (first, second)
    #expect(flow.step == .newPassword(reset: false))
    #expect(login.calls("/api/sign-in/whose").count == 1)
}

private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var n = 0
    func next() -> Int { lock.withLock { n += 1; return n } }
}

private final class Found: @unchecked Sendable {
    private let lock = NSLock()
    private var all: [String?] = []
    func add(_ offer: String?) { lock.withLock { all.append(offer) } }
    var seen: [String?] { lock.withLock { all } }
}

@MainActor @Test func theOfferIsThereWhenTheAppHearsOfThePerson() async {
    for offer in ["new_password", "second_step_off"] {
        let login = Played(), found = Found()
        let session = session(login, MemoryStore())
        // Asked at once, as the app is told: what a screen made for the person would read.
        await session.onChange { who in
            guard who != nil else { return }
            session.assumeIsolated { found.add($0.offered) }
        }
        login.on("/api/sign-in/password", signedIn(offer: offer))
        await SignInFlow(session).submit(email: "rita@company.example", password: "x")
        #expect(found.seen.first ?? nil != nil)
    }
}

@MainActor @Test func aPressThatRunsAfterTheAnswerIsNotSent() async {
    let login = Played()
    let session = session(login, MemoryStore())
    login.on("/api/sign-in/password", ["ask": "whose", "signIn": "sig_1"])
    login.on("/api/sign-in/whose", ["ask": "new_password", "signIn": "sig_1"])
    let flow = SignInFlow(session)
    await flow.submit(email: "rita@company.example", password: "x")
    await flow.whose(mine: false)
    login.on("/api/sign-in/whose", ["no": "link_over", "say": "That link is over."])
    await flow.whose(mine: false)
    #expect(flow.step == .newPassword(reset: false))
    #expect(login.calls("/api/sign-in/whose").count == 1)
    // "I don't remember it", asked for the earlier password, is still sent.
    let other = SignInFlow(session)
    login.on("/api/sign-in/password", ["ask": "earlier_way", "signIn": "sig_2"])
    await other.submit(email: "rita@company.example", password: "x")
    login.on("/api/sign-in/whose", ["ask": "new_password", "signIn": "sig_2"])
    await other.whose(mine: false)
    #expect(other.step == .newPassword(reset: false))
}

@MainActor @Test func aPressSaysWhatItIsDoing() {
    #expect(workingTitle("Save name") == "Saving")
    #expect(workingTitle("Send sign-in link") == "Sending")
    #expect(workingTitle("Sign in with Google") == "Opening Google")
    #expect(workingTitle("Connect Facebook") == "Opening Facebook")
    #expect(workingTitle("Keep my account") == "One moment")
    // A press that only turns the screen keeps its words.
    #expect(workingTitle("Cancel") == "Cancel")
    #expect(workingTitle("Back to account") == "Back to account")
}

@MainActor @Test func anAccountActionSaysWhatItDid() async {
    let login = Played()
    let session = session(login, MemoryStore())
    await session.adopt(signedIn()["done"]["session"])
    let model = AccountModel(session)
    login.on("/api/account", account())
    for path in ["/api/account/password", "/api/account/passkey/remove", "/api/account/devices/end", "/api/account/provider/remove", "/api/account/email"] {
        login.on(path, ["done": .object([:])])
    }
    // A save says nothing beside its button, which rests with the words until the field is typed in.
    await model.setPassword("a long enough password")
    #expect(model.said == nil && model.passwordSaved && model.carried && model.at == "password")
    model.edited("password", "x")
    #expect(!model.passwordSaved)
    await model.changeEmail("new@company.example")
    #expect(model.said == nil && model.carried && model.at == "email")
    // What was pressed is gone: it is said in its part of the screen.
    await model.removePasskey("pk_1")
    #expect(model.said == "The passkey is removed." && model.at == "passkeys")
    await model.endDevice("ses_2")
    #expect(model.said == "Signed out on that device." && model.at == "devices")
    await model.removeProvider("google")
    #expect(model.said == "Removed." && model.at == "providers")
    // A refusal stands by what was pressed.
    login.on("/api/account/password", ["no": "limit", "say": "Too many tries."])
    await model.setPassword("another long password")
    #expect(model.said == nil && model.refusal?.say == "Too many tries." && model.at == "password" && !model.passwordSaved)
    login.on("/api/account/devices/end", ["no": "limit", "say": "Too many tries."])
    await model.endDevice("ses_3")
    #expect(model.at == "devices:ses_3" && !model.carried)
    login.on("/api/web/pass", ["no": "refused", "say": "Not for this app."])
    let pass = await model.webPass("photos")
    #expect(pass.url == nil && pass.say == "Not for this app.")
}

@MainActor @Test func sendingAgainSaysItWasSent() async {
    let login = Played()
    login.on("/api/sign-in/code", ["ask": "code", "signIn": "sig_1"])
    let flow = SignInFlow(session(login, MemoryStore()))
    flow.way = .mail
    await flow.submit(email: "rita@company.example", password: "")
    #expect(flow.sent == nil)
    await flow.resend()
    #expect(flow.sent == "Sent again. Only the newest mail works.")
    login.on("/api/sign-in/code", ["no": "limit", "say": "Too many tries."])
    await flow.resend()
    #expect(flow.sent == nil && flow.refusal?.say == "Too many tries.")
}

@MainActor @Test func anEmptiedAddressTakesItsWarningAway() async {
    let login = Played()
    let session = session(login, MemoryStore())
    await session.adopt(signedIn()["done"]["session"])
    let model = AccountModel(session)
    login.on("/api/account", account())
    login.on("/api/account/email", ["ask": "accept", "warnings": .array([.object(["id": "doubtful_email", "field": "email", "say": "Did you mean gmail.com?"])])])
    await model.changeEmail("rita@gmial.com")
    #expect(!model.warnings.isEmpty)
    model.edited("email", "")
    #expect(model.warnings.isEmpty)
}

@MainActor @Test func aRefusalElsewhereLeavesThePasswordSaved() async {
    let login = Played()
    let session = session(login, MemoryStore())
    await session.adopt(signedIn()["done"]["session"])
    let model = AccountModel(session)
    login.on("/api/account", account())
    login.on("/api/account/password", ["done": .object([:])])
    await model.setPassword("a long enough password")
    #expect(model.passwordSaved)
    login.on("/api/account/authenticator/start", ["no": "limit", "say": "Too many tries."])
    await model.startAuthenticator()
    #expect(model.refusal != nil && model.passwordSaved)
}
