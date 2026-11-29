# SYNTHESIS Ω Apple Companion（未編譯、未測試）

> **狀態：工程結構，尚未在任何 Apple 裝置或 Xcode 上編譯或執行過。** 開發環境沒有 macOS／Xcode／Swift 工具鏈。所有功能在實機驗證前都不視為完成。

這個 Swift Package 提供原生 Companion 的核心元件，讓 Apple Intelligence 能在合法、受支援的範圍內成為 SYNTHESIS Ω 的「裝置端」資源：

| 檔案 | 作用 |
|---|---|
| `OnDeviceIntelligence.swift` | 封裝 Foundation Models（`SystemLanguageModel.default.availability`、`LanguageModelSession.respond(to:)`）；不可用時如實回報原因 |
| `PrivacyRouter.swift` | 私密模式或偵測到身分證（含校驗碼）／信用卡號（Luhn）時只在裝置上處理；裝置端模型不可用時**拒絕外送**而不是改送伺服器 |
| `SynthesisClient.swift` | 以同一帳號登入 SYNTHESIS Ω 伺服器並串流回答（SSE、CSRF 標頭） |
| `CompanionChatView.swift` | SwiftUI 聊天畫面，每則回答標示由裝置端或伺服器產生 |
| `App/SynthesisCompanionApp.swift` | 加入 Xcode App target 的進入點 |
| `Tests/` | 隱私路由的 Swift Testing 測試 |

## 在 Mac 上驗證（待執行）

1. Xcode 26 以上：`swift build`、`swift test`（套件與測試）。
2. 建立 iOS／macOS App target，加入 `App/SynthesisCompanionApp.swift`，相依 `SynthesisCompanionKit`，修改伺服器網址。
3. 在支援 Apple Intelligence 的裝置上：確認 availability、裝置端回答、私密內容不會送往伺服器。
4. 驗證後才更新功能矩陣的狀態。

尚未包含：配對與端對端加密工作佇列、App Intents／捷徑／分享選單、Private Cloud Compute（不提供給第三方網站任意呼叫，不會被假裝接入）。設計見 `docs/apple-companion.md`。
