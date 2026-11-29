# 安全與隱私

## 威脅模型（摘要）

| 資產 | 威脅 | 控制 |
|---|---|---|
| 使用者的 API 金鑰 | 資料庫外洩、前端洩漏、日誌洩漏、送往錯誤主機 | AES-256-GCM 加密（AAD 綁定使用者＋提供者）；API 只回傳末四碼；日誌遮蔽 cookie／authorization；錯誤訊息遮蔽類金鑰字串；Anthropic SDK 一律傳入明確 Base URL，避免讀取環境變數 `ANTHROPIC_BASE_URL` 把金鑰送到非預期主機 |
| 私人資料 | 未經同意外送、同時傳給多家 | 本地隱私引擎（身分證校驗碼、Luhn、金鑰格式、私鑰、密碼、健康與財務關鍵詞）；高敏感時禁止多家同時傳送、外送前遮蔽；私密模式只允許本地提供者；敏感記憶永不外送 |
| 帳號 | 密碼破解、session 竊取、CSRF | scrypt（N=2^15）；session token 只以 SHA-256 存庫；httpOnly + SameSite=Lax cookie（正式環境 Secure）；狀態變更請求需自訂標頭 `x-synthesis-request`（跨站無法在無 CORS 預檢下送出，且伺服器不允許 CORS）；可設定 `PUBLIC_ORIGIN` 檢查 Origin；登入／註冊速率限制 |
| 伺服器 | 模型生成的程式碼、SSRF、上傳檔案 | 見下文 |
| 使用者瀏覽器 | XSS、模型輸出注入 | 嚴格 CSP（`script-src 'self'`、無 inline script、`frame-ancestors 'none'`）；Markdown 經 DOMPurify；外部圖片不自動載入；生成式 UI 只渲染通過 zod schema 的已登錄元件，從不執行模型產生的 HTML/JS；使用者上傳與產物以 `Content-Security-Policy: sandbox`、`nosniff` 提供，非點陣圖一律 `attachment` 下載（避免上傳 HTML/SVG 造成儲存型 XSS） |
| 模型行為 | Prompt injection（網頁、文件、工具結果） | 外部內容包在 `<untrusted_content>` 並在系統提示中聲明為資料；模型的工具呼叫只是「請求」，由權限系統決定是否執行；有副作用的工具需使用者授權 |

## 程式沙盒

- 每次執行獨立暫存目錄、`python -I`（忽略環境變數與使用者套件）、最小環境變數。
- `prlimit`：CPU 秒數、位址空間、檔案大小上限；牆鐘逾時後終止整個程序群組；stdout/stderr 上限 64 KB。
- 網路隔離：`unshare -rn` 建立空的網路命名空間。`SANDBOX_NETWORK_ISOLATION`：
  - `required`（正式環境預設）：無法隔離時**停用**程式執行，而不是在有網路的情況下執行；
  - `preferred`（開發預設）：能隔離就隔離，每次結果都標示是否已隔離；
  - `off`：不隔離。
- Docker 預設 seccomp 會阻擋 user namespace，因此 compose 預設下程式執行會被停用。啟用方式（擇一）：以允許 `unshare` 的自訂 seccomp profile 執行；或使用 gVisor（`runsc`）等更強的隔離；或把沙盒拆成獨立、`network_mode: none` 的容器服務（建議的多租戶做法，尚未實作）。
- 這是程序層級隔離，適合單一租戶或自架；多租戶 SaaS 應改用 gVisor／Firecracker／每次執行一個容器。

## SSRF 防護（web_fetch 等網路工具）

只允許 http/https、拒絕帳密網址與內部主機名；每一跳（含重新導向，最多 3 次）都解析 DNS 並拒絕私有、迴路、鏈路本地、CGNAT、多播與雲端中繼資料位址；回應大小與時間上限。**已知限制**：DNS 解析與實際連線之間存在 rebinding 時間差；在出口代理後方時由代理解析。高風險部署應在網路層再加一道出口白名單。

## 使用者自訂 Base URL

伺服器會把使用者的金鑰送到提供者的 Base URL，因此這也是 SSRF 入口：雲端提供者的自訂 Base URL 必須是 `https` 且解析到公開位址；「本地模型」端點只有在 `ALLOW_CUSTOM_LOCAL_ENDPOINTS=true` 時才能由使用者自訂（正式環境預設關閉，由管理者以 `LOCAL_INFERENCE_URL` 設定）。

## 上傳

大小上限 50 MB；圖片限 PNG/JPEG/GIF/WebP；檔案以隨機 ID 存放於使用者目錄，不使用原檔名作路徑；下載時以 `attachment` 提供並附 sandbox CSP。未實作：防毒掃描（建議以 ClamAV 等在上傳管線加入）。

## 本地推論服務

預設只綁定 `127.0.0.1`；可設定 `LOCAL_INFERENCE_TOKEN` 要求 bearer token（以 timing-safe 比較）；模型下載只允許白名單項目並驗證 SHA-256，避免任意網址下載。

## 稽核

登入、註冊、金鑰新增／刪除、設定變更、記憶刪除、授權決定、本地模型操作寫入 `audit_logs`；每次模型呼叫寫入 `model_invocations`（不含原始內容）；每次工具呼叫寫入 `tool_calls`。

## SYNTHESIS Ω 新增的控制

| 面向 | 控制 |
|---|---|
| 安全政策不可被路由繞過 | 模型拒答（`stop_reason: refusal`、`content_filter` 等）不可 fallback 到其他供應商；議會中任一成員拒答即停止整個任務圖，仲裁不執行。Anthropic 自家的伺服器端 refusal fallback 屬於該供應商的政策範圍，予以保留並在執行詳情顯示 served model |
| 付費同意 | Zero User Charge 預設開啟；使用者金鑰需逐家同意（勾選確認文字），同意／撤銷寫入 `audit_logs`。贊助額度耗盡時不改用付費金鑰 |
| 平台贊助金鑰 | 只從伺服器環境變數 `SPONSORED_<PROVIDER>_API_KEY` 讀取，從不回傳前端、不寫入資料庫；贊助呼叫一律送往官方預設端點（忽略使用者自訂 Base URL，避免把營運者金鑰送到使用者指定的主機） |
| 最高配置證明 | 只記錄要求／送出的推理等級、參數名、served model、付費來源；不記錄金鑰、不要求或保存供應商的隱藏推理內容 |
| Ω Search 爬蟲 | 每一跳都經過 SSRF 檢查（只允許公開位址）；遵守 robots.txt 與 Crawl-delay；每網域每秒最多一次；不登入、不繞過付費牆／驗證／CAPTCHA、不執行 JavaScript；頁面內容以 `<untrusted_content>` 交給模型；每位使用者同時一個爬取工作，全站一次一個工作 |
| 搜尋隱私 | 查詢指標只存延遲、結果數與語法種類，不存查詢文字 |
| Ω Live 語音 | 錄音只在使用者按下時進行，結束即停止麥克風軌道；語音在本伺服器以 Whisper 辨識，不傳給第三方；音訊上限 20 MB／120 秒，不保存原始音訊。朗讀使用瀏覽器的語音合成（部分瀏覽器的語音為線上服務，由瀏覽器決定） |
| 模型探索 | 只呼叫官方模型清單端點（不產生推論費用）；新模型 ID 只成為候選，未評測前不參與自動路由 |
| 評測 | 系統層級評測自動拒絕所有授權請求（沒有人在場時不執行有副作用的動作或降級） |

## 已知缺口（尚未實作）

- MFA、OAuth/SSO、帳號鎖定策略
- 上傳檔案防毒掃描
- 每位使用者的儲存配額
- 沙盒的多租戶強隔離（gVisor/Firecracker）
- 記憶與檔案的靜態加密（目前依賴資料庫／磁碟層加密；API 金鑰本身已應用層加密）
- 主金鑰輪替工具（目前更換 `SYNTHESIS_MASTER_KEY` 需要使用者重新輸入金鑰）
