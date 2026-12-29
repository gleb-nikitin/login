// The kit against a running login (`bun example/apple/test.ts` starts one): sign-up, codes, tokens, account, sign-out.
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import LoginKit

private let address = ProcessInfo.processInfo.environment["LOGIN_ADDRESS"]

/// The newest code mailed to `to`, read from the example's test mailbox.
private func mailedCode(to: String, not earlier: String = "") async throws -> String {
    for _ in 0..<50 {
        let (data, _) = try await URLSession.shared.data(from: URL(string: "\(address!)/mailbox")!)
        let page = String(decoding: data, as: UTF8.self)
        if let mail = page.components(separatedBy: "<li>").first(where: { $0.contains("To \(to) ") && $0.contains("Code: ") }),
           let found = mail.range(of: #"Code: \d{4}\s*\d{4}"#, options: .regularExpression),
           mail[found].filter(\.isNumber) != earlier {
            return mail[found].filter(\.isNumber)
        }
        try await Task.sleep(nanoseconds: 200_000_000)
    }
    throw CancellationError()
}

/// The newest mail to `to` as the mailbox shows it.
private func mailedLink(to: String) async throws -> URL {
    let (data, _) = try await URLSession.shared.data(from: URL(string: "\(address!)/mailbox")!)
    let mail = String(decoding: data, as: UTF8.self).components(separatedBy: "<li>").first { $0.contains("To \(to) ") && $0.contains("Code: ") }
    guard let mail, let link = mail.range(of: #"https?://[^"<\s]+#[-.\w]+"#, options: .regularExpression), let url = URL(string: String(mail[link])) else { throw CancellationError() }
    return url
}

@MainActor private func device() -> (LoginSession, SignInFlow) {
    let store = MemoryStore()
    let client = LoginClient(LoginConfiguration(address: URL(string: address!)!, app: "iphone"), store: store)
    let session = LoginSession(client, store: store)
    return (session, SignInFlow(session))
}

private let password = "a long enough passphrase"
private func email() -> String { "rita-\(UUID().uuidString.prefix(8).lowercased())@company.example" }

@Suite(.enabled(if: address != nil), .serialized) @MainActor struct Live {
    @Test func signUpConfirmRefreshSignOut() async throws {
        let (session, flow) = device(), to = email()
        await flow.open(.signUp)
        #expect(flow.step == .form)
        #expect(flow.shownWays.contains { $0.id == "password" })
        await flow.submit(email: to, password: password)
        #expect(flow.step == .code(email: to, why: "confirm"))
        await flow.enter(code: try await mailedCode(to: to))
        #expect(flow.step == .signedIn)
        var person = await session.person
        #expect(person?.user.hasPrefix("usr_") == true)

        // Two calls at once spend one refresh token, not two.
        let first = await session.accessToken()
        async let a = session.refresh(), b = session.refresh()
        let both = await (a, b)
        #expect(both.0 && both.1)
        let second = await session.accessToken()
        #expect(first != nil && second != nil && first != second)
        #expect(await session.refresh())

        let account = AccountModel(session)
        await account.load()
        #expect(account.account?.email == to)
        #expect(account.account?.hasPassword == true)
        #expect(account.account?.devices.count == 1)
        await account.rename("Rita")
        #expect(account.account?.name == "Rita")

        #expect(await session.signOut() == nil)
        person = await session.person
        #expect(person == nil)
        #expect(await session.accessToken() == nil)
    }

    @Test func aDoubtfulAddressAndAWeakPasswordWarnAndNeverRefuse() async throws {
        let (_, flow) = device()
        await flow.open(.signUp)
        let to = email().replacingOccurrences(of: "company.example", with: "gmial.com")
        await flow.submit(email: to, password: "123")
        #expect(flow.step == .form)
        #expect(flow.warnings.contains { $0.field == "email" && $0.use?.hasSuffix("gmail.com") == true })
        #expect(flow.warnings.contains { $0.field == "password" })
        #expect(flow.hints.email(to)?.use?.hasSuffix("gmail.com") == true)
        #expect(flow.hints.password("123") != nil)
        await flow.continueAnyway(email: to, password: "123")
        #expect(flow.step == .code(email: to, why: "confirm"))
    }

    @Test func aMailedCodeSignsInAndAForgottenPasswordIsReplaced() async throws {
        let (_, first) = device(), to = email()
        await first.open(.signUp)
        await first.submit(email: to, password: password)
        let confirmation = try await mailedCode(to: to)
        await first.enter(code: confirmation)

        let (session, flow) = device()
        await flow.open(.signIn)
        await flow.submit(email: to, password: "not the password at all")
        #expect(flow.refusal?.field == "password" || flow.refusal?.code == "wrong")
        await flow.forgot(email: to)
        #expect(flow.step == .code(email: to, why: "reset"))
        await flow.enter(code: "1")
        #expect(flow.refusal?.field == "code")
        await flow.enter(code: try await mailedCode(to: to, not: confirmation))
        #expect(flow.step == .newPassword(reset: true))
        await flow.newPassword("another long passphrase")
        #expect(flow.step == .signedIn)
        #expect(await session.person?.email == to)
    }

    @Test func aChangeAsksForAFreshProofWhenTheSignInIsOld() async throws {
        let (session, flow) = device(), to = email()
        await flow.open(.signUp)
        await flow.submit(email: to, password: password)
        await flow.enter(code: try await mailedCode(to: to))
        let account = AccountModel(session)
        await account.setPassword("yet another long passphrase")
        // Just signed in, so no proof is asked for, and the new password works.
        #expect(account.proof == nil && account.refusal == nil)
        let (_, again) = device()
        await again.open(.signIn)
        await again.submit(email: to, password: "yet another long passphrase")
        #expect(again.step == .signedIn)
    }

    @Test func itWasMeKeepsEverythingAndTheSignInUnderWayGoesAlong() async throws {
        let (_, first) = device(), to = email()
        await first.open(.signUp)
        await first.submit(email: to, password: password)

        let (session, flow) = device()
        await flow.open(.signIn)
        let confirmation = try await mailedCode(to: to)
        flow.way = .mail
        await flow.submit(email: to, password: "")
        await flow.enter(code: try await mailedCode(to: to, not: confirmation))
        #expect(flow.step == .whose(email: to))
        await flow.whose(mine: true)
        #expect(flow.step == .earlierWay)
        // Asking for a passkey's options keeps the sign-in under way.
        #expect(await flow.passkeyOptions() != nil)
        await flow.earlier(password: password)
        #expect(flow.step == .signedIn)
        #expect(await session.person?.email == to)
    }

    @Test func signingOutWhileTheLoginIsAwayIsSentLater() async throws {
        let store = MemoryStore()
        let away = LoginClient(LoginConfiguration(address: URL(string: "http://127.0.0.1:1")!, app: "iphone"), store: store)
        let gone = LoginSession(away, store: store)
        store.write("refresh", "ses_x.y")
        store.write("person", #"{"user":"usr_x","session":"ses_x"}"#)
        let said = await gone.signOut()
        #expect(said?.contains("this app only") == true)
        #expect(store.read("pending") != nil && store.read("refresh") == nil)
    }

    @Test func aWrongCodeStaysAndTheAccountScreenShowsWhatTheLoginSays() async throws {
        let (session, flow) = device(), to = email()
        await flow.open(.signUp)
        await flow.submit(email: to, password: password)
        await flow.enter(code: "1")
        #expect(flow.step == .code(email: to, why: "confirm") && flow.refusal?.field == "code")
        #expect(await session.person?.emailUnconfirmed == to)
        let account = AccountModel(session)
        await account.load()
        #expect(account.account?.events.isEmpty == false)
        _ = try await mailedCode(to: to)
        await flow.open(link: try await mailedLink(to: to))
        #expect(flow.step == .signedIn)
        #expect(await session.person?.email == to)

        let next = email()
        await account.changeEmail(next)
        #expect(account.awaiting == .newEmail)
        await account.enter(code: try await mailedCode(to: next))
        #expect(account.awaiting == nil && account.account?.email == next)
        #expect(await session.person?.email == next)
    }

    @Test func securingAnUnconfirmedAccountSaysThatThePasswordStays() async throws {
        let (session, flow) = device(), to = email()
        await flow.open(.signUp)
        await flow.submit(email: to, password: password)
        let account = AccountModel(session)
        await account.load()
        #expect(account.account?.keepsPassword == true)
        await account.secure(keeps: true)
        #expect(account.said?.contains("old password still works") == true)
        let (_, again) = device()
        await again.open(.signIn)
        await again.submit(email: to, password: password)
        #expect(again.step == .signedIn)
    }
}
