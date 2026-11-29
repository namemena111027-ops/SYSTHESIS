# SYNTHESIS Ω in GitHub Codespaces

The first start installs dependencies, downloads two small local models (Llama 3.2 1B and Qwen2.5 0.5B, about 1.2 GB, SHA-256 verified) and builds the web app — this takes several minutes. When it is done, the **PORTS** tab shows **SYNTHESIS Ω (8787)** and the app opens in a browser tab. Register an account on that page and start chatting.

- Everything runs inside your Codespace on GitHub's machines and uses your account's Codespaces quota. Stop the Codespace when you are done.
- Without API keys only the local models are used (free, but small: expect weaker answers). Add your own keys under 設定 → 模型與資源; Zero User Charge means they are only used after you explicitly consent per provider.
- The forwarded URL is private to you by default. Making the port public lets anyone with the URL reach your instance — only do that deliberately.
- Restart the services: `bash .devcontainer/start.sh`. Logs: `data/logs/`.
