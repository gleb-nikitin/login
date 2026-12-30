// Never run on Apple hardware. The account screen inside the app; a change that needs a fresh proof asks for it here.
#if canImport(SwiftUI) && canImport(AuthenticationServices)
import SwiftUI
import CoreImage.CIFilterBuiltins
import LoginKit

@MainActor final class AccountBox: ObservableObject {
    let model: AccountModel
    init(_ session: LoginSession) {
        model = AccountModel(session)
        model.onChange = { [weak self] in self?.objectWillChange.send() }
    }
}

/// A web app of the company that this app may open signed in.
public struct WebApp: Sendable, Identifiable {
    public var title: String
    /// Its name in the login's settings.
    public var app: String
    public var id: String { app }
    public init(title: String, app: String) {
        self.title = title
        self.app = app
    }
}

public struct AccountView: View {
    private let options: LoginOptions
    private let webApps: [WebApp]
    @StateObject private var box: AccountBox
    @State private var name = ""
    @State private var email = ""
    @State private var password = ""
    @State private var code = ""
    @State private var proofPassword = ""
    @State private var proofCode = ""
    @State private var signedOut: String?
    /// The account as the question before "Secure my account" shows it, while that question is up.
    @State private var securing: AccountInfo?
    @State private var closing = false
    @Environment(\.openURL) private var openURL
    private let sheets = Authorization()
    private let browser = BrowserRound()
    /// The providers this app may offer to connect.
    @State private var offered: [String] = []

    public init(session: LoginSession, options: LoginOptions = LoginOptions(), webApps: [WebApp] = []) {
        _box = StateObject(wrappedValue: AccountBox(session))
        self.options = options
        self.webApps = webApps
    }

    private var model: AccountModel { box.model }
    private func act(_ work: @escaping @MainActor () async -> Void) { Task { await work() } }
    /// A press that sends what was typed: passwords and codes are not kept after it (R-APP-6).
    private func send(_ work: @escaping @MainActor () async -> Void) {
        Task {
            await work()
            code = ""
            proofPassword = ""
            proofCode = ""
            if !model.holdsPassword { password = "" }
        }
    }

    public var body: some View {
        Form {
            if let closed = model.closedUntil {
                Text("Your account is closed. It will be deleted on \(closed.formatted(date: .long, time: .omitted)). Sign in before then to keep it.")
            } else if model.proof != nil {
                proofSection
            } else if let account = model.account {
                sections(account)
            } else {
                ProgressView()
                if let refusal = model.refusal { Note(text: refusal.say) }
            }
        }
        .formStyle(.grouped)
        .alert("Secure my account?", isPresented: Binding(get: { securing != nil }, set: { if !$0 { securing = nil } }), presenting: securing) { shown in
            Button("Secure my account") { act { await model.secure(keeps: shown.keepsPassword) } }
            Button("Cancel", role: .cancel) {}
        } message: { shown in
            Text(shown.secureSays)
        }
        .alert("Close your account?", isPresented: $closing) {
            Button("Close account", role: .destructive) { act { await model.close() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(AccountModel.closeSays)
        }
        .refreshable { await model.load() }
        .tint(options.tint)
        .task {
            await model.load()
            name = model.account?.name ?? ""
            guard case .done(let done) = await model.session.client.call("/api/ways") else { return }
            let ids = done["ways"].list.compactMap { $0["id"].text }
            // In an app from Apple's store Google and Facebook never stand without Apple (rule 4.8).
            offered = ids.filter { $0 == "apple" || (ids.contains("apple") && ($0 == "google" || $0 == "facebook")) }
        }
    }

    @ViewBuilder private var proofSection: some View {
        Section("Confirm it’s you") {
            if let refusal = model.refusal, refusal.field == nil { Note(text: refusal.say) }
            if model.proofAsks == "second_step" {
                CodeField(label: "Code from your authenticator app", text: $proofCode, note: model.refusal?.field == "code" ? model.refusal?.say : nil)
                Primary(title: "Confirm") { send { _ = await model.prove("/api/sign-in/second-step", .object(["code": .string(proofCode)])) } }
            } else {
                if model.proof?.ways.contains("password") == true {
                    PasswordField(label: "Password", text: $proofPassword, note: model.refusal?.field == "password" ? model.refusal?.say : nil)
                    Primary(title: "Confirm") { send { _ = await model.prove("/api/sign-in/password", .object(["password": .string(proofPassword)])) } }
                }
                if model.proof?.ways.contains("mail") == true {
                    Secondary(title: "Email me a code") { act { _ = await model.prove("/api/sign-in/code", .object([:])) } }
                    CodeField(text: $proofCode, note: model.refusal?.field == "code" ? model.refusal?.say : nil)
                    Primary(title: "Continue") { send { _ = await model.prove("/api/code", .object(["code": .string(proofCode)])) } }
                }
                if model.proof?.ways.contains("passkey") == true {
                    Secondary(title: "Use a passkey") {
                        act {
                            guard case .done(let done) = await model.prove("/api/passkey/options", .object([:])),
                                  let credential = await sheets.passkey(done["options"]) else { return }
                            _ = await model.prove("/api/passkey/verify", .object(["credential": credential]))
                        }
                    }
                }
                ForEach((model.proof?.ways ?? []).filter { ["google", "apple", "facebook"].contains($0) }, id: \.self) { provider in
                    Secondary(title: "Continue with \(provider.capitalized)") { act { await prove(with: provider) } }
                }
            }
            Secondary(title: "Back to account") { model.cancelProof() }
        }
    }

    @ViewBuilder private func sections(_ a: AccountInfo) -> some View {
        if let only = a.onlyWay { Text(only) }
        if let said = model.said ?? signedOut { Text(said) }
        if let refusal = model.refusal { Note(text: refusal.say) }
        Section("Name") {
            TextField("Name", text: $name)
            Button("Save name") { act { await model.rename(name) } }
        }
        Section("Email") {
            Text(a.email ?? a.emailUnconfirmed ?? "No email address.")
            if a.emailUnconfirmed != nil {
                Text("Confirm your email. Until you do, whoever owns that mailbox can take this account.").font(.footnote)
                Button("Send the confirmation mail") { act { await model.confirmEmail() } }
            }
            EmailField(text: $email, hints: Hints(), note: model.warnings.first { $0.field == "email" }?.say)
            Button(a.email == nil && a.emailUnconfirmed == nil ? "Add an email" : "Change email") {
                act { await model.changeEmail(email, accept: model.warnings.isEmpty ? [] : ["doubtful_email"]) }
            }
            if model.awaiting != nil {
                CodeField(text: $code)
                Button(model.awaiting == .newEmail ? "Change email" : "Confirm email") { send { await model.enter(code: code) } }
            }
        }
        Section("Password") {
            PasswordField(label: a.hasPassword ? "New password" : "Password", text: $password, new: true, note: model.warnings.first { $0.field == "password" }?.say)
            Button(!model.warnings.isEmpty ? "Continue anyway" : a.hasPassword ? "Change password" : "Set password") {
                send { await model.setPassword(password, accept: model.warnings.isEmpty ? [] : ["short_password", "common_password"]) }
            }
        }
        Section("Passkeys") {
            ForEach(a.passkeys) { key in
                LabeledContent(key.label) { Button("Remove") { act { await model.removePasskey(key.id) } } }
            }
            Button("Add a passkey") {
                act {
                    guard let options = await model.passkeyOptions(), let made = await sheets.newPasskey(options) else { return }
                    await model.addPasskey(made, label: a.email ?? "Passkey")
                }
            }
        }
        authenticatorSection(a)
        if !a.providers.isEmpty || !offered.isEmpty {
            Section("Connected accounts") {
                ForEach(a.providers, id: \.self) { provider in
                    LabeledContent(provider.capitalized) { Button("Remove") { act { await model.removeProvider(provider) } } }
                }
                ForEach(offered.filter { !a.providers.contains($0) }, id: \.self) { provider in
                    Button("Connect \(provider.capitalized)") { act { await connect(provider) } }
                }
            }
        }
        Section("Where you’re signed in") {
            ForEach(a.devices) { device in
                LabeledContent(device.label) {
                    if device.current { Text("This device").foregroundStyle(.secondary) } else { Button("Sign out") { act { await model.endDevice(device.id) } } }
                }
            }
        }
        Section("Recent activity") {
            ForEach(Array(a.events.prefix(20).enumerated()), id: \.offset) { Text($0.element) }
        }
        if !webApps.isEmpty {
            Section("Open on the web") {
                ForEach(webApps) { web in
                    Button("Open \(web.title)") {
                        act {
                            // Works once, within a minute: the browser arrives signed in.
                            if case .done(let done) = await model.session.call("/api/web/pass", .object(["app": .string(web.app)])),
                               let url = done["url"].text.flatMap(URL.init(string:)) { openURL(url) }
                        }
                    }
                }
            }
        }
        Section {
            Button("Sign out") { act { signedOut = await model.session.signOut() } }
            Button("Sign out on all devices") { act { signedOut = await model.session.signOut(everywhere: true) } }
        }
        Section("Safety") {
            if let changed = a.changedSays { Note(text: changed) }
            Button("Secure my account") { securing = a }
            Button("Close account", role: .destructive) { closing = true }
        }
    }

    @ViewBuilder private func authenticatorSection(_ a: AccountInfo) -> some View {
        Section("Authenticator app") {
            if let setup = model.authenticator {
                Text("Scan this with your app, or copy the key.")
                if let picture = qr(setup.uri) { Image(decorative: picture, scale: 1).interpolation(.none).resizable().frame(width: 200, height: 200) }
                Text(setup.secret).font(.body.monospaced()).textSelection(.enabled)
                Button("Open in authenticator app") { if let url = URL(string: setup.uri) { openURL(url) } }
                CodeField(label: "Code from the app", text: $code)
                Button("Turn on") { send { await model.confirmAuthenticator(code) } }
            } else if a.authenticatorOn {
                Text(a.secondStep ? "On. A sign-in with your password also asks for its code." : "On. It gets you back in if you lose the other ways.")
                Button(a.secondStep ? "Turn the second step off" : "Turn the second step on") { act { await model.secondStep(!a.secondStep) } }
                Button("Set the app up again") { act { await model.startAuthenticator() } }
                Button("Remove the app") { act { await model.removeAuthenticator() } }
            } else {
                Text("A way back if you lose your mailbox or password.")
                Button("Set up authenticator app") { act { await model.startAuthenticator() } }
            }
        }
    }

    private func connect(_ provider: String) async {
        if provider == "apple", let begun = await model.connect(provider, challenge: nil, returning: nil), let nonce = begun.nonce {
            guard let got = await sheets.apple(nonce: nonce) else { return }
            await model.connected("/api/provider/token", .object([("signIn", .string(begun.signIn)), ("token", .string(got.token)), ("code", got.code.map(JSON.string))]))
            return
        }
        guard let returning = options.returnURL else { return }
        let verifier = Verifier()
        guard let begun = await model.connect(provider, challenge: verifier.challenge, returning: returning.absoluteString), let url = begun.url,
              let code = await browser.open(url, returning: returning) else { return }
        await model.connected("/api/provider/return", .object(["signIn": .string(begun.signIn), "code": .string(code), "verifier": .string(verifier.secret)]))
    }

    /// A fresh proof by a provider already connected.
    private func prove(with provider: String) async {
        if provider == "apple", case .done(let done) = await model.prove("/api/provider/start", .object(["provider": .string(provider)])), let nonce = done["nonce"].text {
            guard let got = await sheets.apple(nonce: nonce) else { return }
            _ = await model.prove("/api/provider/token", .object([("token", .string(got.token)), ("code", got.code.map(JSON.string))]))
            return
        }
        guard let returning = options.returnURL else { return }
        let verifier = Verifier()
        guard case .done(let done) = await model.prove("/api/provider/start", .object(["provider": .string(provider), "challenge": .string(verifier.challenge), "return": .string(returning.absoluteString)])),
              let url = done["url"].text.flatMap(URL.init(string:)), let code = await browser.open(url, returning: returning) else { return }
        _ = await model.prove("/api/provider/return", .object(["code": .string(code), "verifier": .string(verifier.secret)]))
    }

    private func qr(_ text: String) -> CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        guard let image = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)) else { return nil }
        return CIContext().createCGImage(image, from: image.extent)
    }
}
#endif
