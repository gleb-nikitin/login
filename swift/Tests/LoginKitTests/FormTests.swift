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

    /// This path alone gets no answer.
    func lose(_ path: String) { lock.withLock { _ = down.insert(path) } }
    func on(_ path: String, _ answer: JSON) { lock.withLock { answers[path] = answer } }
    var away: Bool { get { lock.withLock { lost } } set { lock.withLock { lost = newValue } } }
    func calls(_ path: String) -> [(path: String, access: String?, body: JSON)] { lock.withLock { made.filter { $0.path == path } } }

    func answer(_ request: URLRequest) throws -> (Data, URLResponse) {
        let path = request.url!.path
        let body = (try? JSONDecoder().decode(JSON.self, from: request.httpBody ?? Data())) ?? .null
        let access = request.value(forHTTPHeaderField: "authorization")
        let found: JSON? = lock.withLock {
            if lost || down.contains(path) { return nil }
            made.append((path, access, body))
            return answers[path] ?? .object(["done": .object([:])])
        }
        guard let found else { throw URLError(.cannotConnectToHost) }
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
        await model.secure()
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

    @Test func thePasswordIsHeldOnlyWhileAWarningWaitsForContinueAnyway() async {
        let login = Played()
        let flow = SignInFlow(session(login, MemoryStore()))
        await flow.open(.signUp)
        login.on("/api/sign-up", ["ask": "accept", "warnings": .array([.object(["id": "short_password", "field": "password", "say": "Short."])])])
        await flow.submit(email: "rita@company.example", password: "123")
        #expect(flow.holdsPassword)
        login.on("/api/sign-up", ["no": "limit", "say": "Too many."])
        await flow.submit(email: "rita@company.example", password: "123")
        #expect(!flow.holdsPassword)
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

    @Test func secureMyAccountDoesNothingWhenWhatItPromisedHasChanged() async {
        let login = Played()
        let session = session(login, MemoryStore())
        await session.adopt(signedIn(confirmed: false)["done"]["session"])
        let model = AccountModel(session)
        login.on("/api/account", account(email: nil, unconfirmed: "rita@company.example"))
        await model.load()
        // Confirmed on another device since.
        login.on("/api/account", account())
        await model.secure()
        #expect(login.calls("/api/account/secure").isEmpty)
        #expect(model.account?.secureSays.contains("nothing was done") == true)
        await model.secure()
        #expect(login.calls("/api/account/secure").count == 1)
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
}
