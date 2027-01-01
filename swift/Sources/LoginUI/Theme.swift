// Never run on Apple hardware. The look and the app's choices, set in one file of the app's own beside this folder.
// The look is soft raised and pressed shapes on one surface, the same as the web pages'.
#if canImport(SwiftUI)
import SwiftUI

public struct LoginOptions: Sendable {
    /// The colour of the chosen way's name, links and the focus ring.
    public var tint: Color
    /// The colour of the one main button; the app's `tint` when it gives one.
    var fill: [Color]
    /// The corners of the cards.
    public var cornerRadius: CGFloat
    /// The list beside the form in one line per button, on a wide screen.
    public var oneLine: Bool
    /// The app's own address for a provider's answer, registered in the login's settings, such as "company-example://login".
    public var returnURL: URL?
    /// Ways this app does not offer: "password", "mail" (the emailed link and code), "passkey", "google", "apple",
    /// "facebook". Hiding "apple" hides Google and Facebook too.
    public var hidden: Set<String>

    public init(tint: Color? = nil, cornerRadius: CGFloat = 30, oneLine: Bool = false, returnURL: URL? = nil, hidden: Set<String> = []) {
        self.hidden = hidden
        self.tint = tint ?? Look.accent
        self.fill = tint.map { [$0, $0] } ?? [Look.fill, Look.fillDeep]
        self.cornerRadius = cornerRadius
        self.oneLine = oneLine
        self.returnURL = returnURL
    }
}

/// The colours, light only: every screen asks for the light scheme.
enum Look {
    static let ink = rgb(0x1d2124)
    static let soft = rgb(0x525a54)
    static let ground = rgb(0xe7ede7)
    static let surface = rgb(0xe8eee8)
    static let field = rgb(0xe3eae3)
    static let line = rgb(0xcbd5cb)
    static let accent = rgb(0xa9300f)
    static let fill = rgb(0xee6038)
    static let fillDeep = rgb(0xd94a23)
    static let alarm = rgb(0x9c1c12)
    static let edge = rgb(0x4b644b).opacity(0.24)
    static let shade = rgb(0x586e52).opacity(0.26)
    /// The height of a button or a field; half of it rounds them into pills, and stays sensible when large text makes them taller.
    static let tall: CGFloat = 50
    static var pill: RoundedRectangle { RoundedRectangle(cornerRadius: tall / 2, style: .continuous) }

    private static func rgb(_ hex: Int) -> Color {
        Color(.sRGB, red: Double(hex >> 16 & 0xff) / 255, green: Double(hex >> 8 & 0xff) / 255, blue: Double(hex & 0xff) / 255, opacity: 1)
    }
}

private struct LoginOptionsKey: EnvironmentKey {
    static let defaultValue = LoginOptions()
}

extension EnvironmentValues {
    var loginOptions: LoginOptions {
        get { self[LoginOptionsKey.self] }
        set { self[LoginOptionsKey.self] = newValue }
    }
}

extension View {
    /// Stands above the surface: lit from the top left, shaded to the bottom right.
    func raised<S: Shape, F: ShapeStyle>(_ shape: S, fill: F, depth: CGFloat = 1) -> some View {
        background(
            shape.fill(fill)
                .shadow(color: Color.white, radius: 5 * depth, x: -4 * depth, y: -4 * depth)
                .shadow(color: Look.shade, radius: 7 * depth, x: 4 * depth, y: 5 * depth)
        )
    }

    /// Pushed into the surface.
    func pressedIn<S: Shape>(_ shape: S, fill: Color, shade: Color = Look.shade) -> some View {
        background(shape.fill(
            fill.shadow(.inner(color: shade, radius: 4, x: 3, y: 4))
                .shadow(.inner(color: Color.white.opacity(0.8), radius: 3, x: -2, y: -3))
        ))
    }

    /// A card a shade above the page.
    func loginCard(radius: CGFloat) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        return raised(shape, fill: Look.surface).overlay(shape.strokeBorder(Color.white, lineWidth: 1))
    }

    /// The page under a screen's cards. The look is light, so the status bar, keyboard and alerts are asked to be too.
    func loginPage(_ options: LoginOptions) -> some View {
        foregroundStyle(Look.ink)
            .tint(options.tint)
            .environment(\.loginOptions, options)
            .background(Look.ground.ignoresSafeArea())
            .preferredColorScheme(.light)
    }
}

/// Every button of the screens: raised until pressed; the chosen one stays pushed in and tinted.
struct SoftStyle: ButtonStyle {
    enum Kind { case raised, low, main, chosen }
    var kind: Kind = .raised
    /// No wider than what it says, for a button that stands in a row.
    var small = false

    func makeBody(configuration: Configuration) -> some View {
        SoftBody(kind: kind, small: small, pressed: configuration.isPressed, label: configuration.label)
    }
}

private struct SoftBody<Label: View>: View {
    var kind: SoftStyle.Kind
    var small: Bool
    var pressed: Bool
    var label: Label
    @Environment(\.loginOptions) private var options
    @Environment(\.isEnabled) private var enabled
    @Environment(\.colorSchemeContrast) private var contrast

    private var sized: some View {
        label
            .multilineTextAlignment(.center)
            .padding(.horizontal, small ? 16 : 18)
            .padding(.vertical, small ? 6 : 8)
            .frame(minHeight: small ? 40 : (kind == .main ? Look.tall + 4 : Look.tall))
    }

    var body: some View {
        face.contentShape(Look.pill)
    }

    @ViewBuilder private var face: some View {
        let shape = Look.pill
        switch kind {
        case .main:
            sized
                .font(.title3.bold())
                .foregroundStyle(Color.white)
                .background(
                    shape.fill(LinearGradient(colors: options.fill, startPoint: .top, endPoint: .bottom))
                        .shadow(color: options.fill[1].opacity(pressed ? 0 : 0.34), radius: 8, x: 0, y: 6)
                )
                .brightness(pressed ? -0.06 : 0)
        case .chosen:
            sized
                .fontWeight(.bold)
                .foregroundStyle(options.tint)
                .background(shape.fill(
                    options.tint.opacity(0.16)
                        .shadow(.inner(color: options.tint.opacity(0.3), radius: 4, x: 3, y: 4))
                        .shadow(.inner(color: Color.white.opacity(0.7), radius: 3, x: -2, y: -3))
                ))
                .overlay(shape.strokeBorder(options.tint.opacity(contrast == .increased ? 1 : 0.4), lineWidth: contrast == .increased ? 2.5 : 1))
        case .raised, .low:
            if !enabled {
                // Resting with nothing to do: flat, its words still readable.
                sized.fontWeight(.medium).foregroundStyle(Look.soft).overlay(shape.strokeBorder(Look.line))
            } else if pressed {
                sized.fontWeight(.medium).pressedIn(shape, fill: Look.field)
            } else {
                sized
                    .fontWeight(.medium)
                    .raised(shape, fill: Look.surface, depth: kind == .low ? 0.5 : 1)
                    .overlay(shape.strokeBorder(Color.white, lineWidth: 1))
            }
        }
    }
}
#endif
