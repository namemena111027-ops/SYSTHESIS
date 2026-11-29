# SYNTHESIS Ω in GitHub Codespaces

The first start installs dependencies, downloads two small local models (Llama 3.2 1B and Qwen2.5 0.5B, about 1.2 GB, SHA-256 verified) and builds the web app — this takes several minutes. When it is done, the **PORTS** tab shows **SYNTHESIS Ω (8787)** and the app opens in a browser tab. Register an account on that page and start chatting.

- Everything runs inside your Codespace on GitHub's machines and uses your account's Codespaces quota. Stop the Codespace when you are done.
- Without API keys only the local models are used (free, but small: expect weaker answers). Add your own keys under 設定 → 模型與資源; Zero User Charge means they are only used after you explicitly consent per provider.
- The forwarded URL is private to you by default. Making the port public lets anyone with the URL reach your instance — only do that deliberately.
## 模型顯示「不可用」時

- **雲端模型（GPT、Claude、Gemini、Grok、DeepSeek、豆包、Muse）不可用是預期的**：Codespace 裡沒有任何 API 金鑰。要使用它們，請在「設定 → 模型與資源」貼上你自己的金鑰並勾選同意付費（零使用者收費模式下，未同意前不會使用）。
- **本地模型（Llama、Qwen）不可用**：在 Codespace 下方的「終端機」執行

  ```bash
  bash .devcontainer/start.sh
  ```

  它會檢查並補下載模型檔（SHA-256 驗證）、啟動或重啟本地推論服務、等到模型真的載入，再顯示每一項的狀態；完成後重新整理 SYNTHESIS 分頁。若仍失敗，輸出最後會附上紀錄（`data/logs/`）。
- 第一次建立 Codespace 時，安裝與下載需要幾分鐘；在完成前開啟頁面，本地模型也會暫時顯示不可用。
