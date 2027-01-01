// Never run on Apple hardware. The fields, each with one line of room under it, and the buttons the screens share.
#if canImport(SwiftUI)
import SwiftUI
import LoginKit

/// A warning or a refusal stands under its field, in room kept for it.
struct Note: View {
    var text: String?
    var use: (() -> Void)? = nil
    var signIn: (() -> Void)? = nil
    var body: some View {
        Group {
            if let use, let text { Button(text, action: use).buttonStyle(.borderless) }
            else if let signIn, let text {
                HStack(spacing: 6) {
                    Text(text)
                    Button("Sign in", action: signIn).buttonStyle(.borderless)
                }
            }
            else { Text(text ?? " ") }
        }
        .font(.footnote)
        .foregroundStyle(Look.alarm)
        .lineLimit(2)
        .frame(maxWidth: .infinity, minHeight: 18, alignment: .leading)
    }
}

/// A field is pressed into the surface; its edge turns to the alarm colour with a warning, to the tint with the cursor.
private struct FieldShape: ViewModifier {
    var warned: Bool
    var focused: Bool
    var trailing: CGFloat = 20
    @Environment(\.loginOptions) private var options

    func body(content: Content) -> some View {
        content
            .textFieldStyle(.plain)
            .padding(.leading, 20)
            .padding(.trailing, trailing)
            .padding(.vertical, 5)
            .frame(minHeight: Look.tall)
            .pressedIn(Look.pill, fill: Look.field)
            .overlay(Look.pill.strokeBorder(warned ? Look.alarm : focused ? options.tint : Look.edge, lineWidth: focused ? 2 : 1))
            .contentShape(Look.pill)
    }
}

/// The words inside an empty field, dark enough to read on it.
private func inside(_ label: String) -> Text { Text(label).foregroundColor(Look.soft) }

/// The account's name.
struct NameField: View {
    @Binding var text: String
    var note: String?
    /// A change of this takes the cursor out.
    var leave = 0
    @FocusState private var focused: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            TextField("Name", text: $text, prompt: inside("Name"))
                .focused($focused)
                .modifier(FieldShape(warned: note != nil, focused: focused))
                .onTapGesture { focused = true }
                .onChange(of: leave) { focused = false }
            Note(text: note)
        }
    }
}

struct EmailField: View {
    @Binding var text: String
    var hints: Hints
    var note: String?
    var signIn: (() -> Void)?
    var left: ((String) -> Void)?
    var leave = 0
    @State private var hint: Hints.Hint?
    @FocusState private var focused: Bool

    init(text: Binding<String>, hints: Hints, note: String? = nil, signIn: (() -> Void)? = nil, left: ((String) -> Void)? = nil,
         leave: Int = 0) {
        self.leave = leave
        _text = text
        self.hints = hints
        self.note = note
        self.signIn = signIn
        self.left = left
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            TextField("Email", text: $text, prompt: inside("Email"))
                .textContentType(.username)
                .autocorrectionDisabled()
                #if os(iOS)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                #endif
                .focused($focused)
                .modifier(FieldShape(warned: note != nil || hint != nil, focused: focused))
                .onTapGesture { focused = true }
                .onChange(of: focused) { if !focused { hint = hints.email(text); left?(text) } }
                .onChange(of: text) { hint = nil }
                .onChange(of: leave) { focused = false }
            Note(text: note ?? hint?.say, use: note == nil ? hint?.use.map { fix in { text = fix } } : nil, signIn: signIn)
        }
    }
}

/// Shown by default; the eye hides it.
struct PasswordField: View {
    var label: String
    @Binding var text: String
    var new = false
    var hints = Hints()
    var note: String?
    var left: ((String) -> Void)?
    @State private var shown = true
    @FocusState private var focused: Bool

    init(label: String, text: Binding<String>, new: Bool = false, hints: Hints = Hints(), note: String? = nil,
         left: ((String) -> Void)? = nil) {
        self.label = label
        _text = text
        self.new = new
        self.hints = hints
        self.note = note
        self.left = left
    }

    var body: some View {
        let said = note ?? (new ? hints.password(text)?.say : nil)
        return VStack(alignment: .leading, spacing: 2) {
            HStack {
                Group {
                    if shown { TextField(label, text: $text, prompt: inside(label)) } else { SecureField(label, text: $text, prompt: inside(label)) }
                }
                .textContentType(new ? .newPassword : .password)
                .autocorrectionDisabled()
                .focused($focused)
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                Button { shown.toggle() } label: { Image(systemName: shown ? "eye.slash" : "eye") }
                    .buttonStyle(EyeStyle())
                    .help(shown ? "Hide password" : "Show password")
                    .accessibilityLabel(shown ? "Hide password" : "Show password")
            }
            .modifier(FieldShape(warned: said != nil, focused: focused, trailing: 5))
            .onTapGesture { focused = true }
            Note(text: said)
        }
        .onChange(of: focused) { if !focused { left?(text) } }
    }
}

/// The eye: a small round raised button inside the field.
private struct EyeStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(Look.soft)
            .frame(width: 40, height: 40)
            .raised(Circle(), fill: configuration.isPressed ? Look.field : Look.surface, depth: 0.4)
            .contentShape(Circle())
    }
}

struct CodeField: View {
    var label = "Code"
    @Binding var text: String
    var note: String?
    @FocusState private var focused: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            TextField(label, text: $text, prompt: inside(label))
                .textContentType(.oneTimeCode)
                #if os(iOS)
                .keyboardType(.numberPad)
                #endif
                .font(.title2.monospacedDigit())
                .focused($focused)
                .modifier(FieldShape(warned: note != nil, focused: focused))
                .onTapGesture { focused = true }
            Note(text: note)
        }
    }
}

/// A button that answers its press: until the work is done it says what it is doing and takes no second press.
struct Press<Content: View>: View {
    var title: String
    var role: ButtonRole?
    var action: @MainActor () async -> Void
    /// Draws the button; given the working words, or nil at rest.
    var content: (String?) -> Content
    /// Asked once the work is done: what happened, or nil where nothing did. With words, "Saving…" stays for two seconds
    /// from the press; the wait is the screen's alone.
    var outcome: (@MainActor () -> String?)?
    /// The words come to stand on the button by themselves (a save). Otherwise it says them, then its own words again.
    var rests: Bool
    @State private var working: String?
    @State private var answer: String?
    @Environment(\.accessibilityReduceMotion) private var still

    init(_ title: String, role: ButtonRole? = nil, rests: Bool = false, outcome: (@MainActor () -> String?)? = nil,
         action: @escaping @MainActor () async -> Void, @ViewBuilder content: @escaping (String?) -> Content) {
        self.title = title
        self.role = role
        self.rests = rests
        self.outcome = outcome
        self.action = action
        self.content = content
    }

    var body: some View {
        Button(role: role) {
            guard working == nil, answer == nil else { return }
            let doing = workingTitle(title)
            working = doing == title ? doing : "\(doing)…"
            let shown = ContinuousClock.now + .seconds(2)
            if doing != title { AccessibilityNotification.Announcement(doing).post() }
            Task { @MainActor in
                await action()
                guard let word = outcome?() else { working = nil; return }
                try? await Task.sleep(until: shown, clock: .continuous)
                working = nil
                AccessibilityNotification.Announcement(word).post()
                guard !rests else { return }
                answer = word
                try? await Task.sleep(for: .seconds(2))
                answer = nil
            }
        } label: {
            HStack(spacing: 8) {
                content(working ?? answer)
                if working != nil && working != title && !still { ProgressView().controlSize(.small).accessibilityHidden(true) }
            }
        }
        // Words about what happened are not an offer to do it: no press until the button says what it does again.
        .disabled(answer != nil)
    }
}

struct Primary: View {
    var title: String
    var busy = false
    var action: @MainActor () async -> Void
    var body: some View {
        Press(title, action: action) { Text($0 ?? title).frame(maxWidth: .infinity) }
            .buttonStyle(SoftStyle(kind: .main))
            .keyboardShortcut(.defaultAction)
            .disabled(busy)
    }
}

struct Secondary: View {
    var title: String
    /// What cannot be taken back is written in the alarm colour.
    var destructive = false
    /// Nothing to do yet, as "Saved": flat, and takes no press.
    var resting = false
    var rests = false
    var outcome: (@MainActor () -> String?)?
    var action: @MainActor () async -> Void
    var body: some View {
        Press(title, role: destructive ? .destructive : nil, rests: rests, outcome: outcome, action: action) {
            Text($0 ?? title).foregroundStyle(destructive ? Look.alarm : resting ? Look.soft : Look.ink).frame(maxWidth: .infinity)
        }
        .buttonStyle(SoftStyle())
        .disabled(resting)
    }
}

/// Every step past the first screen says where it goes back to.
struct BackButton: View {
    var to: String
    var action: () -> Void
    var body: some View {
        Button(action: action) { Label("Back to \(to)", systemImage: "chevron.left") }
            .buttonStyle(SoftStyle(kind: .low, small: true))
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// "Sign in with" and the name; the provider's own mark, unaltered.
struct WayLabel: View {
    var verb: String
    var name: String
    var logo: String?
    var symbol: String?
    var twoLines: Bool
    /// The login's own ways below the form of a narrow screen; the button still tells a screen reader the whole phrase.
    var nameOnly = false
    /// Said in place of the name while the press is answered.
    var working: String?

    var body: some View {
        HStack(spacing: 10) {
            if let logo { Image(logo, bundle: .module).renderingMode(.original).resizable().scaledToFit().frame(width: 20, height: 20) }
            else if let symbol { Image(systemName: symbol).frame(width: 20) }
            if let working {
                Text(working).lineLimit(1).minimumScaleFactor(0.8)
            } else if nameOnly {
                Text(name).lineLimit(1).minimumScaleFactor(0.8)
            } else if twoLines {
                VStack(alignment: .leading, spacing: 0) {
                    Text(verb).font(.caption2)
                    Text(name)
                }
                .multilineTextAlignment(.leading)
            } else {
                Text("\(verb) \(name)").lineLimit(1).minimumScaleFactor(0.8)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, minHeight: 32)
    }
}
#endif
