# 架構

SYNTHESIS 是一個**模組化單體**（modular monolith）加上一個可替換的本地推論服務。刻意不在第一天拆成數十個微服務：模組邊界清楚（gateway、core、memory、knowledge、tools、evaluation），需要時可獨立拆出。

```
apps/web                 React + Vite 單頁應用（介面）
packages/schemas         前後端共用契約：模式、統一訊息格式、串流事件、生成式 UI 元件 schema、API DTO
services/api             Fastify API：認證、對話、SSE、Cognitive Core、Model Gateway、記憶、知識、工具、評測
services/local-inference OpenAI 相容的 llama.cpp 服務（可用 Ollama / vLLM / LM Studio 取代）
evaluations/datasets     評測資料集（JSONL，答案以程式計算）
docs/                    文件與 ADR
```

## 請求生命週期

`POST /api/conversations/:id/messages` 以 Server-Sent Events 回傳。每個階段都會發出事件，前端只依真實事件更新畫面。

| # | 階段 | 模組 | 產出 |
|---|---|---|---|
| 1 | 接收 | `cognitiveCore.handle` | 使用者訊息（或重新產生時沿用）、助理訊息佔位、`runs` 紀錄 |
| 2 | 理解 | `core/intent.ts` | 任務類型、主要類型、複雜度、需求（視覺／程式執行／網路／長上下文）、語言、明確記憶要求 |
| 3 | 上下文重建 | `cognitiveCore`、`memory`、`knowledge` | 歷史（目前分支）、相關記憶（依隱私過濾）、附件（短文全文、長文檢索）、專案知識庫段落、影片處理報告 |
| 4 | 分類／風險 | `core/privacy.ts` | 敏感資料偵測（校驗碼驗證）、資料政策（允許的提供者、可否多家同時傳送、是否遮蔽、記憶可否外送） |
| 5 | 資源規劃 | `core/router.ts`、`core/planner.ts` | 候選模型（硬性資格 → 評分 → 原因）、策略、步驟 DAG、推理力度、預估成本 |
| 6 | 預算檢查 | `cognitiveCore` | 超過今日／本月剩餘預算 → `approval.required` 等待使用者 |
| 7 | 執行 | `core/strategies.ts`、`core/call.ts` | 依策略呼叫模型與工具；每次呼叫依模型能力與政策調整訊息（去除不支援的圖片、外送前遮蔽、裁切歷史） |
| 8 | 驗證 | `core/verification.ts` | 確定性計算或沙盒程式驗證；失敗時依證據更正 |
| 9 | 整合 | 仲裁／修正步驟、`localization.ts` | 單一連貫回答；臺灣用語轉換（標示字數） |
| 10 | 交付 | SSE、`artifacts` | 文字、生成式 UI、圖片、檔案 |
| 11 | 記憶與評測 | `conversations`、`model_invocations` | 執行紀錄（RunRecord）、用量帳本、可靠度統計 |

## 路由：先資格、後評分

1. **硬性資格**（不合格就排除，不能用高分抵銷）：在允許清單中、提供者已連接且斷路器未開啟、本地端點確實提供該模型、支援所需模態／工具、上下文足夠、預估成本不超過單次預算、自動探索但未評測的模型只能在專家模式使用。
2. **可解釋評分**：`score = w_cap·能力 + w_rel·可靠度 − w_cost·成本 − w_lat·延遲`，權重依模式不同（即時模式重延遲、深度模式重能力、私密模式不計成本）。
   - 能力 = 任務權重 × 能力圖譜分數（文件先驗與實測後驗混合，見 ADR-0005）
   - 可靠度 = 該使用者近 30 天實際呼叫成功率（拉普拉斯平滑）
   - 延遲 = 實測平均延遲，無紀錄時依層級預設值
3. 議會成員以**提供者多樣性**優先挑選（降低錯誤相關性），同提供者時在計畫中警示。

## 協作策略

| 策略 | 使用時機 | 步驟 |
|---|---|---|
| single | 單純任務、即時模式 | answer |
| critic_revision | 深度模式、自適應模式中的複雜數學／程式／分析 | draft → critic（優先不同提供者）→ revise（無實質問題則直接採用草稿） |
| parallel_ensemble | 議會模式（且非敏感資料、≥2 模型） | member×(2–3, 並行、彼此獨立) → arbiter（匿名化 + 工具證據） |
| tool_loop | 研究／工程／代理模式、需要即時資訊 | agent（原生 function calling，權限檢查、步數上限、預算上限） |
| image_generation | Studio 且有已授權影像模型 | art_director → image |
| handoff | Studio 但沒有影像模型 | art_director → Midjourney 交接套件 |

數學任務會加上 `verify` 步驟。

## 資料模型（PostgreSQL + pgvector）

主要資料表：`users`、`sessions`、`user_settings`、`credentials`（加密）、`projects`、`conversations`、`messages`（樹狀分支，`parent_id`；對話記錄 `active_leaf_id`）、`files`、`document_chunks`（tokens GIN 索引 + vector(384)）、`memories`、`model_registry`（自動探索的模型）、`capability_observations`（評測實測）、`runs`、`task_steps`（檢查點）、`model_invocations`（用量與成本帳本）、`tool_calls`（稽核）、`approval_requests`、`artifacts`、`evaluation_runs`、`audit_logs`。完整 schema：`services/api/migrations/001_init.sql`。

開發與測試使用 PGlite（Postgres 編譯為 WASM、行程內執行、內建 pgvector），正式環境以 `DATABASE_URL` 連線 PostgreSQL 16 + pgvector；兩者共用同一套 SQL。

## 串流事件

`request.started`、`plan.created`、`model.selected/started/delta/completed/failed`、`tool.started/completed/failed`、`task.started/updated/completed`、`verification.started/completed`、`memory.used`、`citations`、`artifact.created`、`approval.required/resolved`、`budget.warning`、`localization.applied`、`response.delta`、`request.cancelled`、`response.completed`、`error`。定義於 `packages/schemas/src/events.ts`。

## 取消與失敗

- 使用者按下停止：前端中止串流並呼叫 `POST /api/runs/:id/cancel`；伺服器中止所有進行中的模型呼叫（SDK 的 `AbortSignal`）、記錄已發生的用量（估算值標示），助理訊息標記為 `cancelled` 並保留已產生的內容。
- 提供者失敗：可重試錯誤（429、5xx、網路）在**尚未輸出任何內容前**以指數退避重試；仍失敗且未輸出時，切換到下一個合格模型並發出 `model.failed(willFallback)`；已輸出部分內容時不切換，保留內容並回報錯誤。
- 連續失敗觸發斷路器，30 秒內不再送請求給該提供者。
- 伺服器重啟時，進行中的執行會被標記為 `interrupted`，不會假裝完成。

## SYNTHESIS Ω 新增元件

| 元件 | 位置 | 職責 |
|---|---|---|
| 推理等級解析與證明 | `gateway/reasoning.ts` | 依官方文件解析每個模型接受的最高等級；未確認等級由 API 實測並記錄於 `reasoning_support` |
| 零收費存取判斷 | `gateway/gateway.ts` `access()` | 本地 → 贊助 → 經同意的使用者金鑰；產生 11 種資源狀態 |
| 公平排程器 | `gateway/scheduler.ts` | 容量有限資源的公平佇列（執行中較少 → 最久未服務），排隊位置事件 |
| 產品政策 | `policy/productPolicy.ts` | 每條政策與執行它的程式位置，於設定頁顯示 |
| Ω Search | `search/`（robots、query、extract、index、crawler、evaluate）、`routes/search.ts` | 爬蟲、索引、排序、語法、評測 |
| 模型探索 | `gateway/discovery.ts` | 官方模型清單比對、候選登錄、事件紀錄、每 24 小時 |
| Ω Live | `media/speech.ts`、前端 `voice.ts` | 本機 Whisper 語音辨識、瀏覽器朗讀 |
| 資料表（migration 002、003） | `model_invocations` 新欄位、`reasoning_support`、`search_*`、`crawl_jobs`、`model_discovery_events`、`search_evaluations` | |

請求生命週期新增：規劃前以 `access()` 決定可用資源與不可用原因；Ω MAX 若最高配置僅暫時不可用則先詢問；每次模型呼叫先解析推理等級、經公平佇列取得資源、完成後寫入證明；任一步驟拒答即停止整個任務圖。
