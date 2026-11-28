import type { ModeId, RoutingCandidate } from "@synthesis/schemas";
import type { Db } from "../db/index.js";
import { DIMENSIONS, type Dimension, type Feature } from "../gateway/catalog.js";
import { estimateCost } from "../gateway/cost.js";
import type { ModelRegistry, RegistryModel } from "../gateway/registry.js";
import { getProvider } from "../gateway/providers.js";
import type { DataPolicy } from "./privacy.js";
import type { TaskProfile } from "./intent.js";

export interface RouteRequest {
  mode: ModeId;
  profile: TaskProfile;
  policy: DataPolicy;
  usableProviders: Set<string>;
  /** Why a provider is not usable (resource status detail), for explainable eligibility. */
  unavailableReasons?: Map<string, string>;
  localModels: string[];
  requiredFeatures: Feature[];
  /** Text tokens (images excluded). */
  estimatedInputTokens: number;
  /** Images in the request: ~800 tokens each for vision models, a short placeholder for text-only models. */
  imageCount?: number;
  expectedOutputTokens: number;
  perCallBudgetUsd: number;
  /** Manual mode pins. */
  pin?: { providerId?: string; modelId?: string };
}

export interface Ranked {
  model: RegistryModel;
  eligible: boolean;
  score: number;
  capability: number;
  reliability: number;
  estimatedUsd: number;
  priceAssumed: boolean;
  expectedLatencyMs: number;
  reasons: string[];
}

// Ω MAX ignores cost and latency entirely: highest authorized capability wins.
const MODE_WEIGHTS: Record<ModeId, { cap: number; rel: number; cost: number; lat: number }> = {
  max: { cap: 0.85, rel: 0.15, cost: 0, lat: 0 },
  instant: { cap: 0.4, rel: 0.15, cost: 0.2, lat: 0.25 },
  live: { cap: 0.35, rel: 0.15, cost: 0.15, lat: 0.35 },
  offline: { cap: 0.6, rel: 0.2, cost: 0, lat: 0.2 },
  adaptive: { cap: 0.55, rel: 0.15, cost: 0.15, lat: 0.15 },
  council: { cap: 0.75, rel: 0.15, cost: 0.05, lat: 0.05 },
  research: { cap: 0.6, rel: 0.2, cost: 0.1, lat: 0.1 },
  studio: { cap: 0.6, rel: 0.2, cost: 0.1, lat: 0.1 },
  engineer: { cap: 0.65, rel: 0.2, cost: 0.1, lat: 0.05 },
  agent: { cap: 0.6, rel: 0.25, cost: 0.1, lat: 0.05 },
  private: { cap: 0.6, rel: 0.2, cost: 0, lat: 0.2 },
  manual: { cap: 0.55, rel: 0.15, cost: 0.15, lat: 0.15 },
};

const TIER_LATENCY: Record<string, number> = { fast: 2500, balanced: 5000, flagship: 9000, local: 6000, specialist: 15000 };

interface Stats {
  ok: number;
  n: number;
  meanLatency: number | null;
}

export class Router {
  constructor(
    private db: Db,
    private registry: ModelRegistry,
  ) {}

  /** Per-model reliability and latency from this user's own recent invocations. */
  async stats(userId: string): Promise<Map<string, Stats>> {
    const r = await this.db.query<{ provider_id: string; model_id: string; ok: string; n: string; lat: number | null }>(
      `SELECT provider_id, model_id,
              count(*) FILTER (WHERE status IN ('succeeded','refused')) AS ok,
              count(*) FILTER (WHERE status <> 'cancelled') AS n,
              avg(latency_ms) FILTER (WHERE status='succeeded') AS lat
       FROM model_invocations WHERE user_id=$1 AND created_at > now() - interval '30 days'
       GROUP BY provider_id, model_id`,
      [userId],
    );
    return new Map(r.rows.map((x) => [`${x.provider_id}/${x.model_id}`, { ok: Number(x.ok), n: Number(x.n), meanLatency: x.lat === null ? null : Number(x.lat) }]));
  }

  async rank(userId: string, req: RouteRequest): Promise<Ranked[]> {
    const models = (await this.registry.allModels()).filter((m) => m.kind === "chat");
    const stats = await this.stats(userId);
    const obs = await this.registry.observations();
    const w = MODE_WEIGHTS[req.mode];
    const weights = Object.entries(req.profile.weights) as [Dimension, number][];
    const wsum = weights.reduce((s, [, v]) => s + v, 0) || 1;
    const out: Ranked[] = [];

    for (const m of models) {
      const reasons: string[] = [];
      let eligible = true;
      const def = getProvider(m.providerId);
      const fail = (why: string) => {
        eligible = false;
        reasons.push(why);
      };
      if (!req.policy.allowedProviders.includes(m.providerId)) fail(req.policy.localOnly ? "私密模式：非本地提供者" : "不在允許的提供者清單內");
      if (!req.usableProviders.has(m.providerId)) fail(req.unavailableReasons?.get(m.providerId) ?? (m.providerId === "local" ? "本地推論端點無法連線" : "提供者尚未連接或暫時停用（斷路器開啟）"));
      if (m.providerId === "local" && req.usableProviders.has("local") && !req.localModels.includes(m.modelId)) fail("本地端點未提供此模型");
      for (const f of req.requiredFeatures) if (!m.features.includes(f)) fail(`不支援所需能力：${f}`);
      const need = req.estimatedInputTokens + (req.imageCount ?? 0) * (m.features.includes("vision") ? 800 : 20);
      if (m.contextTokens !== null && need > m.contextTokens * 0.9) fail(`上下文不足（約 ${need} tokens > ${m.contextTokens}）`);
      const evaluated = DIMENSIONS.some((d) => (obs.get(`${m.providerId}/${m.modelId}`)?.get(d)?.trials ?? 0) > 0);
      if (m.origin === "discovered" && !evaluated && req.mode !== "manual") fail("自動探索到的模型尚未評測，只能在專家模式手動選用");
      if (req.pin?.providerId && req.pin.providerId !== m.providerId) fail("專家模式指定了其他提供者");
      if (req.pin?.modelId && req.pin.modelId !== m.modelId) fail("專家模式指定了其他模型");

      const est = estimateCost(m.providerId, m.modelId, need, req.expectedOutputTokens);
      if (est.usd > req.perCallBudgetUsd) fail(`預估成本 $${est.usd.toFixed(4)} 超過單次預算 $${req.perCallBudgetUsd.toFixed(2)}`);

      const scores = await this.registry.scores(m);
      const capability = weights.reduce((s, [d, v]) => s + v * (scores.find((x) => x.dimension === d)?.value ?? 0), 0) / wsum;
      const st = stats.get(`${m.providerId}/${m.modelId}`);
      const reliability = ((st?.ok ?? 0) + 4) / ((st?.n ?? 0) + 5);
      const latency = st?.meanLatency ?? TIER_LATENCY[m.tier] ?? 6000;
      const costNorm = Math.min(1, Math.log10(1 + est.usd * 1000) / 3);
      const latNorm = Math.min(1, latency / 20000);
      const score = w.cap * capability + w.rel * reliability - w.cost * costNorm - w.lat * latNorm;

      if (eligible) {
        const evaluatedNote = evaluated ? "含實測評測" : "僅文件先驗（尚未實測）";
        reasons.push(
          `能力 ${capability.toFixed(2)}（${evaluatedNote}）`,
          `可靠度 ${reliability.toFixed(2)}${st ? `（近 30 天 ${st.ok}/${st.n}）` : "（無紀錄，平滑先驗）"}`,
          `預估成本 $${est.usd.toFixed(4)}${est.assumed ? "（價格未知，保守假設）" : ""}`,
          `預期延遲 ${(latency / 1000).toFixed(1)}s`,
        );
        if (def?.local) reasons.push("資料留在本地");
      }
      out.push({ model: m, eligible, score, capability, reliability, estimatedUsd: est.usd, priceAssumed: est.assumed, expectedLatencyMs: latency, reasons });
    }
    // Ω MAX tie-break (not a score): among equal scores, the vendor's designated highest configuration first.
    return out.sort(
      (a, b) =>
        Number(b.eligible) - Number(a.eligible) ||
        b.score - a.score ||
        (req.mode === "max" ? Number(!!b.model.maxConfig) - Number(!!a.model.maxConfig) : 0),
    );
  }

  /** Pick up to n eligible models maximising provider diversity (independent error sources). */
  static diverse(ranked: Ranked[], n: number): Ranked[] {
    const eligible = ranked.filter((r) => r.eligible);
    const picked: Ranked[] = [];
    const providers = new Set<string>();
    for (const r of eligible) {
      if (picked.length >= n) break;
      if (!providers.has(r.model.providerId)) {
        picked.push(r);
        providers.add(r.model.providerId);
      }
    }
    for (const r of eligible) {
      if (picked.length >= n) break;
      if (!picked.includes(r) && !picked.some((p) => p.model.family === r.model.family)) picked.push(r);
    }
    for (const r of eligible) {
      if (picked.length >= n) break;
      if (!picked.includes(r)) picked.push(r);
    }
    return picked;
  }

  static toCandidate(r: Ranked): RoutingCandidate {
    return {
      providerId: r.model.providerId,
      modelId: r.model.modelId,
      displayName: r.model.displayName,
      score: Math.round(r.score * 1000) / 1000,
      eligible: r.eligible,
      reasons: r.reasons,
    };
  }
}
