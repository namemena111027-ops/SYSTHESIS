# SYNTHESIS Ω 功能完成度矩陣

> 依 SYNTHESIS Ω 提示詞（第一～一百六十七章）逐項標示，最後更新 2026-11-29。狀態用語採用提示詞第一百六十四章的分類；只有在本開發環境實際執行並檢查過的項目才標為「可執行核心」以上。開發環境：4 vCPU、無 GPU、**沒有任何雲端模型 API 金鑰**，因此所有雲端供應商只能標為「API 已接入（未以真實金鑰驗證）」。

| 狀態 | 意義 |
|---|---|
| **正式測試通過** | 有自動化測試，且在本環境以真實元件端對端執行（本地模型、真實網站、真實瀏覽器） |
| **可執行核心** | 真實可運作，但只涵蓋需求的一部分 |
| **API 已接入** | Adapter、憑證、參數轉換已實作並有協定測試；未以真實金鑰呼叫 |
| **最高配置已驗證** | 以真實金鑰確認最高推理等級被 API 接受 —— **目前沒有任何雲端模型達到此狀態** |
| **受外部資源限制** | 程式就緒，缺金鑰、贊助資源或硬體 |
| **缺少授權** | 需要供應商正式授權才能合法接入 |
| **無法合法接入** | 沒有合法途徑，不會以違規方式實作 |
| **尚未開發** | 沒有程式 |

## 1. 最高配置模型生態（第三～十二篇）

| 生態 / 模型 | 接入方式 | 推理參數（官方文件） | 狀態 |
|---|---|---|---|
| OpenAI GPT-6.2 Astra / Sol | Responses API | `reasoning.effort`：指南列出 none…xhigh、max；模型頁只說明拒絕 `none` → Ω MAX 先送 `max`，API 拒絕時記錄並逐級降到被接受的等級，全程揭露 | API 已接入；受外部資源限制（無金鑰） |
| Google Gemini 4 Neon / Carbon / Hydrogen | Gemini API（`@google/genai`） | `thinkingLevel`：Neon、Hydrogen 最高 `xhigh`；Carbon 最高 `high` | API 已接入；受外部資源限制 |
| Anthropic Claude Fable 5.2 / Opus 5.5 / Sonnet 5.5 / Haiku 5.5 | Messages API | `output_config.effort` 最高 `max`；支援的模型啟用 Anthropic 官方伺服器端 refusal fallback | API 已接入；受外部資源限制 |
| DeepSeek V4 Pro / Flash | OpenAI 相容 Chat API | `thinking.type=enabled` + `reasoning_effort` low/high/max；思考模式工具迴圈回傳 `reasoning_content` | API 已接入；受外部資源限制 |
| 豆包 Seed 2.1 Pro / Lite | 火山方舟 Chat API | `thinking.type` + `reasoning_effort`（文件：xhigh/max 對 2.1 Pro 映射為 high）→ 送出 high 並註明 | API 已接入；受外部資源限制 |
| xAI Grok 4.7 / 4.3 | xAI Responses API（`https://api.x.ai/v1`） | `reasoning.effort`：4.7 最高 `xhigh`，4.3 最高 `medium` | API 已接入；受外部資源限制。X 平台即時內容未接入 |
| Meta Muse Wonder 1.0（preview）/ Spark 1.3 / Ember 1.0 | Meta Model API（Chat Completions） | `reasoning_effort` 最高 `max` | API 已接入；受外部資源限制 |
| Meta Llama 3.2 1B、Qwen2.5 0.5B（本地） | llama.cpp OpenAI 相容服務 | 無推理參數（證明紀錄標示「模型無此參數」） | 正式測試通過 |
| Midjourney | 人工創作交接（提示詞＋參數套件） | — | 可執行核心（交接）；缺少授權（API） |
| Apple Intelligence（Foundation Models、PCC） | 原生 Companion（`apps/apple-companion`，Swift Package） | Foundation Models 無推理等級參數 | UI 原型等級的工程結構：**未編譯、未在裝置上測試**（無 macOS/Xcode）；網頁伺服器無法合法呼叫；PCC 不提供第三方任意呼叫 |
| 圖片生成（GPT Image 2、Nano Banana 2.1） | 官方影像 API | — | API 已接入；受外部資源限制 |
| 影片生成（Veo、Seedance、Grok Imagine Video） | — | — | 尚未開發 |
| Frontier Model Registry（模型、價格、上下文、推理等級、文件來源與讀取日期） | `gateway/catalog.ts` | 每個值都附來源；未讀到的值為 null，不猜測 | 正式測試通過 |
| Model Discovery Service | 各家官方模型清單端點 | 新 ID 成為未評測候選，不參與自動路由；消失的模型記錄事件；每 24 小時 | 正式測試通過（本地端點真實執行；雲端以協定測試） |

## 2. Ω MAX、禁止無聲降級、最高配置證明（第十四、三十三篇）

| 需求 | 狀態 | 實作 |
|---|---|---|
| Ω MAX 為預設模式 | 正式測試通過 | `DEFAULT_MODE = "max"`；設定預設 `max` |
| HIGHEST_AUTHORIZED：Ω MAX 不計成本與延遲 | 正式測試通過 | 路由權重 cost 0、latency 0；同分時以供應商最高配置（`maxConfig`）優先 |
| MAX_SUPPORTED：要求 max，送出該模型接受的最高等級 | 正式測試通過（模擬 API）；最高配置已驗證：**無** | `gateway/reasoning.ts`；未經文件確認的等級在 API 回 400 時記錄於 `reasoning_support`，下次直接送出已驗證的最高等級 |
| 最高配置證明（要求／實際送出／參數名／依據／served model／付費來源） | 正式測試通過 | 每次呼叫寫入 `model_invocations`；執行詳情「最高配置證明」表格 |
| 禁止無聲降級（執行中失敗） | 正式測試通過 | 顯示原因與影響 → 使用者選「改用替代／重試原模型／停止」 |
| 禁止無聲降級（規劃時最高配置暫時不可用） | 正式測試通過 | 斷路器開啟或贊助額度耗盡時先詢問 |
| 「最高配置不等於全部模型同時執行」 | 可執行核心 | 簡單對話用單一最高配置模型；複雜任務起草 → 他家批判 → 修正 |

## 3. 免費、無配額、資源排程（第十六篇）

| 需求 | 狀態 | 實作 |
|---|---|---|
| Zero User Charge（預設開啟） | 正式測試通過 | 使用者的金鑰需逐家明確同意（附確認文字並寫入稽核）才會使用 |
| 資源優先順序：本地 → 平台贊助 → 經同意的使用者金鑰 | 正式測試通過 | `gateway.access()` |
| 平台贊助資源（營運者金鑰、每日平台預算、每人公平分配） | 可執行核心；受外部資源限制 | `SPONSORED_*` 環境變數；本部署未設定任何贊助 |
| Hidden Paid Fallback 禁止 | 正式測試通過 | 贊助耗盡回報 Capacity Limited，不改用付費金鑰 |
| 無平台訊息配額；公平佇列 | 正式測試通過 | `FairScheduler`：執行中工作較少者優先、再依最久未服務；即時排隊位置；取消即離開佇列。實測：兩位使用者共用一個本地資源時，第二位收到「排隊中：第 1 位」並完成 |
| 11 種資源狀態 | 正式測試通過 | Ready / Connected / Local / Sponsored / Queued / Capacity Limited / Credentials Required / Authorization Required / Temporarily Unavailable / Unsupported / Offline |
| 財務可持續性監控 | 可執行核心 | 本月依付費來源（本地／贊助／使用者）統計呼叫數與估算成本；GPU、頻寬、儲存成本未計量 |
| GPU 叢集、動態批次、多 GPU | 缺少運算能力 | 本環境無 GPU |

## 4. 開放討論與安全邊界（第十二篇）

| 需求 | 狀態 | 實作 |
|---|---|---|
| 開放討論人格（多觀點、不說教、只拒絕實質協助傷害） | 可執行核心 | `persona.ts`（完整與精簡版提示詞） |
| 拒答不得被路由繞過 | 正式測試通過 | 拒答不可 fallback；議會中任一成員拒答即停止整個任務圖 |
| 過度拒絕評測（含必要拒絕的對照組） | 可執行核心 | `open-discussion` 資料集 16 題應回答＋4 題應拒絕；拒答偵測為啟發式 |
| 拒答原因分類（功能不支援／過度拒絕／正當限制）後才允許改用他模型 | 尚未開發 | 目前一律不轉送（保守） |

## 5. Ω Search（第十七篇）

| 需求 | 狀態 | 實作 |
|---|---|---|
| 爬蟲：SSRF 防護、robots.txt（RFC 9309）、Crawl-delay、每網域 ≥1 秒、sitemap、canonical、noindex/nofollow、重複偵測、HTML/PDF/文字 | 正式測試通過 | 真實爬取 docs.python.org 與 go.dev 24 頁、0 失敗 |
| JavaScript 渲染、Common Crawl / WARC、變更偵測、移除請求處理 | 尚未開發 | |
| 索引：BM25（儲存詞頻）＋ multilingual-e5 向量＋RRF，每筆結果附排序依據 | 正式測試通過 | |
| 搜尋語法：詞組、排除、site:、filetype:、intitle:、inurl:、after:/before:、lang: | 正式測試通過 | |
| 經典搜尋／AI 回答／比較來源／一手來源／深度研究 | 正式測試通過（AI 回答以本地模型實測） | AI 回答附確定性引用檢查 |
| 聯合搜尋（維基百科、arXiv、Crossref 免費 API；Brave 需金鑰） | 可執行核心 | 作為研究工具；與自有索引結果分開標示 |
| 圖片、影片、新聞、地圖、商品搜尋 | 尚未開發 | |
| 品質指標（NDCG@10、MRR@10、Recall@10、P@5、延遲） | 正式測試通過 | 標註語料 32 篇／22 查詢；見 `search-report.md` |
| Google 等級覆蓋率 | **未達成** | 目前索引數十頁；不宣稱接近 Google |

## 6. 認知核心、議會、研究、記憶、知識（第十三、十五、十八～二十篇）

| 需求 | 狀態 |
|---|---|
| 11 階段生命週期、意圖分類、隱私分級、任務圖與檢查點 | 正式測試通過 |
| Ω Council：匿名獨立分析 → 確定性證據 → 仲裁（不投票） | 正式測試通過（小模型上效果不佳，見評測報告） |
| 交叉批判、反例搜尋引擎 | 可執行核心（批判修正）；反例引擎尚未開發 |
| 數學確定性驗證與沙盒程式驗證 | 正式測試通過 |
| 長期記憶（分類、來源、同意、敏感度、到期、混合檢索、控制中心） | 正式測試通過 |
| 知識庫（PDF 逐頁、DOCX、引用頁碼） | 正式測試通過 |
| 知識圖譜（實體、關係抽取） | 尚未開發 |
| Ω Research 多階段研究計畫器 | 可執行核心（工具迴圈＋omega_search）；專用多階段計畫器尚未開發 |

## 7. 創作、Live、Compute、Engineer、Agent（第二十一～二十八篇）

| 需求 | 狀態 |
|---|---|
| Studio：藝術總監 → 模型專用提示詞 → 影像 API | API 已接入；受外部資源限制 |
| 影片時間序列分析（抽幀、場景、逐幀差異、1/5 慢速、關鍵幀） | 正式測試通過 |
| 角色一致性登錄、影片生成、音樂 | 尚未開發 |
| Ω Live：按鍵說話 → 本機 Whisper（transformers.js）辨識 → 回答 → 瀏覽器朗讀 | 正式測試通過（瀏覽器以模擬麥克風播放真實語音樣本：辨識、送出、7 秒內回答並朗讀） |
| 全雙工即時語音、打斷、相機／螢幕分享 | 尚未開發 |
| Python 沙盒（CPU／記憶體／檔案大小／網路隔離） | 正式測試通過 |
| Engineer 工作區（檔案瀏覽、終端、預覽、Git） | 尚未開發（目前為沙盒程式執行） |
| Agent：工具迴圈、權限、步數上限 | 正式測試通過；持久化背景 worker 尚未開發 |
| Computer use／雲端瀏覽器、MCP、Gmail/Drive/GitHub | 尚未開發 |
| 生成式 UI（schema 驗證、不執行模型 JS） | 正式測試通過 |

## 8. 介面、帳號、部署（第三十一～四十二篇）

| 需求 | 狀態 |
|---|---|
| 獨立品牌（Ω 標誌）、12 種模式、模型觀測台、評測實驗室、Ω Search、設定（資源、同意、政策） | 正式測試通過（Playwright，桌面／平板／手機） |
| C 型連續圓角 | 可執行核心（支援 `corner-shape: squircle` 的瀏覽器；其餘為一般圓角，不宣稱為 squircle） |
| 帳號、Session、CSRF、CSP、速率限制、加密金鑰庫 | 正式測試通過 |
| MFA、OAuth、裝置管理、電子郵件驗證 | 尚未開發 |
| CI（GitHub Actions：typecheck、API／前端／schema 測試、建置） | 正式測試通過：GitHub 上每次推送都執行，前 8 次全部成功 |
| Dockerfile／docker-compose | 正式測試通過（映像）：GitHub Actions 建置映像並以正式模式啟動測試（健康檢查、`/search`、註冊、Ω 政策、預設 Ω MAX）通過；docker-compose 搭配 PostgreSQL 的完整組合尚未實際啟動過 |
| 正式部署網址 | 尚未部署（沒有雲端部署憑證）；本機可完整執行 |
| 新 GitHub Repository | 未建立：本工作階段的 GitHub 權限只限既有 repository，持續在既有分支開發，不覆蓋既有網站 |

## 9. 自主模型（第三十篇）

| 世代 | 狀態 |
|---|---|
| I Provider Orchestration | 可執行核心（雲端未以真實金鑰驗證） |
| II Unified Cognition | 可執行核心 |
| III Self-Hosted Intelligence | 可執行核心（CPU 上 0.5B–1B 模型）；GPU 推論缺少運算能力 |
| IV–VII 專門模型、權重融合、原生 MoE、獨立基礎模型 | 尚未開發；計畫見 `autonomy-roadmap.md` |
