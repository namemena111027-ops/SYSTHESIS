# SYNTHESIS

**統一認知架構的多模型人工智慧系統** — 一個以自身的認知調度、記憶、驗證與工具系統，整合 OpenAI GPT、Google Gemini、Anthropic Claude、DeepSeek、豆包、Meta（雲端 API 與 Llama 本地部署）、Midjourney（人工交接）與 Apple Intelligence（原生 App 規劃）的 AI 產品。

> **誠實聲明**：SYNTHESIS **不是**新訓練的基礎模型，也**沒有**融合任何廠商的私有權重。它是一套「多模型認知融合」系統：由自有的調度、記憶、驗證與工具架構，在合法授權範圍內協調多個模型。哪些功能已實作、已驗證、需要授權或尚未開發，請見 [功能完成度矩陣](docs/feature-matrix.md)。

*English summary: SYNTHESIS is a multi-model cognitive orchestration system — not a new foundation model. It routes each request through intent profiling, privacy policy, capability-based model selection, collaboration strategies (single / critic-revision / council with evidence arbitration / tool loop), tool-based verification, provider-independent memory and retrieval, and a unified persona. It talks to vendors only through their official APIs with the user's own keys, and runs open-weight models locally through llama.cpp.*

---

## 已在本專案中實際驗證的事

以下都在開發環境中以**真實模型**（本地 Llama 3.2 1B 與 Qwen2.5 0.5B，CPU 推論）端對端執行過，而非模擬：

| 能力 | 驗證方式 |
|---|---|
| 完整請求生命週期（理解 → 隱私 → 路由 → 規劃 → 執行 → 驗證 → 整合 → 交付） | SSE 串流到瀏覽器，執行詳情可檢視每一步 |
| **多模型議會＋證據仲裁** | Llama 算錯（17706）、Qwen 算對（20736）；確定性數學引擎標記 A 失敗／B 通過，仲裁模型依證據給出 20736，最終驗證通過 |
| 工具代理 | Llama 3.2 1B 以原生 function calling 呼叫真實工具 |
| 文件檢索與引用 | 上傳 Markdown 規章，回答正確並附來源 |
| 私密模式 | 只使用本地模型；雲端提供者被硬性排除 |
| 影片時間序列分析 | ffmpeg 實際逐幀處理 149 幀、輸出 5 倍慢速影片、準確偵測人工埋入的 2 幀畫面跳動 |
| 臺灣用語在地化 | 模型輸出的簡體字以 OpenCC（含詞彙）轉換並標示字數 |
| 本地嵌入向量記憶 | multilingual-e5-small 在伺服器端計算，記憶不需外送即可檢索 |
| 評測實驗室 | 程式化評分（無模型裁判）的實測結果寫回能力圖譜 — 見 [評測報告](docs/evaluation-report.md) |

雲端提供者（OpenAI、Anthropic、Gemini、DeepSeek、豆包、Meta）的介接程式碼以各家**官方 SDK** 撰寫，並以「模擬各家官方串流格式」的協定測試驗證解析邏輯；但因開發環境沒有任何 API 金鑰，**尚未對真實雲端服務做端對端測試**。

## 架構概覽

```mermaid
flowchart TD
  U[使用者輸入<br/>文字・圖片・檔案・影片] --> CC
  subgraph CC[Cognitive Core 認知核心]
    I[意圖引擎<br/>本地規則式剖析] --> P[隱私引擎<br/>敏感資料偵測・遮蔽・資料政策]
    P --> C[上下文重建<br/>歷史・記憶・文件檢索]
    C --> R[模型路由<br/>硬性資格 → 可解釋評分]
    R --> PL[規劃器<br/>策略・步驟・預算]
  end
  PL --> S{協作策略}
  S --> S1[單一模型]
  S --> S2[草稿 → 批判 → 修正]
  S --> S3[議會：獨立分析 → 證據仲裁]
  S --> S4[工具代理迴圈]
  S --> S5[Studio：藝術指導 → 影像模型／Midjourney 交接]
  S1 & S2 & S3 & S4 & S5 --> V[驗證引擎<br/>確定性計算・沙盒程式]
  V --> O[輸出：統一人格・在地化・生成式 UI]
  R -.-> G[Model Gateway<br/>BYOK・重試・斷路器・成本帳本]
  G -.-> OA[OpenAI] & AN[Anthropic] & GE[Gemini] & DS[DeepSeek] & DB[豆包] & ME[Meta API] & LO[本地 llama.cpp]
  S4 -.-> T[工具：Python 沙盒・計算機・網頁讀取・維基・arXiv・Crossref・天氣・匯率・知識庫]
```

詳見 [架構文件](docs/architecture.md) 與 [架構決策紀錄](docs/adr)。

## 十種工作模式

Instant 即時、**Adaptive 自適應（預設）**、Deep Reasoning 深度認知、Council 多模型議會、Research 深度研究、Studio 創作工作室、Engineer 工程、Agent 自主代理、Private 私密、Manual 專家。這些是 SYNTHESIS 自己的產品設計，不代表任何廠商提供相同模式。

## 快速開始（本機開發）

需求：Node.js 22+、pnpm 10、ffmpeg、Python 3（程式沙盒）。不需要資料庫伺服器（預設使用內嵌的 PGlite）。

```bash
pnpm install
# 程式沙盒的 Python 環境（numpy / sympy / pandas / matplotlib）
python3 -m venv data/sandbox-venv && data/sandbox-venv/bin/pip install numpy sympy pandas matplotlib

# 1) 本地模型（選用）：下載白名單模型後啟動 OpenAI 相容的 llama.cpp 服務
mkdir -p data/models
curl -L -o data/models/Llama-3.2-1B-Instruct-Q4_K_M.gguf \
  https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/Llama-3.2-1B-Instruct-Q4_K_M.gguf
LOCAL_INFERENCE_PRELOAD=llama-3.2-1b-instruct pnpm dev:local-inference   # http://127.0.0.1:8088

# 2) API + 網頁（開發模式）
pnpm dev            # API http://127.0.0.1:8787 ・ Web http://127.0.0.1:5173
```

第一次開啟網頁時註冊帳號，然後在 **設定 → 模型提供者** 貼上你自己的 API 金鑰（BYOK）。沒有任何金鑰時，系統只會使用本地模型；沒有本地模型時會清楚告訴你沒有可用模型，而不是假裝回答。

正式部署（Docker / PostgreSQL + pgvector）請見 [部署文件](docs/deployment.md)。

## 測試

```bash
pnpm typecheck
pnpm test                       # 協定測試、核心引擎單元測試、API 端對端測試（假提供者）、前端與 schema 測試
pnpm --filter @synthesis/api eval   # 命令列評測（需可用模型）
```

## 文件

| 文件 | 內容 |
|---|---|
| [docs/feature-matrix.md](docs/feature-matrix.md) | 每項需求的完成度：已驗證／已實作／需授權／未開發 |
| [docs/architecture.md](docs/architecture.md) | 元件、請求生命週期、資料模型 |
| [docs/research/provider-research.md](docs/research/provider-research.md) | 八大生態的官方接入方式、模型 ID、價格與限制（附來源與日期） |
| [docs/evaluation-report.md](docs/evaluation-report.md) | 實測結果、融合比較與消融觀察 |
| [docs/security.md](docs/security.md) | 威脅模型、已實作控制、已知缺口 |
| [docs/model-research-plan.md](docs/model-research-plan.md) | 本地部署 → 微調 → 蒸餾 → 權重融合 → 自主模型的合法路線 |
| [docs/deployment.md](docs/deployment.md) | 部署、設定、成本 |
| [docs/apple-companion.md](docs/apple-companion.md) | Apple Intelligence 原生 Companion App 設計（未實作） |
| [docs/adr/](docs/adr) | 架構決策紀錄 |

## 授權

程式碼以 Apache-2.0 授權釋出。第三方模型與元件各有授權（例如 Llama 3.2 Community License），見 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。SYNTHESIS 不包含、也不散布任何模型權重。
