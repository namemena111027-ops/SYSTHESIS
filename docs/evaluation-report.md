# 評測報告（2026-11-28）

> 所有數字都來自本專案評測實驗室的實際執行紀錄（`evaluation_runs`），評分全為程式化（數值比對、選項比對、格式限制、OpenCC 字形檢查、沙盒中執行隱藏測試），**沒有使用模型當裁判**。樣本數小（8–20 題），差異只能視為方向性觀察，不是統計上顯著的排名。

## 設定

| 項目 | 值 |
|---|---|
| 硬體 | 4 vCPU、15 GB RAM、無 GPU（雲端開發容器） |
| 模型 | 本地 Llama 3.2 1B Instruct（Q4_K_M）、Qwen2.5 0.5B Instruct（Q4_K_M），llama.cpp CPU 推論 |
| 雲端模型 | 未評測（開發環境沒有任何 API 金鑰） |
| 模型層級評測 | 直接呼叫 gateway，temperature 0，不加系統提示、不經 SYNTHESIS 流程 |
| 系統層級評測 | 經完整 SYNTHESIS 流程（意圖、路由、策略、驗證、在地化），使用沒有記憶的獨立評測帳號；每題建立暫時對話並於完成後刪除 |
| 資料集 | 見 `evaluations/datasets/index.json`；數學答案以 Python 計算 |

RESULTS_PLACEHOLDER
