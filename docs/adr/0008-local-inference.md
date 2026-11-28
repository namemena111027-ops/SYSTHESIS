# ADR-0008：本地推論採 llama.cpp（node-llama-cpp），以 OpenAI 相容 HTTP 暴露

- 狀態：採用

## 決策
- 以 node-llama-cpp 載入 GGUF 量化模型；原生 function calling 透過 `LlamaChat.generateResponse` 取得函式呼叫而不在服務內執行，轉為 OpenAI `tool_calls` 交還給 SYNTHESIS 的權限系統。
- 模型下載僅限白名單並驗證 SHA-256；預設只綁定 127.0.0.1，可設定 bearer token。
- 開發驗證模型：Llama 3.2 1B Instruct（Meta，Llama 3.2 Community License）與 Qwen2.5 0.5B Instruct（Apache-2.0），兩個不同來源的模型使議會模式能在無雲端金鑰時真實運作。

## 後果
CPU 上只適合小模型（品質有限，評測報告如實呈現）；GPU 主機可改用較大模型或指向 vLLM。
