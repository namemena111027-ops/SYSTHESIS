import type { ReasoningProof } from "@synthesis/schemas";
import type { Db } from "../db/index.js";
import type { CatalogModel } from "./catalog.js";
import { EFFORT_ORDER, effortRank, type Effort } from "./types.js";

/**
 * Reasoning-level resolution ("MAX_SUPPORTED" policy).
 *
 * Every model's accepted levels come from its vendor documentation (catalog). Where a
 * vendor lists a higher level generically but the model page does not confirm it,
 * the level is "unconfirmed": under Ω MAX it is attempted, and the API's answer is
 * recorded in `reasoning_support` so later calls submit the verified maximum directly.
 * What was requested and what was actually submitted is returned as a proof object
 * and stored per invocation.
 */
export interface ReasoningSpec {
  /** Parameter as it appears in the request body, for the proof. */
  parameter: string;
  /** Levels the vendor documents for this model, ascending. */
  levels: Effort[];
  documentedMax: Effort;
  /** Higher levels to attempt under MAX that the model page does not confirm. */
  unconfirmed: Effort[];
  source: string;
}

export interface ResolvedReasoning {
  submitted: Effort | null;
  proof: ReasoningProof;
}

type Evidence = Map<string, Map<Effort, boolean>>;

export class ReasoningLedger {
  private cache: Evidence | null = null;
  constructor(private db: Db) {}

  async evidence(): Promise<Evidence> {
    if (this.cache) return this.cache;
    const r = await this.db.query<{ provider_id: string; model_id: string; level: string; accepted: boolean }>(`SELECT provider_id, model_id, level, accepted FROM reasoning_support`);
    const m: Evidence = new Map();
    for (const row of r.rows) {
      const k = `${row.provider_id}/${row.model_id}`;
      if (!m.has(k)) m.set(k, new Map());
      m.get(k)!.set(row.level as Effort, row.accepted);
    }
    this.cache = m;
    return m;
  }

  async record(providerId: string, modelId: string, level: Effort, accepted: boolean, detail?: string) {
    await this.db.query(
      `INSERT INTO reasoning_support (provider_id, model_id, level, accepted, detail) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (provider_id, model_id, level) DO UPDATE SET accepted=$4, detail=$5, observed_at=now()`,
      [providerId, modelId, level, accepted, detail?.slice(0, 500) ?? null],
    );
    this.cache = null;
  }

  /** Resolve the level to submit for `requested` on this model. */
  async resolve(model: CatalogModel, requested: Effort): Promise<ResolvedReasoning> {
    const spec = model.reasoning;
    if (!spec) {
      return {
        submitted: null,
        proof: { requested, submitted: null, parameter: null, basis: "not_supported", note: "此模型沒有文件記載的推理強度參數；以模型預設方式執行" },
      };
    }
    const ev = (await this.evidence()).get(`${model.providerId}/${model.modelId}`);
    // Candidate levels: documented ones plus unconfirmed ones not known to be rejected.
    const candidates = [...spec.levels, ...spec.unconfirmed.filter((l) => ev?.get(l) !== false)].sort((a, b) => effortRank(a) - effortRank(b));
    const atOrBelow = candidates.filter((l) => effortRank(l) <= effortRank(requested));
    const submitted = atOrBelow.at(-1) ?? candidates[0]!;
    const documented = spec.levels.includes(submitted);
    const verified = ev?.get(submitted) === true;
    const basis: ReasoningProof["basis"] = documented ? "documented" : verified ? "verified" : "unconfirmed";
    const notes: string[] = [];
    if (submitted !== requested) {
      notes.push(
        effortRank(submitted) < effortRank(requested)
          ? `此模型支援的最高等級為 ${submitted}（要求 ${requested}）`
          : `此模型最低支援 ${submitted}`,
      );
    }
    if (basis === "unconfirmed") notes.push("官方模型頁未逐字確認此等級；若 API 拒絕，會記錄並改送文件記載的最高等級，並在此標示");
    return { submitted, proof: { requested, submitted, parameter: spec.parameter, basis, note: notes.join("；") || undefined } };
  }

  /** Next lower level to try after the API rejected `rejected` (only below unconfirmed levels). */
  nextLower(model: CatalogModel, rejected: Effort): Effort | null {
    const spec = model.reasoning;
    if (!spec) return null;
    const all = [...spec.levels, ...spec.unconfirmed].sort((a, b) => effortRank(a) - effortRank(b));
    const lower = all.filter((l) => effortRank(l) < effortRank(rejected));
    return lower.at(-1) ?? null;
  }
}

/** Is this 400 plausibly about the reasoning parameter (so stepping down is safe)? */
export function looksLikeReasoningRejection(message: string): boolean {
  return /reasoning|effort|thinking|thinking_?level|unsupported value|invalid value|not supported/i.test(message);
}

export { EFFORT_ORDER };
