# 部署與營運

## 元件

| 元件 | 必要 | 說明 |
|---|---|---|
| API + 網頁（`services/api`，同時提供 `apps/web/dist`） | ✅ | Node.js 22；單一程序 |
| PostgreSQL 16 + pgvector | 正式環境建議 | 未設定 `DATABASE_URL` 時使用內嵌 PGlite（單程序、資料在 `data/pglite`） |
| ffmpeg | 影片功能需要 | |
| Python 3 + numpy/sympy/pandas/matplotlib | 程式沙盒需要 | `SANDBOX_PYTHON` 指向 venv |
| 本地推論服務（`services/local-inference`） | 選用 | 也可改指向 Ollama / vLLM / LM Studio 的 OpenAI 相容端點 |
| 反向代理（TLS） | 正式環境需要 | 設定 `TRUST_PROXY=1`、`COOKIE_SECURE=true`、`PUBLIC_ORIGIN` |

GitHub Pages 之類的靜態主機**不能**單獨承載 SYNTHESIS：它需要後端、資料庫、SSE 與（選用的）推論服務。GitHub 上提供的是**原始碼、自動測試、經過開機測試的容器映像（GitHub Container Registry）與版本發布**；實際執行需要一台主機（VPS、雲端 VM 或自己的電腦）。

## 在 GitHub Codespaces 直接執行（最快取得可用連結）

開啟 <https://codespaces.new/namemena111027-ops/SYSTHESIS?quickstart=1>：`.devcontainer/setup.sh` 安裝相依套件、建立程式沙盒、下載白名單本地模型並驗證 SHA-256、建置網頁；`.devcontainer/start.sh` 啟動本地推論與 SYNTHESIS Ω，並自動在瀏覽器開啟 8787 埠。這兩個腳本已在全新 clone 中實際執行驗證（模型驗證、服務啟動、新帳號預設 Ω MAX 與零收費、首次對話完成）；**Codespaces 雲端環境本身尚未實際開啟測試**。轉發網址預設只有你能開；repository 為私有時，只有有權限的帳號能建立 Codespace。

## 從 GitHub 發布的映像部署（建議）

每個版本標籤（例如 `v0.2.0`）會由 `.github/workflows/release.yml` 自動：執行完整測試 → 建置映像 → **以正式模式啟動映像並測試**（健康檢查、`/search` 深層連結、註冊、Ω 政策、預設 Ω MAX）→ 通過後才推送到 `ghcr.io/namemena111027-ops/systhesis` 並建立 GitHub Release。

```bash
# 從 Release 頁面下載 docker-compose.release.yml 與 .env.example
cp .env.example .env    # 填入 SYNTHESIS_MASTER_KEY（openssl rand -hex 32）、POSTGRES_PASSWORD、PUBLIC_ORIGIN
SYNTHESIS_IMAGE=ghcr.io/namemena111027-ops/systhesis:v0.2.0 \
  docker compose -f docker-compose.release.yml --env-file .env up -d
# 選用：本地模型（CPU）
SYNTHESIS_IMAGE=ghcr.io/namemena111027-ops/systhesis:v0.2.0 \
  docker compose -f docker-compose.release.yml --env-file .env --profile local up -d
```

映像不包含任何 API 金鑰、使用者資料或模型權重。若 repository 為私有，映像也預設為私有，拉取前需 `docker login ghcr.io`（或在 GitHub 的 Package 設定改為公開）。

發布新版本：推送版本標籤（`git tag vX.Y.Z && git push origin vX.Y.Z`），或在 Actions 頁面手動執行「Release」並勾選 `publish`、填入版本（由工作流程建立標籤）。手動執行但不勾選 `publish` 時只做建置與開機測試，不發布。

## 以 Docker Compose 部署

> `Dockerfile` 已在 GitHub Actions 中實際建置，並以正式模式啟動、通過開機測試（內嵌 PGlite）。搭配 PostgreSQL + pgvector 的 compose 組合尚未實際啟動過，第一次使用時請留意輸出。

```bash
cp .env.example .env
# 填入 SYNTHESIS_MASTER_KEY（openssl rand -hex 32）、POSTGRES_PASSWORD、PUBLIC_ORIGIN
docker compose -f infrastructure/docker-compose.yml --env-file .env up -d --build
# 選用：本地模型服務（CPU）。把 GGUF 檔放進 models volume，或在「模型觀測台 → 本地模型管理」從白名單下載
docker compose -f infrastructure/docker-compose.yml --env-file .env --profile local up -d
```

程式沙盒：Docker 預設 seccomp 阻擋 user namespace，`SANDBOX_NETWORK_ISOLATION=required` 下程式執行會停用（而不是在有網路的狀態下執行）。啟用方式見 `security.md`。

## 不使用 Docker

```bash
pnpm install --frozen-lockfile
pnpm --filter @synthesis/web build
pnpm --filter @synthesis/api build
NODE_ENV=production SYNTHESIS_MASTER_KEY=... DATABASE_URL=postgres://... \
  SANDBOX_PYTHON=/opt/sandbox/bin/python node services/api/dist/main.js
```

已在開發環境驗證：正式模式啟動（強制要求主金鑰）、健康檢查、靜態資源快取標頭、SPA 深層連結、遺失資源回傳 404。

## 主要環境變數

見 `.env.example`。重點：`SYNTHESIS_MASTER_KEY`（正式環境必填；更換後既有 API 金鑰無法解密，需重新輸入）、`DATABASE_URL`、`PUBLIC_ORIGIN`、`COOKIE_SECURE`、`ALLOW_REGISTRATION`、`LOCAL_INFERENCE_URL`、`LOCAL_INFERENCE_TOKEN`、`SANDBOX_NETWORK_ISOLATION`、`EMBEDDINGS_ENABLED`。

### SYNTHESIS Ω 的資源設定

| 變數 | 作用 |
|---|---|
| `SPONSORED_<PROVIDER>_API_KEY` | 營運者提供、由營運者付費的官方金鑰（OPENAI、ANTHROPIC、GEMINI、DEEPSEEK、DOUBAO、XAI、META）。使用者用它們不被收費 |
| `SPONSORED_DAILY_USD` | 平台每日贊助預算；0（預設）＝停用贊助資源 |
| `SPONSORED_PER_USER_DAILY_USD` | 每位使用者每日公平分配（預設為總預算的 1/20） |
| `SPONSORED_CONCURRENCY`、`LOCAL_CONCURRENCY` | 共享資源的同時執行數；超出時進入公平佇列並顯示排隊位置 |
| `SEARCH_USER_AGENT` | 爬蟲身分；正式部署請加上可聯絡的網址 |
| `SEARCH_MAX_PAGES_PER_JOB` | 每個爬取工作的頁數上限 |
| `STT_ENABLED`、`STT_MODEL` | Ω Live 本機語音辨識（預設 Xenova/whisper-base，首次使用時下載） |

## 部署後驗證清單

- [ ] `GET /api/health`：`database`、`embeddings`、`localInference`、`sandbox.available` 符合預期
- [ ] 註冊／登入；Cookie 為 `Secure; HttpOnly; SameSite=Lax`
- [ ] 設定 → 模型提供者：輸入金鑰並「儲存並測試」成功（會列出可用模型）
- [ ] 送出訊息，執行詳情顯示實際模型與成本
- [ ] 私密模式只使用本地模型
- [ ] 評測實驗室跑一個小資料集（例如 `--limit 5`）
- [ ] 設定 → 模型與資源：各提供者顯示正確的資源狀態（Local／Sponsored／Authorization Required…）
- [ ] Ω MAX 回答的執行詳情有「最高配置證明」（要求 max、實際送出的等級、付費來源）
- [ ] Ω Search：爬取一個允許的網站，查詢有結果；「重新評測」產生 NDCG 等指標

## 成本

SYNTHESIS Ω 不向使用者收費、不設訊息配額。成本來自營運者的基礎設施、營運者提供的贊助額度，以及使用者**明確同意**後以自己金鑰產生的費用。詳見 `free-and-resources.md`。

| 項目 | 估算方式 |
|---|---|
| 模型呼叫 | `model_invocations` 帳本依公開價目計算（標示「估算」）。價格未知的模型以 $5/$25 每百萬 tokens 保守估算 |
| 策略倍數 | single ≈ 1 次呼叫；critic_revision ≈ 2–3 次；議會 ≈ 成員數 + 1；數學驗證 +0–1 次（確定性檢查不呼叫模型） |
| 本地模型 | 不計 API 費用；CPU 上 1B 模型約 20 tokens/s（本開發環境，4 vCPU） |
| 嵌入向量 | 本地計算（multilingual-e5-small，約 120 MB 一次性下載），不產生 API 費用 |
| 基礎設施（參考） | 單一小型 VM（2–4 vCPU、4–8 GB RAM）+ 託管 PostgreSQL 可支撐個人／小團隊；本地 7B 以上模型建議 GPU 主機 |

預算控制：單次請求上限會排除過貴的模型或降級策略；超過今日／本月剩餘額度時會先請你授權；工具迴圈超過單次上限即停止。
