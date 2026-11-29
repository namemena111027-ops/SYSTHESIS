# SYNTHESIS Ω

**Ultimate Unified Intelligence System ・ 終極統合型人工智慧系統** — 一套以自己的認知調度、記憶、驗證、搜尋引擎與工具系統，整合 OpenAI GPT、Google Gemini、Anthropic Claude、DeepSeek、豆包、xAI Grok、Meta（Muse API 與本地 Llama）、Midjourney（合法人工交接）與 Apple Intelligence（原生 App 規劃）的 AI 產品。

> **誠實聲明**：SYNTHESIS Ω **不是**新訓練的基礎模型，也**沒有**融合任何廠商的私有權重；它是「多模型協作人工智慧系統」。它**不向使用者收費、不設平台訊息配額**，但上游模型的費用與配額仍然存在——本部署能真正免費提供的是在營運者硬體上執行的本地模型與工具。開發環境**沒有任何雲端 API 金鑰**，所以所有雲端旗艦模型（GPT-6.2 Astra、Claude Fable 5.2、Gemini 4 Neon…）都只到「API 已接入」，**沒有任何一個「最高配置已驗證」**。逐項狀態見 [功能完成度矩陣](docs/feature-matrix.md)。

*English: SYNTHESIS Ω is a multi-model orchestration system, not a foundation model. Ω MAX requests each model's highest documented reasoning level and records what was actually submitted; it never switches models silently. Zero User Charge is on by default (local → operator-sponsored → user key only with explicit per-provider consent), there are no message quotas (a fair queue schedules shared capacity), refusals are never re-routed to another vendor, and Ω Search is a small, robots.txt-respecting independent search engine with measured ranking quality.*

**直接使用：** [![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/namemena111027-ops/SYSTHESIS?quickstart=1) — 在你的 GitHub 帳號下建立雲端環境，自動安裝、下載兩個本地模型（SHA-256 驗證）並開啟可用的 SYNTHESIS Ω（首次約需數分鐘；使用你帳號的 Codespaces 額度，用完請停止）。說明見 [.devcontainer/README.md](.devcontainer/README.md)。

---

## 這一版做到什麼（皆在本環境實際執行）

| 能力 | 實證 |
|---|---|
| **Ω MAX 最高配置** | 每次呼叫要求 `max`，依官方文件解析各模型接受的最高等級（GPT `reasoning.effort`、Claude `output_config.effort`、Gemini `thinkingLevel`、DeepSeek／豆包／Grok／Meta 各自參數）；未經文件確認的等級遭 API 拒絕時記錄並逐級調整，全程寫入「最高配置證明」（要求／實際送出／參數／依據／served model／付費來源） |
| **禁止無聲降級** | 旗艦失敗或暫時不可用時顯示原因與影響，由使用者選「改用替代／重試／停止」 |
| **零使用者收費** | 本地 → 平台贊助 → 使用者金鑰（逐家明確同意並稽核）；贊助用完不會改用付費金鑰 |
| **無訊息配額，公平佇列** | 共享資源以「執行中較少 → 最久未服務」排程，對話中即時顯示排隊位置 |
| **安全不可被路由繞過** | 模型拒答時不轉送給他家；議會中任一成員拒答即停止 |
| **Ω Search** | 遵守 robots.txt（RFC 9309）的爬蟲實際索引 docs.python.org 與 go.dev 24 頁（0 失敗）；BM25＋向量混合排序、進階語法、AI 回答附引用檢查；標註語料上 NDCG@10 0.889（混合）／0.908（向量）／0.810（BM25） |
| **評測與消融** | 程式化評分、無模型裁判；精簡提示詞＋低溫度使 Instant 數學由 8/20 → 14/20；也如實記錄融合反而變差的案例 —— 見 [評測報告](docs/evaluation-report.md) |
| **Ω Live 語音** | 按鍵說話，本機 Whisper 辨識（不外傳），瀏覽器朗讀 |
| **模型探索** | 定期比對官方模型清單；新模型只成為未評測候選 |
| 認知核心、議會證據仲裁、確定性驗證、記憶、知識庫、Python 沙盒、影片逐幀分析、生成式 UI | 第一版已端對端驗證，持續通過測試 |

## 十二種模式

**Ω MAX（預設）**、Ω Council、Adaptive、Instant、Ω Research、Ω Studio、Ω Engineer、Ω Agent、Ω Live、Ω Private、Ω Offline、Ω Manual。都是產品能力，不是付費方案；只有實際具備資源的能力才會被使用。

## 架構

```mermaid
flowchart TD
  U[使用者：文字・圖片・檔案・影片・語音] --> CC
  subgraph CC[Ω Cognitive Core]
    I[意圖] --> P[隱私與風險] --> C[上下文：記憶・文件・Ω Search]
    C --> R[路由：授權資源 → 可解釋評分<br/>Ω MAX = 最高授權配置] --> PL[規劃：策略・推理等級・預算]
  end
  PL --> S{協作策略}
  S --> S1[單一模型] & S2[起草 → 他家批判 → 修正] & S3[議會：獨立分析 → 證據仲裁] & S4[工具代理] & S5[Studio／Midjourney 交接]
  S1 & S2 & S3 & S4 & S5 --> V[驗證：確定性計算・沙盒程式・引用檢查] --> O[統一人格・在地化・生成式 UI・朗讀]
  R -.-> G[Model Gateway<br/>零收費存取判斷・公平佇列・推理等級解析・證明帳本・斷路器]
  G -.-> L[本地 llama.cpp] & SP[平台贊助金鑰] & K[使用者金鑰（需同意）]
  C -.-> SE[Ω Search<br/>爬蟲・BM25＋向量・語法]
```

## 快速開始（本機）

需求：Node.js 22+、pnpm 10、ffmpeg、Python 3。預設使用內嵌 PGlite，不需要資料庫伺服器。

```bash
pnpm install
python3 -m venv data/sandbox-venv && data/sandbox-venv/bin/pip install numpy sympy pandas matplotlib

# 本地模型（免費、資料不外傳）
mkdir -p data/models
curl -L -o data/models/Llama-3.2-1B-Instruct-Q4_K_M.gguf \
  https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/Llama-3.2-1B-Instruct-Q4_K_M.gguf
LOCAL_INFERENCE_PRELOAD=llama-3.2-1b-instruct pnpm dev:local-inference   # http://127.0.0.1:8088

pnpm dev            # API http://127.0.0.1:8787 ・ Web http://127.0.0.1:5173
```

旗艦模型的兩種合法來源：

- **營運者贊助**（使用者免費）：在伺服器設定 `SPONSORED_OPENAI_API_KEY`、`SPONSORED_ANTHROPIC_API_KEY`…與 `SPONSORED_DAILY_USD`（每日平台預算）、`SPONSORED_PER_USER_DAILY_USD`（每人公平分配）。
- **使用者自己的金鑰**：設定 → 模型與資源，貼上金鑰並勾選同意由該供應商向你收費。

## 從 GitHub 發布的映像執行

每個版本標籤都會在 GitHub Actions 中測試、建置映像、以正式模式啟動並驗證後，才發布到 GitHub Container Registry 與 Releases：

```bash
cp .env.example .env   # 填入 SYNTHESIS_MASTER_KEY（openssl rand -hex 32）與 POSTGRES_PASSWORD
SYNTHESIS_IMAGE=ghcr.io/namemena111027-ops/systhesis:v0.2.0 \
  docker compose -f infrastructure/docker-compose.release.yml --env-file .env up -d
# 開啟 http://localhost:8787
```

GitHub 本身無法執行後端（Pages 只能放靜態檔案），所以「部署」需要一台能跑 Docker 的主機。

## 測試

```bash
pnpm typecheck
pnpm test        # 協定測試、核心引擎、Ω 政策（拒答、推理協商、降級、零收費、探索）、公平佇列、Ω Search（robots、語法、排序、爬蟲）、前端
```

## 文件

| 文件 | 內容 |
|---|---|
| [功能完成度矩陣](docs/feature-matrix.md) | 每項需求的真實狀態 |
| [最高配置驗證](docs/max-config-verification.md) | 各模型的推理參數、送出規則與實際證明紀錄 |
| [免費與資源報告](docs/free-and-resources.md) | 誰付費、什麼真的免費、上游配額、如何維持運作 |
| [搜尋系統報告](docs/search-report.md) | 索引範圍、排序評測、限制 |
| [評測報告](docs/evaluation-report.md) | 單模型 vs 融合、消融實驗 |
| [安全與隱私](docs/security.md) | 威脅模型、資料流向、Ω 新增控制 |
| [BUG 與修補報告](docs/bug-report.md) | 發現、根本原因、修補、驗證 |
| [自主模型發展路線](docs/autonomy-roadmap.md) | 七個世代與進入條件 |
| [架構](docs/architecture.md)・[部署](docs/deployment.md)・[供應商研究](docs/research/provider-research.md)・[Apple Companion](docs/apple-companion.md)・[ADR](docs/adr) | |

## 授權

Apache-2.0。第三方模型與元件各有授權（例如 Llama 3.2 Community License），見 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。本專案不包含、也不散布任何模型權重或金鑰。
