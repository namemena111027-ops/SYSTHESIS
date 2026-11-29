# Apple Intelligence Companion（工程結構，未編譯）

> 狀態：`apps/apple-companion/` 已建立 Swift Package 工程結構（Foundation Models 封裝、隱私路由、伺服器串流客戶端、SwiftUI 畫面、測試），但開發環境沒有 macOS／Xcode／Swift 工具鏈，**尚未編譯、尚未在任何裝置上執行**，不視為完成。以下平台細節需以 Apple 最新文件為準。

## 為什麼需要原生 App

Apple 的 Foundation Models 框架在裝置上執行，只能由原生 App（Swift）呼叫。網頁、PWA 或 SYNTHESIS 伺服器都**無法**直接使用它，也不能讀取相簿、聯絡人、郵件或訊息。SYNTHESIS 不會把自建的本地推論稱為 Apple Private Cloud Compute。

## 角色

Companion App 讓 SYNTHESIS 在使用者的 iPhone／iPad／Mac 上取得「裝置端」能力，作為一個特殊的本地提供者：

```
SYNTHESIS 伺服器 ──(配對、端對端加密的工作佇列)── Companion App
                                                    ├─ Foundation Models：裝置端摘要、分類、改寫
                                                    ├─ 本地語意搜尋（使用者授權的檔案）
                                                    ├─ App Intents / 捷徑 / 分享選單
                                                    └─ 離線助理
```

## 能力分界

| 能力 | 網頁 | PWA | 原生 App |
|---|---|---|---|
| 一般聊天、檔案上傳 | ✅ | ✅ | ✅ |
| 推播通知 | — | 部分 | ✅ |
| 裝置端模型（Foundation Models） | ❌ | ❌ | ✅（支援的裝置與系統版本） |
| 分享選單、捷徑、App Intents | ❌ | ❌ | ✅ |
| 相簿、聯絡人、郵件 | ❌ | ❌ | 僅在使用者逐項授權後 |

## 協定草案

1. 配對：使用者在網頁產生一次性配對碼，App 掃描後交換公鑰，伺服器只儲存裝置公鑰。
2. 路由：隱私引擎判定「本地優先」或私密模式時，若有在線且具備能力的 Companion，`apple` 提供者成為合格候選。
3. 任務以裝置公鑰加密，App 在本地完成後回傳結果；伺服器不保留明文。
4. App 不在線時，路由器把 `apple` 標為不可用（與現行 `native_only` 狀態一致），不會改送雲端，除非使用者的隱私設定允許。

## 實作步驟

1. SwiftUI 殼層 + 登入（與網頁相同帳號）
2. Foundation Models `LanguageModelSession` 封裝為 SYNTHESIS 提供者協定（串流、結構化輸出）
3. 配對與加密工作佇列（伺服器端新增 `devices`、`device_jobs` 資料表）
4. App Intents 與分享選單
5. 在支援的實機上以評測實驗室資料集評測，結果寫回能力圖譜
