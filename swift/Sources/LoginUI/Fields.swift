// Never run on Apple hardware. The fields, each with one line of room under it, and the buttons the screens share.
#if canImport(SwiftUI)
import SwiftUI
import LoginKit

/// A warning or a refusal stands under its field, in room kept for it.
struct Note: View {
    var text: String?
    var use: (() -> Void)? = nil
    var body: some View {
        Group {
            if let use, let text { Button(text, action: use).buttonStyle(.borderless) }
            else { Text(text ?? " ") }
        }
        .font(.footnote)
        .foregroundStyle(.red)
        .lineLimit(2)
        .frame(maxWidth: .infinity, minHeight: 18, alignment: .leading)
    }
}

struct EmailField: View {
    @Binding var text: String
    var hints: Hints
    var note: String?
    @State private var hint: Hints.Hint?
    @FocusState private var focused: Bool

    init(text: Binding<String>, hints: Hints, note: String? = nil) {
        _text = text
        self.hints = hints
        self.note = note
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            TextField("Email", text: $text)
                .textContentType(.username)
                .autocorrectionDisabled()
                #if os(iOS)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                #endif
                .textFieldStyle(.roundedBorder)
                .focused($focused)
                .onChange(of: focused) { if !focused { hint = hints.email(text) } }
                .onChange(of: text) { hint = nil }
            Note(text: note ?? hint?.say, use: hint?.use.map { fix in { text = fix } })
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
    @State private var shown = true

    init(label: String, text: Binding<String>, new: Bool = false, hints: Hints = Hints(), note: String? = nil) {
        self.label = label
        _text = text
        self.new = new
        self.hints = hints
        self.note = note
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Group {
                    if shown { TextField(label, text: $text) } else { SecureField(label, text: $text) }
                }
                .textContentType(new ? .newPassword : .password)
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                Button { shown.toggle() } label: { Image(systemName: shown ? "eye.slash" : "eye") }
                    .buttonStyle(.borderless)
                    .help(shown ? "Hide password" : "Show password")
                    .accessibilityLabel(shown ? "Hide password" : "Show password")
            }
            .textFieldStyle(.roundedBorder)
            Note(text: note ?? (new ? hints.password(text)?.say : nil))
        }
    }
}

struct CodeField: View {
    var label = "Code"
    @Binding var text: String
    var note: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            TextField(label, text: $text)
                .textContentType(.oneTimeCode)
                #if os(iOS)
                .keyboardType(.numberPad)
                #endif
                .textFieldStyle(.roundedBorder)
                .font(.title2.monospacedDigit())
            Note(text: note)
        }
    }
}

struct Primary: View {
    var title: String
    var busy = false
    var action: () -> Void
    var body: some View {
        Button(action: action) { Text(title).frame(maxWidth: .infinity) }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .keyboardShortcut(.defaultAction)
            .disabled(busy)
    }
}

struct Secondary: View {
    var title: String
    var action: () -> Void
    var body: some View {
        Button(action: action) { Text(title).frame(maxWidth: .infinity) }.buttonStyle(.bordered).controlSize(.large)
    }
}

/// Every step past the first screen says where it goes back to.
struct BackButton: View {
    var to: String
    var action: () -> Void
    var body: some View {
        Button(action: action) { Label("Back to \(to)", systemImage: "chevron.left") }.buttonStyle(.borderless).frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// "Sign in with" and the name; the provider's own mark, unaltered.
struct WayLabel: View {
    var verb: String
    var name: String
    var logo: String?
    var symbol: String?
    var twoLines: Bool

    var body: some View {
        HStack(spacing: 8) {
            if let logo { Image(logo, bundle: .module).resizable().scaledToFit().frame(width: 18, height: 18) }
            else if let symbol { Image(systemName: symbol).frame(width: 18) }
            if twoLines {
                VStack(alignment: .leading, spacing: 0) {
                    Text(verb).font(.caption2)
                    Text(name)
                }
            } else {
                Text("\(verb) \(name)").lineLimit(1).minimumScaleFactor(0.8)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, minHeight: 32)
    }
}
#endif
