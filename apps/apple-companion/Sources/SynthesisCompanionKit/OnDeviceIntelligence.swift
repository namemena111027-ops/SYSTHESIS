import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

/// Availability of Apple's on-device model, reported honestly (never assumed).
public enum OnDeviceAvailability: Equatable, Sendable {
    case available
    case unavailable(String)
}

public enum CompanionError: Error, Sendable {
    case onDeviceUnavailable(String)
    case server(String)
}

/// Wraps Apple's Foundation Models framework (on-device language model).
/// Data passed here stays on the device.
public actor OnDeviceIntelligence {
    public init() {}

    public func availability() -> OnDeviceAvailability {
        #if canImport(FoundationModels)
        switch SystemLanguageModel.default.availability {
        case .available:
            return .available
        case .unavailable(let reason):
            return .unavailable(String(describing: reason))
        }
        #else
        return .unavailable("FoundationModels is not available on this platform")
        #endif
    }

    public func respond(to prompt: String, instructions: String) async throws -> String {
        #if canImport(FoundationModels)
        guard case .available = availability() else {
            throw CompanionError.onDeviceUnavailable("Apple Intelligence is not available on this device")
        }
        let session = LanguageModelSession(instructions: instructions)
        let response = try await session.respond(to: prompt)
        return response.content
        #else
        throw CompanionError.onDeviceUnavailable("FoundationModels is not available on this platform")
        #endif
    }
}
