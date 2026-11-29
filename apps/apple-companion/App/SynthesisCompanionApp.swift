// Add this file to an Xcode iOS/macOS App target that depends on SynthesisCompanionKit.
import SwiftUI
import SynthesisCompanionKit

@main
struct SynthesisCompanionApp: App {
    // Point at your SYNTHESIS Ω server.
    private let client = SynthesisClient(baseURL: URL(string: "https://synthesis.example.com/")!)

    var body: some Scene {
        WindowGroup { CompanionChatView(client: client) }
    }
}
