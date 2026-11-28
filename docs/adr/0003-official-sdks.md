# ADR-0003：只透過官方 SDK／官方 API 接入，統一 Provider 介面

- 狀態：採用

## 決策
OpenAI（Responses API）、Anthropic（Messages API）、Gemini（@google/genai）使用各自官方 SDK；DeepSeek、豆包、Meta Model API 與本地端點使用 OpenAI 官方 SDK 指向其 OpenAI 相容端點。所有提供者實作同一 `ProviderClient`：串流文字、工具呼叫、用量、結束原因、同模型重送資料（replay）。
不支援的能力回傳 `unsupported`，不產生假資料。Midjourney 無授權 API → 人工交接；Apple Foundation Models → 原生 App（規劃中）。

## 細節
- 供應商私有欄位（Claude thinking 區塊、Gemini thought signature、OpenAI 加密推理）只在**同一提供者、同一模型**的工具迴圈內原樣重送，絕不轉送給其他提供者或持久化。
- Anthropic SDK 一律傳入明確 Base URL，避免讀取環境變數造成金鑰外送到非預期主機。
- 協定測試以模擬各家官方串流格式的本地伺服器驗證解析邏輯；真實服務需使用者金鑰驗證。
