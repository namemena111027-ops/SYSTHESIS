# 八大生態接入研究（2026-11-28）

> 以下事實來自各廠商官方頁面在 2026-11-28 的內容（由開發過程中的網頁讀取取得）。無法讀取的頁面明確標示。模型 ID 與價格變動頻繁：SYNTHESIS 不把它們寫死在邏輯中——目錄（`services/api/src/gateway/catalog.ts`）可更新，連線測試時也會以各家 `models.list` 自動探索。

| 生態 | 官方接入 | 本次讀取到的模型 ID | 價格（每百萬 tokens，入/出） | 來源 | 限制與備註 |
|---|---|---|---|---|---|
| OpenAI | Responses API（官方 SDK） | `gpt-6.2-astra`（最強）、`gpt-6.2-sol`、`gpt-6.1-terra`、`gpt-6-luna`（最省）；影像 `gpt-image-2` 等 | astra $8/$40、sol $2/$10、terra $1/$5、luna $0.10/$0.50（標準層、≤272K） | developers.openai.com/api/docs/models、/pricing | 原網址轉址至 developers.openai.com；Base URL 與串流文件未逐頁讀取，介接依官方 SDK |
| Google Gemini | Gemini API（`@google/genai`） | `gemini-4-carbon`（最強推理）、`gemini-4-hydrogen`、`gemini-3.5-flash-lite`；影像 `gemini-nano-banana-2.1` 等；影片 `gemini-omni-1.2-flash` | carbon $2/$10（2026-12-01 起 $4/$20）、hydrogen $1.5/$7.5、3.5-flash-lite $0.30/$2.50 | aistudio.google.com/docs/models、/pricing | `gemini-2.5-*` 將於 2026-12-01 轉向新模型；部分資訊為頁面摘要 |
| DeepSeek | 官方 API（OpenAI 與 Anthropic 相容格式） | `deepseek-v4-pro`、`deepseek-flash` | 尖峰：pro $1.32/$3.96、flash $0.30/$1.20（離峰半價；SYNTHESIS 以尖峰價保守估算） | api-docs.deepseek.com/quick_start/pricing | 1M 上下文、384K 最大輸出；thinking 預設開啟，以 `reasoning_effort` 控制 |
| 豆包（火山方舟） | Ark Chat API（OpenAI 相容） | `doubao-seed-2-1-pro-260915`、`doubao-seed-2-1-lite-260915`、`doubao-seed-evolving` 等；影片 `doubao-seedance-2-5-*` | 未讀取（價格頁未讀） | docs.volcengine.com/docs/82379/1330310 | Base URL `https://ark.cn-beijing.volces.com/api/v3`（頁面摘要）；Seedream 影像模型 ID 未確認，故未登錄 |
| Anthropic Claude | Messages API（官方 SDK） | `claude-opus-5-5`、`claude-sonnet-5-5`、`claude-haiku-5-5`、`claude-fable-5-2` | Opus 5.5 $4/$20、Sonnet 5.5 $2/$10、Haiku 5.5 $0.10/$0.50、Fable 5.2 $8/$40 | Anthropic API 參考（快取 2026-11-03） | Opus 5.5 無法關閉 thinking，以 `output_config.effort` 控制；目前模型拒絕 temperature；`stop_reason: refusal`；支援伺服器端 refusal fallback |
| Meta | Meta Model API（`https://api.meta.ai/v1`，文件稱相容 OpenAI 與 Anthropic SDK） | `muse-spark-1.3`、`muse-ember-1.0`、`muse-wonder-1.0`（預覽）、`muse-image-1.0` | 未讀取 | dev.meta.ai/docs/overview.md、models.md | 託管 API 已非 Llama；**Llama 權重需自行部署**（SYNTHESIS 以本地提供者支援） |
| Meta Llama（自架） | 開放權重 + llama.cpp | Llama 3.2 1B Instruct（Q4_K_M GGUF） | 不計 API 費用 | huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF | Llama 3.2 Community License；SHA-256 `6f85a640…df83` |
| Midjourney | 無公開 API（依使用者提供的研究與官方規範：禁止未授權自動化） | — | — | docs.midjourney.com（本次讀取回應 HTTP 403） | SYNTHESIS 只做人工交接；不使用 Discord 機器人、帳號憑證或瀏覽器自動化 |
| Apple Intelligence | Foundation Models（原生 Swift） | 裝置端模型 | — | developer.apple.com/documentation/foundationmodels（本次只讀到標題） | 網頁伺服器無法呼叫；需 Companion App；平台需求未能在線核對 |

## 這份研究如何影響實作

- 能力**先驗**只使用「官方文件明確強調的特長」與「SYNTHESIS 提示詞中的初始分工假設」兩種來源，各有固定加分並記錄原因（`catalog.ts` 的 `prior()`），不使用行銷文字推估分數，也不使用隨機數。
- 價格未讀取的模型，成本以保守假設（$5/$25）估算並在介面標示「價格未知」。
- 尚未確認的端點（Meta Chat Completions 路徑、豆包 Base URL）可在設定中覆寫。
- 「已讀取官方頁面」不等於「已實測」：所有雲端模型在介面上都標示 `not yet live-tested with a key`，直到使用者連接金鑰並通過測試。
