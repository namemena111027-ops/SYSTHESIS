/**
 * Seed model catalog.
 *
 * - Model IDs, prices and context sizes come from official vendor pages read on
 *   2026-11-28 (docs/research/provider-research.md). Unknown values are null — never guessed.
 * - Capability values here are PRIORS, not measurements. Every prior is produced by
 *   one transparent rule (see `prior()`), recorded with its rationale, and carries
 *   zero observations. The capability graph blends them with evaluation results
 *   (Beta-Bernoulli update) as soon as the Evaluation Lab measures a model.
 * - Nothing here is random.
 */

import type { ReasoningSpec } from "./reasoning.js";

export const DIMENSIONS = [
  "general",
  "reasoning",
  "math",
  "coding",
  "writing",
  "chinese",
  "long_context",
  "vision",
  "tool_use",
  "instruction_following",
  "creativity",
] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export type Tier = "flagship" | "balanced" | "fast" | "local" | "specialist";
export type Feature = "tools" | "vision" | "reasoning" | "streaming" | "image_generation" | "video_generation" | "json";

export interface CatalogModel {
  providerId: string;
  modelId: string;
  displayName: string;
  family: string;
  tier: Tier;
  /** Size class for local models (affects priors). */
  localSize?: "0.5b" | "1b" | "3b" | "8b";
  features: Feature[];
  modalities: { input: string[]; output: string[] };
  contextTokens: number | null;
  maxOutputTokens: number | null;
  pricing: { inputPerMTok: number; outputPerMTok: number; source: string; asOf: string; note?: string } | null;
  license: string | null;
  /** Dimensions the vendor's own documentation emphasises for this model. */
  documentedEmphasis: Dimension[];
  documentation: { url: string; status: string };
  /** Text-only image/video generators are not chat models. */
  kind: "chat" | "image";
  /** Reasoning control as documented by the vendor (null/absent = no reasoning parameter). */
  reasoning?: ReasoningSpec | null;
  /**
   * The vendor's highest configuration named in the SYNTHESIS Ω brief (e.g. GPT-6.2 Astra,
   * Claude Fable 5.2). Used only as a tie-breaker in Ω MAX, never as a capability score.
   */
  maxConfig?: boolean;
}

/** The SYNTHESIS brief's initial division of labour — a hypothesis, explicitly not a ranking. */
export const BRIEF_HYPOTHESIS: Record<string, Dimension[]> = {
  openai: ["general", "tool_use"],
  gemini: ["vision", "long_context"],
  deepseek: ["math", "reasoning"],
  anthropic: ["coding", "writing", "long_context"],
  doubao: ["chinese"],
  xai: ["general"],
  meta: [],
  local: [],
};

const TIER_BASE: Record<Tier, number> = { flagship: 0.8, balanced: 0.72, fast: 0.62, local: 0.3, specialist: 0.6 };
const LOCAL_BASE: Record<NonNullable<CatalogModel["localSize"]>, number> = { "0.5b": 0.22, "1b": 0.3, "3b": 0.42, "8b": 0.55 };

export interface Prior {
  value: number;
  rationale: string;
}

/** The single prior rule. */
export function prior(m: CatalogModel, d: Dimension): Prior {
  if (d === "vision" && !m.features.includes("vision")) return { value: 0, rationale: "modality not supported" };
  if (d === "tool_use" && !m.features.includes("tools")) return { value: 0, rationale: "tool calling not supported" };
  const base = m.localSize ? LOCAL_BASE[m.localSize] : TIER_BASE[m.tier];
  const parts = [`${m.localSize ? `local ${m.localSize}` : m.tier} base ${base.toFixed(2)}`];
  let v = base;
  if (m.documentedEmphasis.includes(d)) {
    v += 0.06;
    parts.push("+0.06 vendor-documented emphasis");
  }
  if ((BRIEF_HYPOTHESIS[m.providerId] ?? []).includes(d)) {
    v += 0.04;
    parts.push("+0.04 SYNTHESIS brief initial hypothesis");
  }
  if (d === "long_context" && m.contextTokens !== null && m.contextTokens < 32_000) {
    v -= 0.15;
    parts.push("-0.15 context < 32K tokens");
  }
  return { value: Math.min(0.95, Math.round(v * 100) / 100), rationale: parts.join("; ") };
}

const OFFICIAL = "official vendor page read 2026-11-28; not yet live-tested with a key";

export const CATALOG: CatalogModel[] = [
  // ───────── OpenAI (developers.openai.com/api/docs/models, /pricing) ─────────
  {
    providerId: "openai", modelId: "gpt-6.2-astra", displayName: "GPT-6.2 Astra", family: "GPT-6", tier: "flagship",
    features: ["tools", "vision", "reasoning", "streaming", "json"], modalities: { input: ["text", "image"], output: ["text"] },
    contextTokens: 1_050_000, maxOutputTokens: 128_000,
    pricing: { inputPerMTok: 8, outputPerMTok: 40, source: "developers.openai.com/api/docs/pricing (standard, ≤272K)", asOf: "2026-11-28" },
    license: "proprietary (API terms)", documentedEmphasis: ["reasoning", "general"], kind: "chat", maxConfig: true,
    reasoning: { parameter: "reasoning.effort", levels: ["low", "medium", "high"], documentedMax: "high", unconfirmed: ["xhigh", "max"], source: "developers.openai.com reasoning guide (values are model-dependent: none…xhigh, max); the model page only states that `none` is rejected — xhigh/max are attempted and verified at runtime" },
    documentation: { url: "https://developers.openai.com/api/docs/models/gpt-6.2-astra", status: `${OFFICIAL}; context 1,050,000 / max output 128,000 per model page` },
  },
  {
    providerId: "openai", modelId: "gpt-6.2-sol", displayName: "GPT-6.2 Sol", family: "GPT-6", tier: "balanced",
    features: ["tools", "vision", "reasoning", "streaming", "json"], modalities: { input: ["text", "image"], output: ["text"] },
    contextTokens: null, maxOutputTokens: null,
    pricing: { inputPerMTok: 2, outputPerMTok: 10, source: "developers.openai.com/api/docs/pricing (standard, ≤272K)", asOf: "2026-11-28" },
    license: "proprietary (API terms)", documentedEmphasis: ["general"], kind: "chat",
    reasoning: { parameter: "reasoning.effort", levels: ["low", "medium", "high"], documentedMax: "high", unconfirmed: ["xhigh", "max"], source: "developers.openai.com reasoning guide (values are model-dependent: none…xhigh, max); the model page only states that `none` is rejected — xhigh/max are attempted and verified at runtime" },
    documentation: { url: "https://developers.openai.com/api/docs/models", status: `${OFFICIAL}; image input assumed from model family` },
  },
  {
    providerId: "openai", modelId: "gpt-6-luna", displayName: "GPT-6 Luna", family: "GPT-6", tier: "fast",
    features: ["tools", "streaming", "json"], modalities: { input: ["text"], output: ["text"] },
    contextTokens: null, maxOutputTokens: null,
    pricing: { inputPerMTok: 0.1, outputPerMTok: 0.5, source: "developers.openai.com/api/docs/pricing (standard)", asOf: "2026-11-28" },
    license: "proprietary (API terms)", documentedEmphasis: [], kind: "chat",
    documentation: { url: "https://developers.openai.com/api/docs/models", status: OFFICIAL },
  },
  {
    providerId: "openai", modelId: "gpt-image-2", displayName: "GPT Image 2", family: "GPT Image", tier: "specialist",
    features: ["image_generation"], modalities: { input: ["text", "image"], output: ["image"] },
    contextTokens: null, maxOutputTokens: null, pricing: null, license: "proprietary (API terms)",
    documentedEmphasis: ["creativity"], kind: "image",
    documentation: { url: "https://developers.openai.com/api/docs/models", status: `${OFFICIAL}; per-image price not read` },
  },
  // ───────── Google Gemini (aistudio.google.com/docs/models, /pricing, /thinking) ─────────
  {
    providerId: "gemini", modelId: "gemini-4-neon", displayName: "Gemini 4 Neon", family: "Gemini 4", tier: "flagship",
    features: ["tools", "vision", "reasoning", "streaming", "json"], modalities: { input: ["text", "image", "video", "audio"], output: ["text"] },
    contextTokens: null, maxOutputTokens: null,
    pricing: { inputPerMTok: 3, outputPerMTok: 15, source: "aistudio.google.com/docs/whats-new-gemini-4-neon (standard paid tier)", asOf: "2026-11-28", note: "not on the free tier; output price includes thinking tokens" },
    license: "proprietary (API terms)", documentedEmphasis: ["reasoning", "math"], kind: "chat", maxConfig: true,
    reasoning: { parameter: "thinkingConfig.thinkingLevel", levels: ["low", "medium", "high", "xhigh"], documentedMax: "xhigh", unconfirmed: [], source: "aistudio.google.com/docs/thinking: gemini-4-neon accepts low/medium/high/xhigh (default high)" },
    documentation: { url: "https://aistudio.google.com/docs/whats-new-gemini-4-neon", status: OFFICIAL },
  },
  {
    providerId: "gemini", modelId: "gemini-4-carbon", displayName: "Gemini 4 Carbon", family: "Gemini 4", tier: "flagship",
    features: ["tools", "vision", "reasoning", "streaming", "json"], modalities: { input: ["text", "image", "video", "audio"], output: ["text"] },
    contextTokens: null, maxOutputTokens: null,
    pricing: { inputPerMTok: 2, outputPerMTok: 10, source: "aistudio.google.com/docs/pricing (paid tier)", asOf: "2026-11-28", note: "rises to $4/$20 on 2026-12-01" },
    license: "proprietary (API terms)", documentedEmphasis: ["reasoning"], kind: "chat",
    reasoning: { parameter: "thinkingConfig.thinkingLevel", levels: ["low", "medium", "high"], documentedMax: "high", unconfirmed: [], source: "aistudio.google.com/docs/thinking: maximum depth on gemini-4-carbon is high (default medium)" },
    documentation: { url: "https://aistudio.google.com/docs/models", status: OFFICIAL },
  },
  {
    providerId: "gemini", modelId: "gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen", family: "Gemini 4", tier: "balanced",
    reasoning: { parameter: "thinkingConfig.thinkingLevel", levels: ["low", "medium", "high", "xhigh"], documentedMax: "xhigh", unconfirmed: [], source: "aistudio.google.com/docs/thinking: gemini-4-hydrogen accepts low/medium/high/xhigh" },
    features: ["tools", "vision", "reasoning", "streaming", "json"], modalities: { input: ["text", "image", "video", "audio"], output: ["text"] },
    contextTokens: null, maxOutputTokens: null,
    pricing: { inputPerMTok: 1.5, outputPerMTok: 7.5, source: "aistudio.google.com/docs/pricing (paid tier)", asOf: "2026-11-28" },
    license: "proprietary (API terms)", documentedEmphasis: ["general"], kind: "chat",
    documentation: { url: "https://aistudio.google.com/docs/models", status: OFFICIAL },
  },
  {
    providerId: "gemini", modelId: "gemini-3.5-flash-lite", displayName: "Gemini 3.5 Flash-Lite", family: "Gemini 3.5", tier: "fast",
    features: ["tools", "vision", "streaming", "json"], modalities: { input: ["text", "image", "video", "audio"], output: ["text"] },
    contextTokens: null, maxOutputTokens: null,
    pricing: { inputPerMTok: 0.3, outputPerMTok: 2.5, source: "aistudio.google.com/docs/pricing (paid tier)", asOf: "2026-11-28" },
    license: "proprietary (API terms)", documentedEmphasis: [], kind: "chat",
    documentation: { url: "https://aistudio.google.com/docs/models", status: OFFICIAL },
  },
  {
    providerId: "gemini", modelId: "gemini-nano-banana-2.1", displayName: "Nano Banana 2.1", family: "Gemini Image", tier: "specialist",
    features: ["image_generation"], modalities: { input: ["text", "image"], output: ["image"] },
    contextTokens: null, maxOutputTokens: null, pricing: null, license: "proprietary (API terms)",
    documentedEmphasis: ["creativity"], kind: "image",
    documentation: { url: "https://aistudio.google.com/docs/models", status: `${OFFICIAL}; price not read` },
  },
  // ───────── DeepSeek (api-docs.deepseek.com/quick_start/pricing) ─────────
  {
    providerId: "deepseek", modelId: "deepseek-v4-pro", displayName: "DeepSeek V4 Pro", family: "DeepSeek V4", tier: "flagship",
    features: ["tools", "reasoning", "streaming", "json"], modalities: { input: ["text"], output: ["text"] },
    contextTokens: 1_000_000, maxOutputTokens: 384_000,
    pricing: { inputPerMTok: 1.32, outputPerMTok: 3.96, source: "api-docs.deepseek.com pricing (peak, cache miss)", asOf: "2026-11-28", note: "off-peak is half price" },
    license: "proprietary API (open weights published separately)", documentedEmphasis: ["reasoning"], kind: "chat", maxConfig: true,
    reasoning: { parameter: "reasoning_effort + thinking.type=enabled", levels: ["low", "high", "max"], documentedMax: "max", unconfirmed: [], source: "api-docs.deepseek.com/guides/thinking_mode: reasoning_effort low/high/max (medium→high, xhigh→high)" },
    documentation: { url: "https://api-docs.deepseek.com/quick_start/pricing", status: OFFICIAL },
  },
  {
    providerId: "deepseek", modelId: "deepseek-flash", displayName: "DeepSeek Flash (V4.1)", family: "DeepSeek V4", tier: "fast",
    features: ["tools", "reasoning", "streaming", "json"], modalities: { input: ["text"], output: ["text"] },
    contextTokens: 1_000_000, maxOutputTokens: 384_000,
    pricing: { inputPerMTok: 0.3, outputPerMTok: 1.2, source: "api-docs.deepseek.com pricing (peak, cache miss)", asOf: "2026-11-28", note: "off-peak is half price" },
    license: "proprietary API (open weights published separately)", documentedEmphasis: [], kind: "chat",
    reasoning: { parameter: "reasoning_effort + thinking.type=enabled", levels: ["low", "high", "max"], documentedMax: "max", unconfirmed: [], source: "api-docs.deepseek.com/guides/thinking_mode: reasoning_effort low/high/max (medium→high, xhigh→high)" },
    documentation: { url: "https://api-docs.deepseek.com/quick_start/pricing", status: OFFICIAL },
  },
  // ───────── Anthropic (claude-api reference, cached 2026-11-03) ─────────
  {
    providerId: "anthropic", modelId: "claude-fable-5-2", displayName: "Claude Fable 5.2", family: "Claude 5", tier: "flagship",
    features: ["tools", "vision", "reasoning", "streaming", "json"], modalities: { input: ["text", "image", "pdf"], output: ["text"] },
    contextTokens: 1_000_000, maxOutputTokens: 128_000,
    pricing: { inputPerMTok: 8, outputPerMTok: 40, source: "Anthropic pricing (claude-api reference, cached 2026-11-03)", asOf: "2026-11-03" },
    license: "proprietary (API terms; 30-day retention required)", documentedEmphasis: ["reasoning", "coding", "long_context"], kind: "chat", maxConfig: true,
    reasoning: { parameter: "output_config.effort", levels: ["low", "medium", "high", "xhigh", "max"], documentedMax: "max", unconfirmed: [], source: "Anthropic API reference (cached 2026-11-03): effort low/medium/high/xhigh/max" },
    documentation: { url: "https://platform.claude.com/docs", status: "Anthropic API reference; not yet live-tested with a key" },
  },
  {
    providerId: "anthropic", modelId: "claude-opus-5-5", displayName: "Claude Opus 5.5", family: "Claude 5", tier: "flagship",
    features: ["tools", "vision", "reasoning", "streaming", "json"], modalities: { input: ["text", "image", "pdf"], output: ["text"] },
    contextTokens: 1_000_000, maxOutputTokens: 128_000,
    pricing: { inputPerMTok: 4, outputPerMTok: 20, source: "Anthropic pricing (claude-api reference, cached 2026-11-03)", asOf: "2026-11-03" },
    license: "proprietary (API terms)", documentedEmphasis: ["coding", "reasoning"], kind: "chat",
    reasoning: { parameter: "output_config.effort", levels: ["low", "medium", "high", "xhigh", "max"], documentedMax: "max", unconfirmed: [], source: "Anthropic API reference (cached 2026-11-03): effort low/medium/high/xhigh/max" },
    documentation: { url: "https://platform.claude.com/docs", status: "Anthropic API reference; not yet live-tested with a key" },
  },
  {
    providerId: "anthropic", modelId: "claude-sonnet-5-5", displayName: "Claude Sonnet 5.5", family: "Claude 5", tier: "balanced",
    features: ["tools", "vision", "reasoning", "streaming", "json"], modalities: { input: ["text", "image", "pdf"], output: ["text"] },
    contextTokens: 1_000_000, maxOutputTokens: 128_000,
    pricing: { inputPerMTok: 2, outputPerMTok: 10, source: "Anthropic pricing (claude-api reference, cached 2026-11-03)", asOf: "2026-11-03" },
    license: "proprietary (API terms)", documentedEmphasis: ["coding"], kind: "chat",
    reasoning: { parameter: "output_config.effort", levels: ["low", "medium", "high", "xhigh", "max"], documentedMax: "max", unconfirmed: [], source: "Anthropic API reference (cached 2026-11-03): effort low/medium/high/xhigh/max" },
    documentation: { url: "https://platform.claude.com/docs", status: "Anthropic API reference; not yet live-tested with a key" },
  },
  {
    providerId: "anthropic", modelId: "claude-haiku-5-5", displayName: "Claude Haiku 5.5", family: "Claude 5", tier: "fast",
    features: ["tools", "vision", "reasoning", "streaming", "json"], modalities: { input: ["text", "image"], output: ["text"] },
    contextTokens: 1_000_000, maxOutputTokens: 128_000,
    pricing: { inputPerMTok: 0.1, outputPerMTok: 0.5, source: "Anthropic pricing (claude-api reference, cached 2026-11-03; ≤100K-token prompts)", asOf: "2026-11-03" },
    license: "proprietary (API terms)", documentedEmphasis: [], kind: "chat",
    reasoning: { parameter: "output_config.effort", levels: ["low", "medium", "high", "xhigh", "max"], documentedMax: "max", unconfirmed: [], source: "Anthropic API reference (cached 2026-11-03): effort low/medium/high/xhigh/max" },
    documentation: { url: "https://platform.claude.com/docs", status: "Anthropic API reference; not yet live-tested with a key" },
  },
  // ───────── Doubao / Volcengine Ark (docs.volcengine.com/docs/82379/1330310) ─────────
  {
    providerId: "doubao", modelId: "doubao-seed-2-1-pro-260915", displayName: "Doubao Seed 2.1 Pro", family: "Doubao Seed 2.1", tier: "flagship",
    features: ["tools", "vision", "reasoning", "streaming"], modalities: { input: ["text", "image"], output: ["text"] },
    contextTokens: null, maxOutputTokens: null, pricing: null, license: "proprietary (Volcengine terms)",
    documentedEmphasis: ["chinese"], kind: "chat", maxConfig: true,
    reasoning: { parameter: "reasoning_effort + thinking.type=enabled", levels: ["low", "medium", "high"], documentedMax: "high", unconfirmed: [], source: "Ark 深度思考 guide (docs/82379/1449737, updated 2026-11-26): thinking enabled (default)/disabled; reasoning_effort accepts 7 values but xhigh/max are mapped to high for the 2-1 Pro group" },
    documentation: { url: "https://docs.volcengine.com/docs/82379/1330310", status: `${OFFICIAL}; price page not read; image input assumed from Seed family` },
  },
  {
    providerId: "doubao", modelId: "doubao-seed-2-1-lite-260915", displayName: "Doubao Seed 2.1 Lite", family: "Doubao Seed 2.1", tier: "fast",
    reasoning: { parameter: "reasoning_effort + thinking.type=enabled", levels: ["low", "medium", "high"], documentedMax: "high", unconfirmed: [], source: "Ark 深度思考 guide (docs/82379/1449737): listed with the 2-1 Pro group (xhigh/max mapped to high)" },
    features: ["tools", "reasoning", "streaming"], modalities: { input: ["text"], output: ["text"] },
    contextTokens: null, maxOutputTokens: null, pricing: null, license: "proprietary (Volcengine terms)",
    documentedEmphasis: ["chinese"], kind: "chat",
    documentation: { url: "https://docs.volcengine.com/docs/82379/1330310", status: `${OFFICIAL}; price page not read` },
  },
  // ───────── Meta Model API (dev.meta.ai/docs, read 2026-11-29) ─────────
  {
    providerId: "meta", modelId: "muse-wonder-1.0", displayName: "Muse Wonder 1.0 (preview)", family: "Muse", tier: "flagship",
    features: ["vision", "reasoning", "streaming"], modalities: { input: ["text", "image", "video", "audio", "pdf"], output: ["text"] },
    contextTokens: 1_048_576, maxOutputTokens: null,
    pricing: { inputPerMTok: 4, outputPerMTok: 20, source: "dev.meta.ai/docs/pricing-rate-limits (Standard)", asOf: "2026-11-29" },
    license: "proprietary (Meta Model API terms)", documentedEmphasis: ["reasoning", "general"], kind: "chat", maxConfig: true,
    reasoning: { parameter: "reasoning_effort", levels: ["low", "medium", "high", "xhigh", "max"], documentedMax: "max", unconfirmed: [], source: "dev.meta.ai/docs/reasoning: minimal…max; max supported on muse-wonder-1.0, muse-spark-1.3, muse-ember-1.0; none returns 400" },
    documentation: { url: "https://dev.meta.ai/docs/models.md", status: "official vendor page read 2026-11-29 (preview model); tool calling not stated; not yet live-tested with a key" },
  },
  {
    providerId: "meta", modelId: "muse-spark-1.3", displayName: "Muse Spark 1.3", family: "Muse", tier: "balanced",
    features: ["tools", "vision", "reasoning", "streaming"], modalities: { input: ["text", "image", "video", "audio", "pdf"], output: ["text"] },
    contextTokens: 1_048_576, maxOutputTokens: null,
    pricing: { inputPerMTok: 1.25, outputPerMTok: 4.25, source: "dev.meta.ai/docs/pricing-rate-limits (Standard)", asOf: "2026-11-29" },
    license: "proprietary (Meta Model API terms)",
    documentedEmphasis: ["general"], kind: "chat",
    reasoning: { parameter: "reasoning_effort", levels: ["low", "medium", "high", "xhigh", "max"], documentedMax: "max", unconfirmed: [], source: "dev.meta.ai/docs/reasoning: minimal…max; max supported on muse-wonder-1.0, muse-spark-1.3, muse-ember-1.0; none returns 400" },
    documentation: { url: "https://dev.meta.ai/docs/models.md", status: "official vendor pages (models, pricing, reasoning) read 2026-11-29; not yet live-tested with a key" },
  },
  {
    providerId: "meta", modelId: "muse-ember-1.0", displayName: "Muse Ember 1.0", family: "Muse", tier: "fast",
    features: ["tools", "vision", "reasoning", "streaming"], modalities: { input: ["text", "image", "video", "audio", "pdf"], output: ["text"] },
    contextTokens: 1_048_576, maxOutputTokens: 524_288,
    pricing: { inputPerMTok: 0.1, outputPerMTok: 0.5, source: "dev.meta.ai/docs/pricing-rate-limits (≤200K input)", asOf: "2026-11-29", note: "$0.30/$1.50 above 200K input tokens" },
    license: "proprietary (Meta Model API terms)",
    documentedEmphasis: [], kind: "chat",
    reasoning: { parameter: "reasoning_effort", levels: ["low", "medium", "high", "xhigh", "max"], documentedMax: "max", unconfirmed: [], source: "dev.meta.ai/docs/reasoning: minimal…max; max supported on muse-wonder-1.0, muse-spark-1.3, muse-ember-1.0; none returns 400" },
    documentation: { url: "https://dev.meta.ai/docs/models.md", status: "official vendor pages (models, pricing, reasoning) read 2026-11-29; context/max output from earlier read; not yet live-tested with a key" },
  },
  // ───────── xAI Grok (docs.x.ai/docs/models, read 2026-11-28) ─────────
  {
    providerId: "xai", modelId: "grok-4.7", displayName: "Grok 4.7", family: "Grok 4", tier: "flagship",
    features: ["tools", "reasoning", "streaming", "json"], modalities: { input: ["text"], output: ["text"] },
    contextTokens: 500_000, maxOutputTokens: null,
    pricing: { inputPerMTok: 2, outputPerMTok: 6, source: "docs.x.ai/docs/models (<200K-token prompts)", asOf: "2026-11-28", note: "$4/$12 at ≥200K-token prompts" },
    license: "proprietary (xAI API terms)", documentedEmphasis: ["general", "reasoning"], kind: "chat", maxConfig: true,
    reasoning: { parameter: "reasoning.effort", levels: ["low", "medium", "high", "xhigh"], documentedMax: "xhigh", unconfirmed: [], source: "docs.x.ai reasoning guide: grok-4.7 accepts low/medium/high (default)/xhigh; reasoning cannot be disabled" },
    documentation: { url: "https://docs.x.ai/docs/models", status: `${OFFICIAL}; image input not confirmed` },
  },
  {
    providerId: "xai", modelId: "grok-4.3", displayName: "Grok 4.3", family: "Grok 4", tier: "balanced",
    features: ["tools", "reasoning", "streaming", "json"], modalities: { input: ["text"], output: ["text"] },
    contextTokens: 1_000_000, maxOutputTokens: null,
    pricing: { inputPerMTok: 1.25, outputPerMTok: 2.5, source: "docs.x.ai/docs/models (<200K-token prompts)", asOf: "2026-11-28", note: "$2.50/$5 at ≥200K-token prompts" },
    license: "proprietary (xAI API terms)", documentedEmphasis: [], kind: "chat",
    reasoning: { parameter: "reasoning.effort", levels: ["low", "medium"], documentedMax: "medium", unconfirmed: [], source: "docs.x.ai reasoning guide: grok-4.3 accepts none/low (default)/medium" },
    documentation: { url: "https://docs.x.ai/docs/models", status: OFFICIAL },
  },
  // ───────── Local open-weight models (SYNTHESIS Local Inference / llama.cpp) ─────────
  {
    providerId: "local", modelId: "llama-3.2-1b-instruct", displayName: "Llama 3.2 1B Instruct (local)", family: "Llama 3.2", tier: "local", localSize: "1b",
    features: ["tools", "streaming"], modalities: { input: ["text"], output: ["text"] },
    contextTokens: 4096, maxOutputTokens: 4096,
    pricing: { inputPerMTok: 0, outputPerMTok: 0, source: "self-hosted (compute/electricity not metered)", asOf: "2026-11-28" },
    license: "Llama 3.2 Community License", documentedEmphasis: [], kind: "chat",
    documentation: { url: "https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF", status: "verified end-to-end in this repository (CPU, Q4_K_M)" },
  },
  {
    providerId: "local", modelId: "qwen2.5-0.5b-instruct", displayName: "Qwen2.5 0.5B Instruct (local)", family: "Qwen2.5", tier: "local", localSize: "0.5b",
    features: ["tools", "streaming"], modalities: { input: ["text"], output: ["text"] },
    contextTokens: 4096, maxOutputTokens: 4096,
    pricing: { inputPerMTok: 0, outputPerMTok: 0, source: "self-hosted (compute/electricity not metered)", asOf: "2026-11-28" },
    license: "Apache-2.0", documentedEmphasis: ["chinese"], kind: "chat",
    documentation: { url: "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF", status: "verified end-to-end in this repository (CPU, Q4_K_M)" },
  },
];

/** Conservative estimation price for models whose price page was not read. Flagged as assumed in cost reports. */
export const UNKNOWN_PRICE_ASSUMPTION = { inputPerMTok: 5, outputPerMTok: 25, source: "assumed (price unknown) — conservative upper estimate" };
