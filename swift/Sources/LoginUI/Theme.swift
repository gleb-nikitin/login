// Never run on Apple hardware. The look and the app's choices, set in one file of the app's own beside this folder.
#if canImport(SwiftUI)
import SwiftUI

public struct LoginOptions: Sendable {
    public var tint: Color
    public var cornerRadius: CGFloat
    /// The list beside the form in one line per button, on a wide screen.
    public var oneLine: Bool
    /// The app's own address for a provider's answer, registered in the login's settings, such as "company-example://login".
    public var returnURL: URL?

    public init(tint: Color = .accentColor, cornerRadius: CGFloat = 10, oneLine: Bool = false, returnURL: URL? = nil) {
        self.tint = tint
        self.cornerRadius = cornerRadius
        self.oneLine = oneLine
        self.returnURL = returnURL
    }
}
#endif
