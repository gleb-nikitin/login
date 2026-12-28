// Never run on Apple hardware. The system's sheets: passkeys, Sign in with Apple, and the browser a provider needs.
#if canImport(AuthenticationServices)
import AuthenticationServices
import CryptoKit
import LoginKit
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

private func base64url(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
}
private func bytes(_ text: String) -> Data {
    var s = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while s.count % 4 != 0 { s += "=" }
    return Data(base64Encoded: s) ?? Data()
}

@MainActor private func keyWindow() -> ASPresentationAnchor {
    #if canImport(UIKit)
    return UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first(where: \.isKeyWindow) ?? ASPresentationAnchor()
    #else
    return NSApplication.shared.keyWindow ?? ASPresentationAnchor()
    #endif
}

/// The secret a browser round keeps, and what the login gets of it.
public struct Verifier: Sendable {
    public let secret: String
    public let challenge: String
    public init() {
        var random = SystemRandomNumberGenerator()
        secret = base64url(Data((0..<32).map { _ in UInt8.random(in: .min ... .max, using: &random) }))
        challenge = base64url(Data(SHA256.hash(data: Data(secret.utf8))))
    }
}

/// One authorization at a time; nil when the person closed the sheet, which is no error.
@MainActor final class Authorization: NSObject, @preconcurrency ASAuthorizationControllerDelegate, @preconcurrency ASAuthorizationControllerPresentationContextProviding {
    private var waiting: CheckedContinuation<ASAuthorization?, Never>?

    private func run(_ request: ASAuthorizationRequest) async -> ASAuthorization? {
        await withCheckedContinuation { continuation in
            waiting = continuation
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            controller.performRequests()
        }
    }
    func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        waiting?.resume(returning: authorization)
        waiting = nil
    }
    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        waiting?.resume(returning: nil)
        waiting = nil
    }
    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor { keyWindow() }

    private func response(_ id: Data, _ fields: [(String, JSON?)]) -> JSON {
        .object([("id", .string(base64url(id))), ("rawId", .string(base64url(id))), ("type", "public-key"),
                 ("response", .object(fields)), ("clientExtensionResults", .object([:]))])
    }

    /// Signs the login's challenge with a passkey of this domain.
    func passkey(_ options: JSON) async -> JSON? {
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: options["rpId"].text ?? "")
        let request = provider.createCredentialAssertionRequest(challenge: bytes(options["challenge"].text ?? ""))
        request.userVerificationPreference = .required
        guard let found = await run(request)?.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion else { return nil }
        return response(found.credentialID, [
            ("clientDataJSON", .string(base64url(found.rawClientDataJSON))), ("authenticatorData", .string(base64url(found.rawAuthenticatorData))),
            ("signature", .string(base64url(found.signature))), ("userHandle", .string(base64url(found.userID))),
        ])
    }

    func newPasskey(_ options: JSON) async -> JSON? {
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: options["rp"]["id"].text ?? "")
        let request = provider.createCredentialRegistrationRequest(
            challenge: bytes(options["challenge"].text ?? ""), name: options["user"]["name"].text ?? "", userID: bytes(options["user"]["id"].text ?? ""))
        request.userVerificationPreference = .required
        guard let made = await run(request)?.credential as? ASAuthorizationPlatformPublicKeyCredentialRegistration, let object = made.rawAttestationObject else { return nil }
        return response(made.credentialID, [
            ("clientDataJSON", .string(base64url(made.rawClientDataJSON))), ("attestationObject", .string(base64url(object))),
            ("transports", .array(["internal", "hybrid"])),
        ])
    }

    /// Apple's own sheet, with the login's nonce in the signed token.
    func apple(nonce: String) async -> (token: String, code: String?, name: String?)? {
        let request = ASAuthorizationAppleIDProvider().createRequest()
        request.requestedScopes = [.email, .fullName]
        request.nonce = nonce
        guard let found = await run(request)?.credential as? ASAuthorizationAppleIDCredential,
              let token = found.identityToken.flatMap({ String(data: $0, encoding: .utf8) }) else { return nil }
        let name = found.fullName.map { PersonNameComponentsFormatter().string(from: $0) }
        return (token, found.authorizationCode.flatMap { String(data: $0, encoding: .utf8) }, name?.isEmpty == false ? name : nil)
    }
}

/// The system's browser window for Google or Facebook; it hands back the address the provider's round ended at.
@MainActor final class BrowserRound: NSObject, @preconcurrency ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { keyWindow() }

    func open(_ url: URL, returning: URL) async -> String? {
        let back: URL? = await withCheckedContinuation { continuation in
            let round = ASWebAuthenticationSession(url: url, callbackURLScheme: returning.scheme) { @Sendable url, _ in
                continuation.resume(returning: url)
            }
            round.presentationContextProvider = self
            session = round
            if !round.start() { continuation.resume(returning: nil) }
        }
        session = nil
        return back.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }?.queryItems?.first { $0.name == "code" }?.value
    }
}
#endif
