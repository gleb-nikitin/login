// Never run on Apple hardware. Sign-in, sign-up and recovery inside the app: `SignInFlow` decides, this only draws it.
#if canImport(SwiftUI) && canImport(AuthenticationServices)
import SwiftUI
import LoginKit

@MainActor final class SignInModel: ObservableObject {
    let flow: SignInFlow
    init(_ session: LoginSession, hidden: Set<String>) {
        flow = SignInFlow(session)
        flow.hidden = hidden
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
        _model = StateObject(wrappedValue: SignInModel(session, hidden: options.hidden))
        self.options = options
        self.onSignedIn = onSignedIn
    }

    private var flow: SignInFlow { model.flow }
    private var up: Bool { flow.side == .signUp }
    private var verb: String { up ? "Sign up with" : "Sign in with" }

    public var body: some View {
        ScrollViewReader { scroll in
            ScrollView {
                VStack(spacing: 18) {
                    if flow.showsSides && !forgot { sides }
                    card {
                        if let notice = flow.notice {
                            Text(notice).font(.callout).frame(maxWidth: .infinity).padding(14)
                                .pressedIn(RoundedRectangle(cornerRadius: 16, style: .continuous), fill: Look.field)
                        }
                        screen
                    }
                    // Without the password there is none to forget; the way back with an authenticator app stays.
                    if flow.step == .form && !forgot && !up {
                        Button(options.hidden.contains("password") ? "Can’t get in?" : "Forgot password?") { forgot = true; flow.reset() }
                            .buttonStyle(SoftStyle(kind: .low, small: true))
                    }
                    // A narrow screen has the other ways below, clear of the form and of the keyboard.
                    if !wide && flow.step == .form && !forgot && flow.showsFields && !flow.listedWays(narrow: true).isEmpty {
                        waysBelow
                    }
                }
                .id("top")
                .frame(maxWidth: wide ? (options.oneLine ? 700 : 640) : 400)
                .padding()
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: toForm) { withAnimation { scroll.scrollTo("top", anchor: .top) } }
        }
        .loginPage(options)
        .task { await flow.open(.signIn) }
        // Back in front: a sign-out that could not reach the login goes now.
        .onChange(of: scenePhase) { if scenePhase == .active { act { await session.sendPending() } } }
        // "Check your mail" while in front: at once on each return, then every 3 seconds, and anew for each new mail.
        .task(id: flow.listens && scenePhase == .active ? flow.mailedUntil : nil) {
            if scenePhase == .active { await flow.listen() }
        }
        .onOpenURL { url in Task { await flow.open(link: url) } }
        .onChange(of: email) { flow.edited("email", email) }
        .onChange(of: password) { flow.edited("password", password) }
        .onChange(of: code) { flow.edited("code", code) }
        .onChange(of: flow.step) {
            code = ""
            password = ""
            if flow.step != .form { forgot = false }
            if flow.step == .signedIn { onSignedIn() }
        }
    }

    private func card<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(spacing: 12, content: content)
            .frame(maxWidth: .infinity)
            .padding(wide ? 24 : 18)
            .loginCard(radius: options.cornerRadius)
    }

    /// One control with two sides: the side you are on is pushed down into the track, the other stands raised.
    private var sides: some View {
        HStack(spacing: 6) {
            sideButton(.signIn, "Sign in")
            sideButton(.signUp, "Sign up")
        }
        .padding(5)
        .pressedIn(RoundedRectangle(cornerRadius: Look.tall / 2 + 5, style: .continuous), fill: Look.field)
        .overlay(RoundedRectangle(cornerRadius: Look.tall / 2 + 5, style: .continuous).strokeBorder(Look.edge))
        .frame(maxWidth: 400)
        .accessibilityElement(children: .contain)
    }

    private func sideButton(_ side: Side, _ name: String) -> some View {
        let on = flow.side == side
        return Button {
            guard !on else { return }
            // What was typed stays in the fields; the sign-up side has not judged it yet.
            Task {
                await flow.open(side)
                await flow.leave("email", email)
                await flow.leave("password", password)
            }
        } label: {
            Text(name).font(on ? .headline : .body).frame(maxWidth: .infinity)
        }
        .buttonStyle(SoftStyle(kind: on ? .chosen : .low))
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    /// The sentence under a field, or the one that belongs to no field.
    private func note(_ field: String) -> String? {
        flow.warnings.first { $0.field == field }?.say ?? (flow.refusal?.field == field ? flow.refusal?.say : flow.early(field))
    }
    @ViewBuilder private var loose: some View {
        if let refusal = flow.refusal, refusal.field == nil { Note(text: refusal.say) }
        if let also = flow.refusal?.also ?? flow.warnings.compactMap(\.more).first { Text(also).font(.footnote).foregroundStyle(Look.soft) }
    }
    private func act(_ work: @escaping @MainActor () async -> Void) { Task { await work() } }
    /// A press that sends what was typed: the password and the code are not kept after it (R-APP-6).
    private func send(_ work: @MainActor () async -> Void) async {
        await work()
        code = ""
        if !flow.holdsPassword { password = "" }
    }
    private func title(_ text: String) -> some View {
        Text(text).font(.title3.bold()).multilineTextAlignment(.center).accessibilityAddTraits(.isHeader)
    }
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
                Primary(title: "Create account", busy: flow.busy) { await flow.createAccount() }
                Secondary(title: "Use another address") { flow.reset() }
            case .whose(let to):
                back()
                title("Is this account yours?")
                Text("An account with this address already exists, and nobody has confirmed it. If you made it, everything stays.")
                Text(to).bold()
                Primary(title: "It was me", busy: flow.busy) { await flow.whose(mine: true) }
                Text("If you didn’t make it, its password and other ways in are removed and the account is yours.").font(.footnote)
                Secondary(title: "It was someone else") { await flow.whose(mine: false) }
            case .earlierWay:
                back()
                title("Type the password you set")
                PasswordField(label: "Password", text: $password, note: note("password"))
                loose
                Primary(title: "It was me", busy: flow.busy) { await send { await flow.earlier(password: password) } }
                if flow.offeredWays.contains(where: { $0.id == "passkey" }) { Secondary(title: "Use a passkey") { await signWithPasskey() } }
                ForEach(flow.offeredWays.filter { $0.group == 3 }) { way in wayButton(way.id, twoLines: false) }
                Text("No longer have it? It goes, with any other way in. Your account stays.").font(.footnote)
                Secondary(title: "I don’t remember it") { await flow.whose(mine: false) }
            case .newPassword(let reset):
                back()
                title("Choose a new password")
                Text(reset ? "You’ll be signed out everywhere else." : "The old ways to sign in are removed.")
                PasswordField(label: "New password", text: $password, new: true, hints: flow.hints, note: note("password"))
                loose
                if flow.warnings.isEmpty {
                    Primary(title: reset ? "Save and sign in" : "Save password", busy: flow.busy) { await send { await flow.newPassword(password) } }
                } else {
                    Primary(title: "Choose another") { password = ""; flow.drop("password") }
                    Secondary(title: "Continue anyway") { await send { await flow.continueAnyway(email: email, password: password) } }
                }
                if !reset { Secondary(title: "Skip") { await flow.newPassword(nil) } }
            case .secondStep:
                back()
                title("Code from your authenticator app")
                CodeField(label: "Six digits", text: $code, note: note("code"))
                loose
                Primary(title: "Sign in", busy: flow.busy) { await send { await flow.secondStep(code: code) } }
                Secondary(title: "Email me a code instead") { await flow.resend() }
            case .keep:
                back()
                title("Keep your account?")
                Text("This account is closed and will be deleted.")
                loose
                Primary(title: "Keep my account", busy: flow.busy) { await flow.keep(true) }
                Secondary(title: "Leave it closed") { await flow.keep(false) }
            case .addEmail(let suggested):
                back()
                title("Add your email")
                Text("A second way in, if you lose the other one.")
                EmailField(text: $email, hints: flow.hints, note: note("email")).onAppear { email = suggested }
                loose
                Primary(title: flow.warnings.isEmpty ? "Add email" : "Continue anyway", busy: flow.busy) {
                    if flow.warnings.isEmpty { await flow.addEmail(email) } else { await flow.continueAnyway(email: email, password: "") }
                }
                Secondary(title: "Skip") { await flow.addEmail(nil) }
            case .authenticator:
                BackButton(to: options.hidden.contains("password") ? "sign in" : "forgot password") { flow.reset(); forgot = !options.hidden.contains("password") }
                title("Use your authenticator app")
                EmailField(text: $email, hints: flow.hints, note: note("email"))
                CodeField(label: "Code from the app", text: $code, note: note("code"))
                loose
                Primary(title: "Sign in", busy: flow.busy) { await send { await flow.authenticatorBack(email: email, code: code) } }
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
        if options.hidden.contains("password") {
            title("Can’t get in?")
        } else {
            title("Forgot your password?")
            Text("We’ll email you a link to choose a new one.")
            EmailField(text: $email, hints: flow.hints, note: note("email"))
            loose
            Primary(title: "Send the link", busy: flow.busy) { await flow.forgot(email: email) }
        }
        Secondary(title: "Use my authenticator app") { forgot = false; flow.useAuthenticator() }
    }

    @ViewBuilder private func codeScreen(_ to: String, _ why: String?) -> some View {
        if why == "confirm" { BackButton(to: "account") { act { await flow.later() } } }
        else if why == "reset" { BackButton(to: "forgot password") { flow.reset(); forgot = true } }
        else { back() }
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
            await send { await flow.enter(code: code) }
        }
        Secondary(title: "Send again") { await flow.resend() }
        if let sent = flow.sent { Text(sent).font(.footnote).foregroundStyle(Look.soft) }
        if why == "confirm" { Secondary(title: "Later") { await flow.later() } }
    }

    // MARK: the first screen

    @ViewBuilder private var form: some View {
        if flow.noWayIn { Note(text: "This app shows no way to \(up ? "sign up" : "sign in"). Check LoginOptions.hidden.") }
        if !flow.showsFields {
            // With the fields hidden, a login that could not be reached leaves nothing else: say so and offer another try.
            if flow.ways.isEmpty {
                if let refusal = flow.refusal {
                    Note(text: refusal.say)
                    Secondary(title: "Try again") { await flow.open(flow.side) }
                } else { ProgressView() }
            }
            // Only buttons are left: they stand in the card, with the passkey's answer under them.
            list(twoLines: wide && !options.oneLine)
            if flow.passkeyPane != nil { chosen }
        } else if wide {
            HStack(alignment: .top, spacing: 20) {
                list(twoLines: !options.oneLine).frame(width: options.oneLine ? 250 : 200)
                Divider().overlay(Look.line)
                chosen.padding(.leading, 16).padding(.trailing, 8)
            }
        } else {
            chosen
        }
    }

    private func list(twoLines: Bool) -> some View {
        let ways = flow.listedWays(narrow: !wide)
        return VStack(spacing: 12) {
            ForEach(Array(ways.enumerated()), id: \.element.id) { index, way in
                if index > 0 && ways[index - 1].group != way.group { Spacer().frame(height: 4) }
                wayButton(way.id, twoLines: twoLines)
            }
        }
    }

    /// The other ways of a narrow screen, on the page itself: the login's own by name, the emailed code and the passkey
    /// side by side while they fit; then the providers.
    private var waysBelow: some View {
        let ids = flow.listedWays(narrow: true).map(\.id)
        let pair = ids.filter { $0 == "mail" || $0 == "passkey" }
        let others = ids.filter { !["password", "mail", "passkey"].contains($0) }
        return VStack(spacing: 14) {
            if ids.contains("password") { wayButton("password", twoLines: false, nameOnly: true) }
            if !pair.isEmpty {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 14) { ForEach(pair, id: \.self) { wayButton($0, twoLines: false, nameOnly: true) } }
                    VStack(spacing: 14) { ForEach(pair, id: \.self) { wayButton($0, twoLines: false, nameOnly: true) } }
                }
            }
            if !others.isEmpty {
                VStack(spacing: 14) { ForEach(others, id: \.self) { wayButton($0, twoLines: false) } }
                    .padding(.top, 8)
            }
        }
    }

    @ViewBuilder private func wayButton(_ id: String, twoLines: Bool, nameOnly: Bool = false) -> some View {
        switch id {
        case "password", "mail":
            let mine: WayIn = id == "password" ? .password : .mail
            let name = id == "password" ? "Password" : "Email code"
            let on = flow.passkeyPane == nil && flow.way == mine
            Button {
                flow.pick(mine)
                if !wide { toForm += 1 }
            } label: {
                WayLabel(verb: verb, name: name, symbol: id == "password" ? "key" : "envelope", twoLines: twoLines, nameOnly: nameOnly)
            }
            .buttonStyle(SoftStyle(kind: on ? .chosen : .raised))
            .accessibilityLabel("\(verb) \(name)")
            .accessibilityAddTraits(on ? .isSelected : [])
        case "passkey":
            let on = flow.passkeyPane != nil
            Button { pickPasskey() } label: { WayLabel(verb: verb, name: "Passkey", symbol: "person.badge.key", twoLines: twoLines, nameOnly: nameOnly) }
                .buttonStyle(SoftStyle(kind: on ? .chosen : .raised))
                .accessibilityLabel("\(verb) Passkey")
                .accessibilityAddTraits(on ? .isSelected : [])
                .disabled(flow.passkeyPane == .asking)
        default:
            Press("\(verb) \(id.capitalized)", action: { await signWith(id) }) { WayLabel(verb: verb, name: id.capitalized, logo: id, twoLines: twoLines, working: $0) }
                .buttonStyle(SoftStyle())
                .accessibilityLabel("\(verb) \(id.capitalized)")
        }
    }

    /// What stands beside the list, or above it on a narrow screen: the fields, or the passkey's answer.
    @ViewBuilder private var chosen: some View {
        if let pane = flow.passkeyPane {
            VStack(spacing: 8) {
                switch pane {
                case .asking:
                    Text("Your device asks for your passkey.").font(.footnote).foregroundStyle(Look.soft)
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
            // A taken address has one press to sign in, which keeps what was typed.
            EmailField(text: $email, hints: flow.hints, note: note("email"),
                       signIn: flow.addressTaken ? { act { await flow.open(.signIn) } } : nil,
                       left: { typed in act { await flow.leave("email", typed) } })
            if flow.way == .password {
                PasswordField(label: "Password", text: $password, new: up, hints: flow.hints, note: note("password"),
                              left: { typed in act { await flow.leave("password", typed) } })
            } else {
                Text("We email you a link and a code.\nNo password needed.").font(.footnote).foregroundStyle(Look.soft)
            }
            loose
            if flow.warnings.isEmpty {
                Primary(title: flow.way == .mail ? (up ? "Send sign-up link" : "Send sign-in link") : (up ? "Create account" : "Sign in"), busy: flow.busy) {
                    await send { await flow.submit(email: email, password: flow.way == .password ? password : "") }
                }
            } else {
                if flow.warnings.contains(where: { $0.field == "password" }) { Primary(title: "Choose another") { password = ""; flow.drop("password") } }
                Secondary(title: "Continue anyway") { await send { await flow.continueAnyway(email: email, password: password) } }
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
