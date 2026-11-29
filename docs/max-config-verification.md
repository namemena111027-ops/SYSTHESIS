# 最高配置驗證

> 對應提示詞第一百一十七、一百四十一章與第一百六十六章 D 項。2026-11-29。
>
> **結論先說**：本環境沒有任何雲端 API 金鑰或贊助額度，所以**沒有任何商業旗艦模型的最高配置被真實 API 驗證過**。這份文件說明 SYNTHESIS Ω 如何決定、送出並記錄每個模型的最高推理等級，並附上本環境實際產生的證明紀錄；一旦設定金鑰，同一套紀錄會自動顯示真實的雲端驗證結果。

## 1. 規則（`services/api/src/gateway/reasoning.ts`）

1. Ω MAX（與 Ω Council）每次呼叫都**要求** `max`。
2. 依目錄中該模型的官方文件，選出「不高於要求」的最高等級：先看文件明列的等級；若供應商在通用文件中列出更高等級、但模型頁未確認，該等級列為「未確認」，Ω MAX 會**先嘗試**它。
3. API 若以 400 拒絕（錯誤訊息涉及 reasoning/effort/thinking），記錄於 `reasoning_support`（accepted = false），在**尚未輸出任何內容**的前提下改送下一個等級，並在證明中寫明「API 拒絕 X → 改送 Y」。被接受的未確認等級記為「API 已實測接受」，之後直接送出。
4. 沒有推理參數的模型不送參數，證明標示「模型無此參數」。
5. 每次呼叫寫入 `model_invocations`：`requested_reasoning`、`submitted_reasoning`、`reasoning_parameter`、`served_model`（供應商回報的實際模型）、`billing_source`。執行詳情中的「最高配置證明」表格即由此顯示。不記錄金鑰，也不需要供應商的隱藏推理內容。

## 2. 各模型的最高等級（依官方文件，讀取日期見目錄）

| 模型 | 參數 | 文件列出的等級 | Ω MAX 送出 | 依據 |
|---|---|---|---|---|
| GPT-6.2 Astra / Sol | `reasoning.effort` | low、medium、high（指南另列 xhigh、max 為「依模型而定」；模型頁只說明拒絕 none） | 先送 `max`；被拒時記錄並改 `xhigh` → `high` | 未確認 → 由 API 實測決定 |
| Gemini 4 Neon、Hydrogen | `thinkingConfig.thinkingLevel` | low、medium、high、xhigh | `xhigh` | 文件 |
| Gemini 4 Carbon | `thinkingConfig.thinkingLevel` | low、medium、high | `high` | 文件（Carbon 最高為 high） |
| Claude Fable 5.2、Opus 5.5、Sonnet 5.5、Haiku 5.5 | `output_config.effort` | low…xhigh、max | `max` | 文件 |
| DeepSeek V4 Pro、Flash | `thinking.type=enabled` + `reasoning_effort` | low、high、max | `max` | 文件 |
| 豆包 Seed 2.1 Pro、Lite | `thinking.type=enabled` + `reasoning_effort` | 接受 7 種值，但 xhigh/max 對 2.1 Pro 系列映射為 high | `high`（註明映射） | 文件 |
| Grok 4.7 | `reasoning.effort` | low、medium、high、xhigh | `xhigh` | 文件 |
| Grok 4.3 | `reasoning.effort` | low、medium | `medium` | 文件 |
| Muse Wonder 1.0、Spark 1.3、Ember 1.0 | `reasoning_effort` | minimal…max | `max` | 文件 |
| 本地 Llama 3.2 1B、Qwen2.5 0.5B | — | 無 | 不送 | 模型無此參數 |

## 3. 自動化測試中的驗證（模擬 API 行為）

`services/api/test/api.test.ts`「negotiates the highest accepted reasoning level and records the proof」：模擬的 OpenAI API 拒絕 `max`、接受 `xhigh`。結果：

- 回覆由 `xhigh` 產生；`model.completed.reasoning = { requested: "max", submitted: "xhigh", parameter: "reasoning.effort", basis: "verified" }`；
- `reasoning_support` 記錄 `max → false`、`xhigh → true`；`model_invocations` 記錄 requested `max`、submitted `xhigh`；
- 第二次請求直接送出 `xhigh`（不再嘗試已知被拒的 `max`）。

這證明的是**協商與記錄邏輯**，不是 OpenAI 真實 API 的行為。

## 4. 本環境的真實證明紀錄

2026-11-29，本機實際執行（`LOCAL_CONCURRENCY=1`，兩位使用者同時送出請求）。只有本地模型可用，因此證明如實顯示「模型無此參數」，而不是假裝送出了 max：

| 使用者／模式 | 實際模型（served） | 要求 | 實際送出 | 依據 | 付費來源 | 其他 |
|---|---|---|---|---|---|---|
| A ／ Ω MAX「用兩句話介紹臺北 101」 | `llama-3.2-1b-instruct` | `max` | 無 | 模型無此參數 | local | 計畫理由：「簡單對話，由最高配置的單一模型直接回答」 |
| B ／ Instant「Say hello…」 | `llama-3.2-1b-instruct` | `low` | 無 | 模型無此參數 | local | 收到 `queue.waiting`：「排隊中：第 1 位（本地運算，跨使用者公平輪替；沒有訊息數上限）」 |

同一份紀錄也寫入 `model_invocations`（`requested_reasoning = max`、`submitted_reasoning = NULL`、`billing_source = local`）。注意：1B 模型對臺北 101 的描述有事實錯誤（例如樓層數），這是本地小模型的品質限制，與證明機制無關。

設定雲端金鑰或贊助額度後，這張表會出現例如「`claude-fable-5-2`｜`max` → `max`｜文件」或「`gpt-6.2-astra`｜`max` → `xhigh`｜API 已實測（API 拒絕 max）」的真實紀錄；在那之前，雲端最高配置一律視為**未驗證**。

## 5. 「最高配置不等於全部模型同時執行」

Ω MAX 在簡單對話時只用一個最高配置模型；複雜任務採「最高配置模型起草 → 另一家旗艦獨立批判 → 修正」，數學再加確定性驗證。議會（多模型同時分析）屬於 Ω Council 模式。評測顯示，在只有小型本地模型時，多模型協作不一定更好（見 `evaluation-report.md`）。
