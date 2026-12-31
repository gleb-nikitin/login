// Never run on Apple hardware. Sign-in, sign-up and recovery inside the app: `SignInFlow` decides, this only draws it.
#if canImport(SwiftUI) && canImport(AuthenticationServices)
import SwiftUI
import LoginKit

@MainActor final class SignInModel: ObservableObject {
    let flow: SignInFlow
    init(_ session: LoginSession) {
        flow = SignInFlow(session)
        flow.onChange = { [weak self] in self?.objectWillChange.send() }
    }
}

/// Show it while nobody is signed in. `LoginSession.onChange` tells the app when somebody is.
public struct LoginView: View {
    private let session: LoginSession
    private let options: LoginOptions
    @Environment(\.scenePhase) private var scenePhase
    private let onSignedIn: () -> Void
    @StateObject private var model: SignInModel
    @State private var email = ""
    @State private var password = ""
    @State private var code = ""
    @State private var forgot = false
    /// Counts presses on a way below the form of a narrow screen, to bring the form back into view.
    @State private var toForm = 0
    private let sheets = Authorization()
    private let browser = BrowserRound()
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var width
    private var wide: Bool { width == .regular }
    #else
    private let wide = true
    #endif

    public init(session: LoginSession, options: LoginOptions = LoginOptions(), onSignedIn: @escaping () -> Void = {}) {
        self.session = session
        _model = StateObject(wrappedValue: SignInModel(session))
        self.options = options
        self.onSignedIn = onSignedIn
    }

    private var flow: SignInFlow { model.flow }
    private var up: Bool { flow.side == .signUp }
    private var verb: String { up ? "Sign up with" : "Sign in with" }

    public var body: some View {
        ScrollViewReader { scroll in
            ScrollView {
                VStack(spacing: 12) {
                    if flow.showsSides && !forgot { sides }
                    card {
                        if let notice = flow.notice { Text(notice).font(.callout) }
                        screen
                    }
                    if flow.step == .form && !forgot && !up { Button("Forgot password?") { forgot = true; flow.reset() }.buttonStyle(.borderless) }
                    // A narrow screen has the other ways below, clear of the form and of the keyboard.
                    if !wide && flow.step == .form && !forgot && !flow.listedWays(narrow: true).isEmpty {
                        card { list(twoLines: false) }
                    }
                }
                .id("top")
                .frame(maxWidth: wide ? 620 : 400)
                .padding()
                .frame(maxWidth: .infinity)
            }
            .onChange(of: toForm) { withAnimation { scroll.scrollTo("top", anchor: .top) } }
        }
        .tint(options.tint)
        .task { await flow.open(.signIn) }
        // Back in front: a sign-out that could not reach the login goes now.
        .onChange(of: scenePhase) { if scenePhase == .active { act { await session.sendPending() } } }
        .onOpenURL { url in Task { await flow.open(link: url) } }
        .onChange(of: flow.step) {
            code = ""
            password = ""
            if flow.step != .form { forgot = false }
            if flow.step == .signedIn { onSignedIn() }
        }
    }

    private func card<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(spacing: 12, content: content)
            .padding(20)
            .background(.background, in: RoundedRectangle(cornerRadius: options.cornerRadius))
            .overlay(RoundedRectangle(cornerRadius: options.cornerRadius).strokeBorder(.separator))
    }

    private var sides: some View {
        Picker("", selection: Binding(get: { flow.side }, set: { side in Task { password = ""; await flow.open(side) } })) {
            Text("Sign in").tag(Side.signIn)
            Text("Sign up").tag(Side.signUp)
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .frame(maxWidth: 300)
    }

    /// The sentence under a field, or the one that belongs to no field.
    private func note(_ field: String) -> String? {
        flow.warnings.first { $0.field == field }?.say ?? (flow.refusal?.field == field ? flow.refusal?.say : nil)
    }
    @ViewBuilder private var loose: some View {
        if let refusal = flow.refusal, refusal.field == nil { Note(text: refusal.say) }
        if let also = flow.refusal?.also ?? flow.warnings.compactMap(\.more).first { Text(also).font(.footnote).foregroundStyle(.secondary) }
    }
    private func act(_ work: @escaping @MainActor () async -> Void) { Task { await work() } }
    /// A press that sends what was typed: the password and the code are not kept after it (R-APP-6).
    private func send(_ work: @escaping @MainActor () async -> Void) {
        Task {
            await work()
            code = ""
            if !flow.holdsPassword { password = "" }
        }
    }
    private func title(_ text: String) -> some View { Text(text).font(.title3.bold()).multilineTextAlignment(.center) }
    private func back(_ to: String = "sign in") -> BackButton { BackButton(to: to) { forgot = false; flow.reset() } }

    @ViewBuilder private var screen: some View {
        if forgot && flow.step == .form {
            forgotScreen
        } else {
            switch flow.step {
            case .form: form
            case .closed:
                title("New accounts are closed")
                BackButton(to: "sign in") { act { await flow.open(.signIn) } }
            case .code(let to, let why): codeScreen(to, why)
            case .create(let to):
                back()
                title("No account yet")
                Text("There is no account with this address yet: \(to)")
                loose
                Primary(title: "Create account", busy: flow.busy) { act { await flow.createAccount() } }
                Secondary(title: "Use another address") { flow.reset() }
            case .whose(let to):
                back()
                title("Is this account yours?")
                Text("An account with this address already exists, and nobody has confirmed it. If you made it, everything stays.")
                Text(to).bold()
                Primary(title: "It was me", busy: flow.busy) { act { await flow.whose(mine: true) } }
                Text("If you didn’t make it, its password and other ways in are removed and the account is yours.").font(.footnote)
                Secondary(title: "It was someone else") { act { await flow.whose(mine: false) } }
            case .earlierWay:
                back()
                title("Type the password you set")
                PasswordField(label: "Password", text: $password, note: note("password"))
                loose
                Primary(title: "It was me", busy: flow.busy) { send { await flow.earlier(password: password) } }
                Secondary(title: "Use a passkey") { act { await signWithPasskey() } }
                ForEach(flow.shownWays.filter { $0.group == 3 }) { way in wayButton(way.id, twoLines: false) }
                Text("No longer have it? It goes, with any other way in. Your account stays.").font(.footnote)
                Secondary(title: "I don’t remember it") { act { await flow.whose(mine: false) } }
            case .newPassword(let reset):
                back()
                title("Choose a new password")
                Text(reset ? "You’ll be signed out everywhere else." : "The old ways to sign in are removed.")
                PasswordField(label: "New password", text: $password, new: true, hints: flow.hints, note: note("password"))
                loose
                if flow.warnings.isEmpty {
                    Primary(title: reset ? "Save and sign in" : "Save password", busy: flow.busy) { send { await flow.newPassword(password) } }
                } else {
                    Primary(title: "Choose another") { password = "" }
                    Secondary(title: "Continue anyway") { send { await flow.continueAnyway(email: email, password: password) } }
                }
                if !reset { Secondary(title: "Skip") { act { await flow.newPassword(nil) } } }
            case .secondStep:
                back()
                title("Code from your authenticator app")
                CodeField(label: "Six digits", text: $code, note: note("code"))
                loose
                Primary(title: "Sign in", busy: flow.busy) { send { await flow.secondStep(code: code) } }
                Secondary(title: "Email me a code instead") { act { await flow.resend() } }
            case .keep:
                back()
                title("Keep your account?")
                Text("This account is closed and will be deleted.")
                loose
                Primary(title: "Keep my account", busy: flow.busy) { act { await flow.keep(true) } }
                Secondary(title: "Leave it closed") { act { await flow.keep(false) } }
            case .addEmail(let suggested):
                back()
                title("Add your email")
                Text("A second way in, if you lose the other one.")
                EmailField(text: $email, hints: flow.hints, note: note("email")).onAppear { email = suggested }
                loose
                Primary(title: flow.warnings.isEmpty ? "Add email" : "Continue anyway", busy: flow.busy) {
                    act {
                        if flow.warnings.isEmpty { await flow.addEmail(email) } else { await flow.continueAnyway(email: email, password: "") }
                    }
                }
                Secondary(title: "Skip") { act { await flow.addEmail(nil) } }
            case .authenticator:
                BackButton(to: "forgot password") { flow.reset(); forgot = true }
                title("Use your authenticator app")
                EmailField(text: $email, hints: flow.hints, note: note("email"))
                CodeField(label: "Code from the app", text: $code, note: note("code"))
                loose
                Primary(title: "Sign in", busy: flow.busy) { send { await flow.authenticatorBack(email: email, code: code) } }
            case .showCode(let shown):
                title("Type this code where you started")
                Text(shown).font(.largeTitle.monospacedDigit()).textSelection(.enabled)
                Text("This link was not asked for in this app, so it does not sign in here.")
                Secondary(title: "Back to \(flow.shownCodeBack)") { flow.leaveShownCode() }
            case .signedIn:
                title("You’re signed in")
            }
        }
    }

    @ViewBuilder private var forgotScreen: some View {
        back()
        title("Forgot your password?")
        Text("We’ll email you a link to choose a new one.")
        EmailField(text: $email, hints: flow.hints, note: note("email"))
        loose
        Primary(title: "Send the link", busy: flow.busy) { act { await flow.forgot(email: email) } }
        Secondary(title: "Use my authenticator app") { forgot = false; flow.useAuthenticator() }
    }

    @ViewBuilder private func codeScreen(_ to: String, _ why: String?) -> some View {
        if why == "confirm" { BackButton(to: "account") { act { await flow.later() } } } else { back(why == "reset" ? "forgot password" : "sign in") }
        title("Check your mail")
        switch why {
        case "common_password": Text("Many people use this password, so on a new device we also ask for a code. We sent it to \(to). It works for 10 minutes.")
        case "reset": Text("If there is an account for \(to), we sent it a link and a code to choose a new password. They work for 30 minutes.")
        case "provider": Text("\(to) already has an account here. We sent it a link and a code: use either one to connect. They work for 10 minutes.")
        default: Text("We sent a link and a code to \(to).")
        }
        CodeField(text: $code, note: note("code"))
        loose
        Primary(title: why == "confirm" ? "Confirm email" : why == "reset" ? "Continue" : up ? "Create account" : "Sign in", busy: flow.busy) {
            send { await flow.enter(code: code) }
        }
        Secondary(title: "Send again") { act { await flow.resend() } }
        if why == "confirm" { Secondary(title: "Later") { act { await flow.later() } } }
    }

    // MARK: the first screen

    @ViewBuilder private var form: some View {
        if wide {
            HStack(alignment: .top, spacing: 20) {
                list(twoLines: !options.oneLine).frame(width: 190)
                Divider()
                chosen.padding(.horizontal, 16)
            }
        } else {
            chosen
        }
    }

    private func list(twoLines: Bool) -> some View {
        let ways = flow.listedWays(narrow: !wide)
        return VStack(spacing: 6) {
            ForEach(Array(ways.enumerated()), id: \.element.id) { index, way in
                if index > 0 && ways[index - 1].group != way.group { Spacer().frame(height: 10) }
                wayButton(way.id, twoLines: twoLines)
            }
        }
    }

    @ViewBuilder private func wayButton(_ id: String, twoLines: Bool) -> some View {
        switch id {
        case "password", "mail":
            let mine: WayIn = id == "password" ? .password : .mail
            Button {
                flow.pick(mine)
                if !wide { toForm += 1 }
            } label: {
                WayLabel(verb: verb, name: id == "password" ? "Password" : "Email code", symbol: id == "password" ? "key" : "envelope", twoLines: twoLines)
            }
            .buttonStyle(.bordered)
            .tint(flow.passkeyPane == nil && flow.way == mine ? options.tint : .secondary)
        case "passkey":
            Button { pickPasskey() } label: { WayLabel(verb: verb, name: "Passkey", symbol: "person.badge.key", twoLines: twoLines) }
                .buttonStyle(.bordered).tint(flow.passkeyPane != nil ? options.tint : .secondary)
                .disabled(flow.passkeyPane == .asking)
        default:
            Button { act { await signWith(id) } } label: { WayLabel(verb: verb, name: id.capitalized, logo: id, twoLines: twoLines) }
                .buttonStyle(.bordered).tint(.secondary)
        }
    }

    /// What stands beside the list, or above it on a narrow screen: the fields, or the passkey's answer.
    @ViewBuilder private var chosen: some View {
        if let pane = flow.passkeyPane {
            VStack(spacing: 8) {
                switch pane {
                case .asking:
                    Text("Your device asks for your passkey.").font(.footnote).foregroundStyle(.secondary)
                case .ended(let say):
                    Note(text: say)
                    Primary(title: "Try again") { pickPasskey() }
                }
            }
            .frame(maxWidth: .infinity)
        } else {
            fields
        }
    }

    private var fields: some View {
        VStack(spacing: 8) {
            EmailField(text: $email, hints: flow.hints, note: note("email"))
            if flow.way == .password {
                PasswordField(label: "Password", text: $password, new: up, hints: flow.hints, note: note("password"))
            } else {
                Text("We email you a link and a code.\nNo password needed.").font(.footnote).foregroundStyle(.secondary)
            }
            loose
            if flow.warnings.isEmpty {
                Primary(title: flow.way == .mail ? (up ? "Send sign-up link" : "Send sign-in link") : (up ? "Create account" : "Sign in"), busy: flow.busy) {
                    send { await flow.submit(email: email, password: flow.way == .password ? password : "") }
                }
            } else {
                if flow.warnings.contains(where: { $0.field == "password" }) { Primary(title: "Choose another") { password = "" } }
                Secondary(title: "Continue anyway") { send { await flow.continueAnyway(email: email, password: password) } }
            }
        }
    }

    // MARK: passkeys and providers

    private func pickPasskey() {
        if !wide { toForm += 1 }
        act { await flow.signInWithPasskey { await sheets.passkey($0) } }
    }

    private func signWithPasskey() async {
        guard let options = await flow.passkeyOptions(), let credential = await sheets.passkey(options) else { return }
        await flow.passkey(credential)
    }

    /// Apple's own sheet where the app is set up for it; otherwise, and for the others, the system's browser.
    private func signWith(_ provider: String) async {
        if provider == "apple", let begun = await flow.provider("apple"), let nonce = begun.nonce {
            if let got = await sheets.apple(nonce: nonce) { await flow.providerToken(got.token, code: got.code, name: got.name) }
            return
        }
        guard let returning = options.returnURL else { return }
        let verifier = Verifier()
        guard let begun = await flow.provider(provider, challenge: verifier.challenge, returning: returning.absoluteString), let url = begun.url,
              let code = await browser.open(url, returning: returning) else { return }
        await flow.providerReturn(code: code, verifier: verifier.secret)
    }
}
#endif
