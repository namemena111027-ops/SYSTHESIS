# ADR-0001：TypeScript 模組化單體 + 可替換的本地推論服務

- 狀態：採用（2026-11-28）

## 背景
需求涵蓋聊天、調度、記憶、工具、評測與介面。第一天就拆成數十個微服務會讓部署與除錯成本遠高於收益。

## 決策
- pnpm monorepo：`apps/web`、`services/api`、`services/local-inference`、`packages/schemas`。
- API 是模組化單體（gateway / core / memory / knowledge / tools / evaluation 各自封裝），以共享 schema 套件定義前後端契約。
- 本地推論是獨立服務，透過 OpenAI 相容 HTTP 介接，可替換為 Ollama、vLLM、LM Studio。

## 後果
單一程序即可運作與測試；需要時可把模組拆出（例如沙盒、背景 worker）。前後端型別一致。
