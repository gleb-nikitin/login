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

/// A part of the account's card, under its heading, with a line above it.
private struct Part<Content: View>: View {
    var title: String?
    var first: Bool
    var content: Content
    init(_ title: String? = nil, first: Bool = false, @ViewBuilder content: () -> Content) {
        self.title = title
        self.first = first
        self.content = content()
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !first { Divider().overlay(Look.line).padding(.vertical, 4) }
            if let title { Text(title).font(.headline).accessibilityAddTraits(.isHeader) }
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A name and what can be done with it, on one line.
private struct Row<Content: View>: View {
    var label: String
    var content: Content
    init(_ label: String, @ViewBuilder content: () -> Content) {
        self.label = label
        self.content = content()
    }
    var body: some View {
        HStack(spacing: 12) {
            Text(label)
            Spacer(minLength: 0)
            content
        }
    }
}

private struct RowButton: View {
    var title: String
    var action: () -> Void
    init(_ title: String, action: @escaping () -> Void) {
        self.title = title
        self.action = action
    }
    var body: some View { Button(title, action: action).buttonStyle(SoftStyle(kind: .low, small: true)) }
}

/// The account's parts, one open at a time.
private enum Area: String, CaseIterable, Identifiable {
    case profile = "Profile", ways = "Ways to sign in", devices = "Devices", security = "Security"
    var id: String { rawValue }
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
    /// The open part. None: a narrow screen shows the list, a wide one the first part beside it.
    @State private var area: Area?
    @State private var confirmCode = ""
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var width
    private var wide: Bool { width == .regular }
    #else
    private let wide = true
    #endif
    @Environment(\.openURL) private var openURL
    private let sheets = Authorization()
    private let browser = BrowserRound()
    @State private var hints = Hints()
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
            confirmCode = ""
            // While a fresh proof is asked for, the change it waits for still has this password to be warned about.
            if !model.holdsPassword && model.proof == nil { password = "" }
        }
    }

    public var body: some View {
        ScrollView {
            screen
                .frame(maxWidth: wide ? 760 : 520)
                .padding()
                .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .loginPage(options)
        #if os(iOS)
        .toolbarBackground(Look.ground, for: .navigationBar)
        .toolbarColorScheme(.light, for: .navigationBar)
        #endif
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
        .onChange(of: password) { model.edited("password", password) }
        .onChange(of: email) { model.edited("email", email) }
        .onChange(of: code) { model.edited("code", code) }
        .onChange(of: confirmCode) { model.edited("code", confirmCode) }
        .onChange(of: proofPassword) { model.edited("password", proofPassword) }
        .onChange(of: proofCode) { model.edited("code", proofCode) }
        .refreshable { await model.load() }
        .task {
            await model.load()
            name = model.account?.name ?? ""
            guard case .done(let done) = await model.session.client.call("/api/ways") else { return }
            hints = Hints(done["hints"])
            let ids = done["ways"].list.compactMap { $0["id"].text }
            // In an app from Apple's store Google and Facebook never stand without Apple (rule 4.8).
            offered = shownIds(ids, hidden: options.hidden).filter { $0 == "apple" || (ids.contains("apple") && ($0 == "google" || $0 == "facebook")) }
        }
    }

    private func card<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 14, content: content)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(20)
            .loginCard(radius: options.cornerRadius)
    }

    @ViewBuilder private var screen: some View {
        if let closed = model.closedUntil {
            card { Text("Your account is closed. It will be deleted on \(closed.formatted(date: .long, time: .omitted)). Sign in before then to keep it.") }
        } else if model.proof != nil {
            card { proofSection }
        } else if let account = model.account {
            VStack(alignment: .leading, spacing: 18) {
                if !wide && area != nil { BackButton(to: "account") { turn(to: nil) } }
                pending(account)
                if wide {
                    HStack(alignment: .top, spacing: 24) {
                        list.frame(width: 210)
                        part(area ?? .profile, account)
                    }
                } else if let area {
                    part(area, account)
                } else {
                    list
                }
            }
        } else {
            card {
                ProgressView().frame(maxWidth: .infinity)
                if let refusal = model.refusal { Note(text: refusal.say) }
            }
        }
    }

    private func turn(to next: Area?) {
        area = next
        password = ""
        code = ""
        signedOut = nil
        model.clearSaid()
    }

    /// The parts to open, and the company's web apps under them.
    private var list: some View {
        VStack(spacing: 14) {
            ForEach(Area.allCases) { item in
                let on = wide && item == (area ?? .profile)
                Button { turn(to: item) } label: {
                    HStack {
                        Text(item.rawValue)
                        Spacer(minLength: 8)
                        if !wide { Image(systemName: "chevron.right").accessibilityHidden(true) }
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(SoftStyle(kind: on ? .chosen : .raised))
                .accessibilityAddTraits(on ? .isSelected : [])
            }
            if !webApps.isEmpty {
                Text("Open on the web").font(.headline).frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                ForEach(webApps) { web in
                    Secondary(title: "Open \(web.title)") {
                        act {
                            // Works once, within a minute: the browser arrives signed in.
                            if case .done(let done) = await model.session.call("/api/web/pass", .object(["app": .string(web.app)])),
                               let url = done["url"].text.flatMap(URL.init(string:)) { openURL(url) }
                        }
                    }
                }
            }
        }
    }

    /// What asks for an action stands above the parts, whichever is open.
    @ViewBuilder private func pending(_ a: AccountInfo) -> some View {
        if let only = a.onlyWay { Text(only) }
        if a.emailUnconfirmed != nil {
            Text("Confirm your email. Until you do, whoever owns that mailbox can take this account.")
            Secondary(title: "Send the confirmation mail") { act { await model.confirmEmail() } }
            if let says = model.sendSays { Note(text: says) }
            if model.awaiting == .confirm {
                CodeField(text: $confirmCode, note: model.codeSays)
                Secondary(title: "Confirm email") { send { await model.enter(code: confirmCode) } }
            }
        }
    }

    private func part(_ area: Area, _ a: AccountInfo) -> some View {
        card {
            Text(area.rawValue).font(.title3.bold()).accessibilityAddTraits(.isHeader)
            if let said = model.said ?? signedOut ?? model.offered { Text(said) }
            // What stands at its own field is not said twice.
            if let refusal = model.refusal, model.codeSays == nil, model.sendSays == nil, !atField(refusal, area) { Note(text: refusal.say) }
            switch area {
            case .profile: profileParts(a)
            case .ways: wayParts(a)
            case .devices: deviceParts(a)
            case .security: safetyParts(a)
            }
        }
    }

    /// The new password and the setup's code say their own refusal.
    private func atField(_ refusal: Answer.Refusal, _ area: Area) -> Bool {
        (area == .ways && (refusal.field == "password" || (refusal.field == "code" && model.authenticator != nil)))
            || (area == .profile && refusal.field == "email")
    }

    @ViewBuilder private var proofSection: some View {
        // A hidden way is left out, unless nothing else could prove it: nobody is locked out of their own account.
        let all = model.proof?.ways ?? []
        let left = shownIds(all, hidden: options.hidden)
        let ways = left.isEmpty ? all : left
        Part("Confirm it’s you", first: true) {
            if let refusal = model.refusal, refusal.field == nil { Note(text: refusal.say) }
            if model.proofAsks == "second_step" {
                CodeField(label: "Code from your authenticator app", text: $proofCode, note: model.refusal?.field == "code" ? model.refusal?.say : nil)
                Primary(title: "Confirm") { send { _ = await model.prove("/api/sign-in/second-step", .object(["code": .string(proofCode)])) } }
            } else {
                if ways.contains("password") {
                    PasswordField(label: "Password", text: $proofPassword, note: model.refusal?.field == "password" ? model.refusal?.say : nil)
                    Primary(title: "Confirm") { send { _ = await model.prove("/api/sign-in/password", .object(["password": .string(proofPassword)])) } }
                }
                if ways.contains("mail") {
                    Secondary(title: "Email me a code") { act { _ = await model.prove("/api/sign-in/code", .object([:])) } }
                    CodeField(text: $proofCode, note: model.refusal?.field == "code" ? model.refusal?.say : nil)
                    Primary(title: "Continue") { send { _ = await model.prove("/api/code", .object(["code": .string(proofCode)])) } }
                }
                if ways.contains("passkey") {
                    Secondary(title: "Use a passkey") {
                        act {
                            guard case .done(let done) = await model.prove("/api/passkey/options", .object([:])),
                                  let credential = await sheets.passkey(done["options"]) else { return }
                            _ = await model.prove("/api/passkey/verify", .object(["credential": credential]))
                        }
                    }
                }
                ForEach(ways.filter { ["google", "apple", "facebook"].contains($0) }, id: \.self) { provider in
                    Secondary(title: "Continue with \(provider.capitalized)") { act { await prove(with: provider) } }
                }
            }
            Secondary(title: "Back to account") { password = ""; model.cancelProof() }
        }
    }

    @ViewBuilder private func profileParts(_ a: AccountInfo) -> some View {
        Part("Name", first: true) {
            NameField(text: $name)
            Secondary(title: "Save name") { act { await model.rename(name) } }
        }
        Part("Email") {
            Text(a.email ?? a.emailUnconfirmed ?? "No email address.")
            EmailField(text: $email, hints: hints, note: model.warnings.first { $0.field == "email" }?.say
                       ?? (model.refusal?.field == "email" ? model.refusal?.say : nil))
            Secondary(title: a.email == nil && a.emailUnconfirmed == nil ? "Add an email" : "Change email") {
                act { await model.changeEmail(email, accept: model.warnings.isEmpty ? [] : ["doubtful_email"]) }
            }
            if model.awaiting == .newEmail {
                if let says = model.undoSays { Text(says).font(.footnote).foregroundStyle(Look.soft) }
                CodeField(text: $code, note: model.codeSays)
                Secondary(title: "Change email") { send { await model.enter(code: code) } }
            }
        }
    }

    @ViewBuilder private func wayParts(_ a: AccountInfo) -> some View {
        let passwords = !options.hidden.contains("password")
        if passwords {
            Part("Password", first: true) {
                PasswordField(label: a.hasPassword ? "New password" : "Password", text: $password, new: true, hints: hints,
                              note: model.warnings.first { $0.field == "password" }?.say ?? (model.refusal?.field == "password" ? model.refusal?.say : nil))
                Secondary(title: !model.warnings.isEmpty ? "Continue anyway" : a.hasPassword ? "Change password" : "Set password") {
                    send { await model.setPassword(password, accept: model.warnings.isEmpty ? [] : ["short_password", "common_password"]) }
                }
            }
        }
        // A hidden way takes nothing new; what the account already has can still be removed.
        if !options.hidden.contains("passkey") || !a.passkeys.isEmpty {
            Part("Passkeys", first: !passwords) {
                ForEach(a.passkeys) { key in
                    Row(key.label) { RowButton("Remove") { act { await model.removePasskey(key.id) } } }
                }
                if !options.hidden.contains("passkey") {
                    Secondary(title: "Add a passkey") {
                        act {
                            guard let options = await model.passkeyOptions(), let made = await sheets.newPasskey(options) else { return }
                            await model.addPasskey(made, label: a.email ?? "Passkey")
                        }
                    }
                }
            }
        }
        authenticatorSection(a)
        if !a.providers.isEmpty || !offered.isEmpty {
            Part("Connected accounts") {
                ForEach(a.providers, id: \.self) { provider in
                    Row(provider.capitalized) { RowButton("Remove") { act { await model.removeProvider(provider) } } }
                }
                ForEach(offered.filter { !a.providers.contains($0) }, id: \.self) { provider in
                    Secondary(title: "Connect \(provider.capitalized)") { act { await connect(provider) } }
                }
            }
        }
    }

    @ViewBuilder private func deviceParts(_ a: AccountInfo) -> some View {
        Part("Where you’re signed in", first: true) {
            ForEach(a.devices) { device in
                Row(device.label) {
                    if device.current { Text("This device").foregroundStyle(Look.soft) } else { RowButton("Sign out") { act { await model.endDevice(device.id) } } }
                }
            }
        }
        Part {
            Secondary(title: "Sign out") { act { signedOut = await model.session.signOut() } }
            Secondary(title: "Sign out on all devices") { act { signedOut = await model.session.signOut(everywhere: true) } }
        }
    }

    @ViewBuilder private func safetyParts(_ a: AccountInfo) -> some View {
        Part("Recent activity", first: true) {
            ForEach(Array(a.events.prefix(20).enumerated()), id: \.offset) { Text($0.element) }
        }
        Part {
            if let changed = a.changedSays { Note(text: changed) }
            Secondary(title: "Secure my account") { securing = a }
            Secondary(title: "Close account", destructive: true) { closing = true }
        }
    }

    @ViewBuilder private func authenticatorSection(_ a: AccountInfo) -> some View {
        Part("Authenticator app") {
            if let setup = model.authenticator {
                Text("Scan this with your app, or copy the key.")
                if let picture = qr(setup.uri) {
                    // White around the code, so that it scans.
                    Image(decorative: picture, scale: 1).interpolation(.none).resizable().frame(width: 200, height: 200)
                        .padding(12).background(Color.white, in: RoundedRectangle(cornerRadius: 16)).frame(maxWidth: .infinity)
                }
                Text(setup.secret).font(.body.monospaced()).textSelection(.enabled)
                Secondary(title: "Open in authenticator app") { if let url = URL(string: setup.uri) { openURL(url) } }
                CodeField(label: "Code from the app", text: $code, note: model.refusal?.field == "code" ? model.refusal?.say : nil)
                Secondary(title: "Turn on") { send { await model.confirmAuthenticator(code) } }
                Secondary(title: "Cancel") { code = ""; model.cancelAuthenticator() }
            } else if a.authenticatorOn {
                Text(a.secondStep ? "On. A sign-in with your password also asks for its code." : "On. It gets you back in if you lose the other ways.")
                Secondary(title: a.secondStep ? "Turn the second step off" : "Turn the second step on") { act { await model.secondStep(!a.secondStep) } }
                Secondary(title: "Set the app up again") { act { await model.startAuthenticator() } }
                Secondary(title: "Remove the app") { act { await model.removeAuthenticator() } }
            } else {
                Text("A way back if you lose your mailbox or password.")
                Secondary(title: "Set up authenticator app") { act { await model.startAuthenticator() } }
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
