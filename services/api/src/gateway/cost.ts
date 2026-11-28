import type { Usage } from "@synthesis/schemas";
import { CATALOG, UNKNOWN_PRICE_ASSUMPTION, type CatalogModel } from "./catalog.js";
import type { TokenUsage } from "./types.js";

export interface PriceInfo {
  inputPerMTok: number;
  outputPerMTok: number;
  assumed: boolean;
  source: string;
}

export function priceOf(providerId: string, modelId: string, catalog: CatalogModel[] = CATALOG): PriceInfo {
  const m = catalog.find((c) => c.providerId === providerId && c.modelId === modelId);
  if (m?.pricing) return { inputPerMTok: m.pricing.inputPerMTok, outputPerMTok: m.pricing.outputPerMTok, assumed: false, source: m.pricing.source };
  if (providerId === "local") return { inputPerMTok: 0, outputPerMTok: 0, assumed: false, source: "self-hosted" };
  return { ...UNKNOWN_PRICE_ASSUMPTION, assumed: true };
}

/** Cost from token usage. Always `estimated: true`: providers bill; we compute from the published price table. */
export function costOf(providerId: string, modelId: string, u: TokenUsage): Usage {
  const p = priceOf(providerId, modelId);
  const cached = u.cachedInputTokens ?? 0;
  // Cached input is typically billed at a steep discount; without per-model cache prices we
  // conservatively bill it at full input price.
  const costUsd = (u.inputTokens * p.inputPerMTok + u.outputTokens * p.outputPerMTok) / 1_000_000;
  return { inputTokens: u.inputTokens, outputTokens: u.outputTokens, cachedInputTokens: cached, costUsd, estimated: true };
}

/**
 * Rough token estimate before a call (for budget pre-flight). CJK text runs ~1 token per
 * character; Latin text ~4 characters per token. Deliberately errs high.
 */
export function estimateTokens(text: string): number {
  let cjk = 0;
  for (const ch of text) if (/[぀-ヿ㐀-鿿豈-﫿가-힯]/.test(ch)) cjk++;
  const rest = text.length - cjk;
  return Math.ceil(cjk * 1.1 + rest / 3.5) + 8;
}

export function estimateCost(providerId: string, modelId: string, inputTokens: number, outputTokens: number): { usd: number; assumed: boolean } {
  const p = priceOf(providerId, modelId);
  return { usd: (inputTokens * p.inputPerMTok + outputTokens * p.outputPerMTok) / 1_000_000, assumed: p.assumed };
}

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cachedInputTokens: (a.cachedInputTokens ?? 0) + (b.cachedInputTokens ?? 0),
    costUsd: a.costUsd + b.costUsd,
    estimated: a.estimated || b.estimated,
  };
}

export const ZERO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, costUsd: 0, estimated: true };
