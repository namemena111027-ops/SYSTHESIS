import type { CapabilityScore } from "@synthesis/schemas";
import type { Db } from "../db/index.js";
import { CATALOG, DIMENSIONS, prior, type CatalogModel, type Dimension } from "./catalog.js";

export type RegistryModel = CatalogModel & { origin: "catalog" | "discovered" };

interface Observation {
  successes: number;
  trials: number;
  lastEvalRunId: string | null;
  updatedAt: Date;
}

/** Pseudo-observation weight of a documented prior. Eight real trials outweigh the prior. */
export const PRIOR_STRENGTH = 8;

/**
 * Capability graph: per-model, per-dimension scores that start as documented priors and
 * are updated by evaluation runs with a Beta–Bernoulli posterior mean:
 *     value = (k·prior + successes) / (k + trials)
 * The posterior standard deviation is exposed as the uncertainty.
 */
export class ModelRegistry {
  private obsCache: { at: number; map: Map<string, Map<string, Observation>> } | null = null;
  constructor(
    private db: Db,
    private catalog: CatalogModel[] = CATALOG,
  ) {}

  async allModels(): Promise<RegistryModel[]> {
    const rows = await this.db.query<{ provider_id: string; model_id: string; data: CatalogModel }>(
      `SELECT provider_id, model_id, data FROM model_registry WHERE origin='discovered'`,
    );
    const known = new Set(this.catalog.map((c) => `${c.providerId}/${c.modelId}`));
    return [
      ...this.catalog.map((c) => ({ ...c, origin: "catalog" as const })),
      ...rows.rows.filter((r) => !known.has(`${r.provider_id}/${r.model_id}`)).map((r) => ({ ...r.data, origin: "discovered" as const })),
    ];
  }

  async find(providerId: string, modelId: string): Promise<RegistryModel | undefined> {
    return (await this.allModels()).find((m) => m.providerId === providerId && m.modelId === modelId);
  }

  async upsertDiscovered(providerId: string, models: { id: string; displayName?: string }[]) {
    const known = new Set(this.catalog.filter((c) => c.providerId === providerId).map((c) => c.modelId));
    let added = 0;
    for (const m of models) {
      if (known.has(m.id)) continue;
      const data: CatalogModel = {
        providerId,
        modelId: m.id,
        displayName: m.displayName ?? m.id,
        family: "discovered",
        tier: providerId === "local" ? "local" : "balanced",
        features: ["streaming"],
        modalities: { input: ["text"], output: ["text"] },
        contextTokens: null,
        maxOutputTokens: null,
        pricing: null,
        license: null,
        documentedEmphasis: [],
        kind: "chat",
        documentation: { url: "", status: "discovered via the provider's model-list endpoint; capabilities unknown until evaluated" },
      };
      await this.db.query(
        `INSERT INTO model_registry (provider_id, model_id, data, origin) VALUES ($1,$2,$3,'discovered')
         ON CONFLICT (provider_id, model_id) DO UPDATE SET data=$3, updated_at=now()`,
        [providerId, m.id, JSON.stringify(data)],
      );
      added++;
    }
    return added;
  }

  async observations(): Promise<Map<string, Map<string, Observation>>> {
    if (this.obsCache && Date.now() - this.obsCache.at < 5_000) return this.obsCache.map;
    const r = await this.db.query<{ provider_id: string; model_id: string; dimension: string; successes: number; trials: number; last_eval_run_id: string | null; updated_at: Date }>(
      `SELECT * FROM capability_observations`,
    );
    const map = new Map<string, Map<string, Observation>>();
    for (const row of r.rows) {
      const k = `${row.provider_id}/${row.model_id}`;
      if (!map.has(k)) map.set(k, new Map());
      map.get(k)!.set(row.dimension, { successes: Number(row.successes), trials: row.trials, lastEvalRunId: row.last_eval_run_id, updatedAt: row.updated_at });
    }
    this.obsCache = { at: Date.now(), map };
    return map;
  }

  async recordObservation(providerId: string, modelId: string, dimension: string, successes: number, trials: number, runId: string) {
    await this.db.query(
      `INSERT INTO capability_observations (provider_id, model_id, dimension, successes, trials, last_eval_run_id)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (provider_id, model_id, dimension) DO UPDATE SET
         successes = capability_observations.successes + $4, trials = capability_observations.trials + $5,
         last_eval_run_id = $6, updated_at = now()`,
      [providerId, modelId, dimension, successes, trials, runId],
    );
    this.obsCache = null;
  }

  scoreOf(m: CatalogModel, d: Dimension, obs: Map<string, Observation> | undefined): CapabilityScore & { uncertainty: number } {
    const p = prior(m, d);
    const o = obs?.get(d);
    const trials = o?.trials ?? 0;
    const successes = o?.successes ?? 0;
    if (p.value === 0 && (d === "vision" || d === "tool_use")) {
      return { dimension: d, value: 0, provenance: "documented_prior", prior: 0, priorSource: p.rationale, observedMean: null, observedN: 0, lastEvaluatedAt: null, uncertainty: 0 };
    }
    const k = PRIOR_STRENGTH;
    const a = k * p.value + successes;
    const b = k * (1 - p.value) + (trials - successes);
    const value = a / (a + b);
    const uncertainty = Math.sqrt((a * b) / ((a + b) ** 2 * (a + b + 1)));
    return {
      dimension: d,
      value: Math.round(value * 1000) / 1000,
      provenance: trials === 0 ? "documented_prior" : "blended",
      prior: p.value,
      priorSource: p.rationale,
      observedMean: trials ? successes / trials : null,
      observedN: trials,
      lastEvaluatedAt: o ? o.updatedAt.toISOString() : null,
      uncertainty: Math.round(uncertainty * 1000) / 1000,
    };
  }

  async scores(m: CatalogModel): Promise<(CapabilityScore & { uncertainty: number })[]> {
    const obs = (await this.observations()).get(`${m.providerId}/${m.modelId}`);
    return DIMENSIONS.map((d) => this.scoreOf(m, d, obs));
  }
}
