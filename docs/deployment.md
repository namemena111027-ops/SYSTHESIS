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

GitHub Pages 之類的靜態主機**不能**單獨承載 SYNTHESIS：它需要後端、資料庫、SSE 與（選用的）推論服務。

## 以 Docker Compose 部署

> ⚠️ `Dockerfile` 與 `infrastructure/docker-compose.yml` 已撰寫，但開發環境沒有 Docker daemon，**尚未實際建置驗證**。第一次使用時請留意建置輸出。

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

## 部署後驗證清單

- [ ] `GET /api/health`：`database`、`embeddings`、`localInference`、`sandbox.available` 符合預期
- [ ] 註冊／登入；Cookie 為 `Secure; HttpOnly; SameSite=Lax`
- [ ] 設定 → 模型提供者：輸入金鑰並「儲存並測試」成功（會列出可用模型）
- [ ] 送出訊息，執行詳情顯示實際模型與成本
- [ ] 私密模式只使用本地模型
- [ ] 評測實驗室跑一個小資料集（例如 `--limit 5`）

## 成本

SYNTHESIS 本身不收費；成本來自你連接的提供者（依其官方價目計費）與你的基礎設施。

| 項目 | 估算方式 |
|---|---|
| 模型呼叫 | `model_invocations` 帳本依公開價目計算（標示「估算」）。價格未知的模型以 $5/$25 每百萬 tokens 保守估算 |
| 策略倍數 | single ≈ 1 次呼叫；critic_revision ≈ 2–3 次；議會 ≈ 成員數 + 1；數學驗證 +0–1 次（確定性檢查不呼叫模型） |
| 本地模型 | 不計 API 費用；CPU 上 1B 模型約 20 tokens/s（本開發環境，4 vCPU） |
| 嵌入向量 | 本地計算（multilingual-e5-small，約 120 MB 一次性下載），不產生 API 費用 |
| 基礎設施（參考） | 單一小型 VM（2–4 vCPU、4–8 GB RAM）+ 託管 PostgreSQL 可支撐個人／小團隊；本地 7B 以上模型建議 GPU 主機 |

預算控制：單次請求上限會排除過貴的模型或降級策略；超過今日／本月剩餘額度時會先請你授權；工具迴圈超過單次上限即停止。
