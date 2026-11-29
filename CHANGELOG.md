# Changelog

## 0.2.0 — SYNTHESIS Ω (2026-11-29)

- Ω MAX default mode; 12 modes (adds Live and Offline; Deep Reasoning became Ω MAX).
- Reasoning levels per model from official docs (OpenAI, Gemini 4 Neon/Carbon/Hydrogen, Claude Fable 5.2/Opus 5.5, DeepSeek, Ark, xAI Grok, Meta Muse); MAX_SUPPORTED resolution with runtime verification of unconfirmed levels; per-call max-config proof.
- No silent downgrade: switch / retry / stop dialog at run time and at planning time.
- Refusals are never re-routed to another vendor; a refusing council member stops the council.
- Zero User Charge (default): local → operator-sponsored → user key only with explicit per-provider consent; sponsored budgets with per-user fair share; no hidden paid fallback.
- Fair resource scheduler with live queue positions instead of message quotas; 11 resource statuses.
- New providers/models: xAI Grok 4.7/4.3, Claude Fable 5.2, Gemini 4 Neon, Meta Muse Wonder 1.0.
- Ω Search: robots.txt-respecting crawler, hybrid BM25 + vector index, operators, AI answer with citation check, compare/primary views, relevance evaluation (NDCG/MRR/Recall/P@5).
- Model Discovery Service; Ω Live push-to-talk with local Whisper; open-discussion persona and evaluation; product policy file; Ω brand.
- Fixes: see docs/bug-report.md (Ω1–Ω13).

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
