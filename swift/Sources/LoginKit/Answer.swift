// The one shape of every answer (done, ask, no) and what a form shows after it.
import Foundation

public enum Answer: Sendable, Equatable {
    case done(JSON)
    /// `body` is the whole answer: `signIn`, `warnings`, `why` and the rest.
    case ask(String, JSON)
    /// A ready sentence for the user. `field` says under which field it belongs.
    case no(Refusal)

    public struct Refusal: Sendable, Equatable {
        public var code: String
        public var say: String
        public var also: String?
        public var field: String?
        /// Seconds until a limit opens again.
        public var wait: Int?
    }

    public init(_ body: JSON) {
        if body["done"].exists { self = .done(body["done"]) }
        else if let ask = body["ask"].text { self = .ask(ask, body) }
        else if let code = body["no"].text {
            var say = body["say"].text ?? "Something went wrong. Try again."
            // `{time}` stands for the moment `at`, in the user's own zone.
            if let at = body["at"].integer {
                let when = Date(timeIntervalSince1970: Double(at) / 1000)
                say = say.replacingOccurrences(of: "{time}", with: DateFormatter.localizedString(from: when, dateStyle: .medium, timeStyle: .short))
            }
            self = .no(Refusal(code: code, say: say, also: body["also"].text, field: body["field"].text, wait: body["wait"].integer))
        } else {
            self = .no(Refusal(code: "invalid", say: "Something went wrong. Try again."))
        }
    }
}

/// What a form shows after an answer, by the names `cases.json` uses. Every kit gives the same.
public struct Shows: Equatable, Sendable {
    public var screen: String
    /// The field a warning or a refusal stands under.
    public var under: String?
    public init(_ screen: String, under: String? = nil) {
        self.screen = screen
        self.under = under
    }

    /// The field each call is made from.
    private static let fields = ["/api/sign-in/password": "password", "/api/sign-in/new-password": "password", "/api/sign-in/code": "email",
                                 "/api/code": "code", "/api/authenticator/sign-in": "code", "/api/account/confirm/code": "code"]

    public static func after(_ path: String, _ answer: Answer) -> Shows {
        switch answer {
        case .done(let done):
            if path == "/api/ways" { return Shows(done["signUp"].flag ? "form" : "closed") }
            if done["account"].exists { return Shows("account") }
            if done["deleteAt"].exists { return Shows("closed_account") }
            if done["qr"].exists { return Shows("authenticator") }
            // A new account is in at once, and waits for the mailed code on the same screen.
            if path == "/api/sign-up", done["session"]["offer"].text == "confirm_email" { return Shows("confirm") }
            return Shows("done")
        case .ask(let ask, let body):
            if ask == "accept" { return Shows("accept", under: body["warnings"].list.first?["field"].text ?? fields[path]) }
            return Shows(ask)
        case .no(let refusal):
            if refusal.code == "signed_out" { return Shows("signed_out") }
            // A refusal of what was just typed stands under it, also where the answer names no field.
            return Shows("message", under: refusal.field ?? (["limit", "wrong", "link_over", "codes_stopped"].contains(refusal.code) ? fields[path] : nil))
        }
    }
}
