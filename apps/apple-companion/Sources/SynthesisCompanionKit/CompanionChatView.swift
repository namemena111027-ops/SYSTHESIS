#if canImport(SwiftUI)
import SwiftUI

/// Chat screen: private content is answered on the device; everything else by the SYNTHESIS server.
/// The answer always shows which path produced it.
public struct CompanionChatView: View {
    @State private var input = ""
    @State private var messages: [(role: String, text: String, path: String)] = []
    @State private var privateMode = false
    @State private var busy = false
    private let onDevice = OnDeviceIntelligence()
    private let router = PrivacyRouter()
    private let client: SynthesisClient

    public init(client: SynthesisClient) {
        self.client = client
    }

    public var body: some View {
        VStack(spacing: 12) {
            Toggle("私密模式（只在裝置上處理）", isOn: $privateMode)
            List(messages.indices, id: \.self) { i in
                VStack(alignment: .leading, spacing: 4) {
                    Text(messages[i].text)
                    if messages[i].role == "assistant" { Text(messages[i].path).font(.caption).foregroundStyle(.secondary) }
                }
            }
            HStack {
                TextField("向 SYNTHESIS Ω 提問", text: $input)
                    .textFieldStyle(.roundedBorder)
                Button("送出") { Task { await send() } }
                    .disabled(busy || input.isEmpty)
            }
        }
        .padding()
    }

    private func send() async {
        let text = input
        input = ""
        busy = true
        defer { busy = false }
        messages.append((role: "user", text: text, path: ""))
        let route = router.route(text: text, privateMode: privateMode, onDevice: await onDevice.availability())
        switch route {
        case .onDevice:
            do {
                let answer = try await onDevice.respond(to: text, instructions: "You are SYNTHESIS Ω running on the user's device. Be accurate and say when you are unsure.")
                messages.append((role: "assistant", text: answer, path: "裝置端 Apple Foundation Models（資料未離開裝置）"))
            } catch {
                messages.append((role: "assistant", text: "裝置端模型失敗：\(error)", path: "裝置端"))
            }
        case .refuseLocalOnly(let why):
            messages.append((role: "assistant", text: why, path: "未送出"))
        case .server:
            var answer = ""
            do {
                for try await e in try await client.ask(text) {
                    if case .text(let t) = e { answer += t }
                    if case .failed(let m) = e { answer += "\n\(m)" }
                }
            } catch {
                answer = "伺服器連線失敗：\(error)"
            }
            messages.append((role: "assistant", text: answer, path: "SYNTHESIS Ω 伺服器"))
        }
    }
}
#endif
