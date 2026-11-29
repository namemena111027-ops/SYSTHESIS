import Testing
@testable import SynthesisCompanionKit

@Test func validTaiwanIDIsSensitive() {
    #expect(PrivacyRouter().containsSensitiveIdentifier("我的身分證是 A123456789"))
}

@Test func luhnCardIsSensitive() {
    #expect(PrivacyRouter().containsSensitiveIdentifier("卡號 4111 1111 1111 1111"))
}

@Test func privateContentNeverGoesToServerWhenDeviceModelIsUnavailable() {
    let route = PrivacyRouter().route(text: "A123456789", privateMode: false, onDevice: .unavailable("not eligible"))
    if case .refuseLocalOnly = route {} else { Issue.record("expected refuseLocalOnly, got \(route)") }
}

@Test func ordinaryTextGoesToServer() {
    #expect(PrivacyRouter().route(text: "臺北 101 有多高？", privateMode: false, onDevice: .available) == .server)
}
