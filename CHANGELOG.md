# Changelog

## 0.1.0 — 2026-11-28

First working version.

- Cognitive Core: intent profiling, privacy policy with validated PII detection and redaction, explainable routing with hard eligibility, planner, strategies (single, critic→revision, council with anonymised evidence arbitration, tool loop, studio/handoff), deterministic and sandboxed verification, task graph with step checkpoints, approvals, budgets.
- Model Gateway: official-SDK adapters for OpenAI, Anthropic, Gemini, DeepSeek, Doubao (Ark), Meta Model API and any OpenAI-compatible local endpoint; BYOK vault; circuit breaker; cost ledger; capability graph.
- Local inference service (llama.cpp) verified end-to-end with Llama 3.2 1B and Qwen2.5 0.5B.
- Memory and knowledge base with local embeddings and hybrid retrieval; PDF/DOCX/text ingestion with page-located citations.
- Tools: Python sandbox, calculator, SSRF-safe web fetch, Wikipedia, arXiv, Crossref, weather, exchange rates, Brave Search (BYOK).
- ffmpeg temporal engine for video.
- Web app: chat, run details, generative UI, settings, memory center, model observatory, local model manager, evaluation lab, projects.
- Evaluation lab with programmatic graders and six datasets.
