import Foundation

/// Where a request may be processed. Mirrors the server's privacy engine:
/// private requests stay on the device and are never silently sent to the server.
public enum Route: Equatable, Sendable {
    case onDevice
    case server
    case refuseLocalOnly(String)
}

public struct PrivacyRouter: Sendable {
    public init() {}

    /// Taiwan national ID with checksum, or a 13–19 digit card number passing Luhn.
    public func containsSensitiveIdentifier(_ text: String) -> Bool {
        if let r = text.range(of: #"[A-Z][12]\d{8}"#, options: .regularExpression), Self.validTaiwanID(String(text[r])) { return true }
        let digits = text.replacingOccurrences(of: #"[ -]"#, with: "", options: .regularExpression)
        if let r = digits.range(of: #"\d{13,19}"#, options: .regularExpression), Self.luhn(String(digits[r])) { return true }
        return false
    }

    public func route(text: String, privateMode: Bool, onDevice: OnDeviceAvailability) -> Route {
        let local = privateMode || containsSensitiveIdentifier(text)
        if local {
            if case .available = onDevice { return .onDevice }
            if case .unavailable(let why) = onDevice { return .refuseLocalOnly("此內容只能在裝置上處理，但裝置端模型無法使用：\(why)") }
        }
        return .server
    }

    static func validTaiwanID(_ id: String) -> Bool {
        let letters = "ABCDEFGHJKLMNPQRSTUVXYWZIO"
        let chars = Array(id)
        guard chars.count == 10, let idx = letters.firstIndex(of: chars[0]) else { return false }
        let code = letters.distance(from: letters.startIndex, to: idx) + 10
        var sum = code / 10 + (code % 10) * 9
        let weights = [8, 7, 6, 5, 4, 3, 2, 1, 1]
        for (i, c) in chars.dropFirst().enumerated() {
            guard let d = c.wholeNumberValue else { return false }
            sum += d * weights[i]
        }
        return sum % 10 == 0
    }

    static func luhn(_ s: String) -> Bool {
        var sum = 0
        for (i, c) in s.reversed().enumerated() {
            guard var d = c.wholeNumberValue else { return false }
            if i % 2 == 1 { d *= 2; if d > 9 { d -= 9 } }
            sum += d
        }
        return sum % 10 == 0
    }
}
