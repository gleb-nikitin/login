// What a form hints at while somebody types (R-IN-4): from the lists the login sends, and it never refuses anybody.
import Foundation

public struct Hints: Sendable, Equatable {
    private var slips: [String: String] = [:], common: Set<String> = []
    private var saySlip = "", sayShape = "", sayShort = "", sayCommon = "", shortBelow = 0
    public init() {}

    public init(_ json: JSON) {
        let email = json["email"], password = json["password"]
        if case .object(let o) = email["slips"] { slips = o.compactMapValues(\.text) }
        saySlip = email["say_slip"].text ?? ""
        sayShape = email["say_shape"].text ?? ""
        shortBelow = password["short_below"].integer ?? 0
        sayShort = password["say_short"].text ?? ""
        sayCommon = password["say_common"].text ?? ""
        common = Set(password["common"].list.compactMap(\.text))
    }

    public struct Hint: Sendable, Equatable {
        public var say: String
        /// A corrected address to offer as one press.
        public var use: String?
    }

    /// Shown under the field once the user leaves it.
    public func email(_ text: String) -> Hint? {
        let address = text.trimmingCharacters(in: .whitespaces)
        if address.isEmpty { return nil }
        if let at = address.lastIndex(of: "@"), at != address.startIndex, let meant = slips[address[address.index(after: at)...].lowercased()] {
            return Hint(say: saySlip.replacingOccurrences(of: "{domain}", with: meant), use: String(address[...at]) + meant)
        }
        let shape = address.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$"#, options: .regularExpression)
        return shape == nil && !sayShape.isEmpty ? Hint(say: sayShape) : nil
    }

    /// For a new password only.
    public func password(_ text: String) -> Hint? {
        if text.isEmpty { return nil }
        let length = text.precomposedStringWithCanonicalMapping.unicodeScalars.count
        let say = length <= 4 || common.contains(text.lowercased()) ? sayCommon : length < shortBelow ? sayShort : ""
        // Without the login's words there is nothing to say, and no field to colour.
        return say.isEmpty ? nil : Hint(say: say)
    }
}
