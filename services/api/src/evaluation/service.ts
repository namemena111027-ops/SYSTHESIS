import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { EvalDatasetInfo, EvalRunDTO, ModeId, StreamEvent } from "@synthesis/schemas";
import type { Db } from "../db/index.js";
import type { ModelGateway } from "../gateway/gateway.js";
import type { ModelRegistry } from "../gateway/registry.js";
import { newId } from "../lib/util.js";
import { grade, type Grader } from "./graders.js";
import type { SandboxOptions } from "../tools/sandbox.js";

interface DatasetMeta extends EvalDatasetInfo {
  suffix: string;
}
interface Item {
  id: string;
  prompt: string;
  grader: Grader;
}

export type EvalTarget = { kind: "model"; providerId: string; modelId: string } | { kind: "system"; mode: ModeId };

/** Hook to run a prompt through the full SYNTHESIS pipeline (set by the server, avoids a circular import). */
export type SystemRunner = (userId: string, mode: ModeId, prompt: string, signal: AbortSignal) => Promise<{ text: string; costUsd: number; strategy: string | null; models: string[] }>;

/**
 * Evaluation Lab. Runs a dataset against a single model (via the gateway, raw model
 * output) or against the whole SYNTHESIS pipeline in a given mode. Results are stored
 * with model version, dataset, sample size, method and per-item outputs. Model-level
 * results update the capability graph; system-level results never do (they measure
 * the orchestration, not a model).
 */
export class EvalService {
  systemRunner: SystemRunner | null = null;
  private running = new Map<string, AbortController>();

  constructor(
    private db: Db,
    private gateway: ModelGateway,
    private registry: ModelRegistry,
    private datasetsDir: string,
    private sandbox?: SandboxOptions,
  ) {}

  setSandbox(s: SandboxOptions) {
    this.sandbox = s;
  }

  datasets(): DatasetMeta[] {
    const idx = path.join(this.datasetsDir, "index.json");
    if (!existsSync(idx)) return [];
    const meta = JSON.parse(readFileSync(idx, "utf8")) as Omit<DatasetMeta, "size">[];
    return meta.map((m) => ({ ...m, size: this.items(m.id).length }));
  }

  items(id: string): Item[] {
    const f = path.join(this.datasetsDir, `${path.basename(id)}.jsonl`);
    if (!existsSync(f)) return [];
    return readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Item);
  }

  private toDTO(r: any): EvalRunDTO {
    return {
      id: r.id,
      datasetId: r.dataset_id,
      providerId: r.provider_id,
      modelId: r.model_id,
      status: r.status,
      n: r.n,
      passed: r.passed,
      score: r.score === null ? null : Number(r.score),
      meanLatencyMs: r.mean_latency_ms === null ? null : Number(r.mean_latency_ms),
      costUsd: Number(r.cost_usd),
      startedAt: r.started_at.toISOString(),
      finishedAt: r.finished_at?.toISOString() ?? null,
      error: r.error,
    };
  }

  async list(userId: string, limit = 100): Promise<EvalRunDTO[]> {
    const r = await this.db.query(`SELECT * FROM evaluation_runs WHERE user_id=$1 ORDER BY started_at DESC LIMIT $2`, [userId, limit]);
    return r.rows.map((x) => this.toDTO(x));
  }

  async detail(userId: string, id: string) {
    const r = await this.db.query<any>(`SELECT * FROM evaluation_runs WHERE user_id=$1 AND id=$2`, [userId, id]);
    return r.rows[0] ? { ...this.toDTO(r.rows[0]), results: r.rows[0].results } : null;
  }

  cancel(id: string) {
    this.running.get(id)?.abort();
  }

  /** Start a run; resolves when finished. Use `start()` for fire-and-forget. */
  async run(userId: string, datasetId: string, target: EvalTarget, opts: { limit?: number; id?: string; onProgress?: (done: number, total: number) => void } = {}): Promise<EvalRunDTO> {
    const meta = this.datasets().find((d) => d.id === datasetId);
    if (!meta) throw Object.assign(new Error(`未知的資料集 ${datasetId}`), { statusCode: 404 });
    if (!this.sandbox) throw new Error("sandbox not configured");
    const items = this.items(datasetId).slice(0, opts.limit ?? 1000);
    const id = opts.id ?? newId("eval");
    const providerId = target.kind === "model" ? target.providerId : "synthesis";
    const modelId = target.kind === "model" ? target.modelId : `mode:${target.mode}`;
    await this.db.query(`INSERT INTO evaluation_runs (id, user_id, dataset_id, provider_id, model_id, status, n) VALUES ($1,$2,$3,$4,$5,'running',$6)`, [id, userId, datasetId, providerId, modelId, items.length]);
    const ac = new AbortController();
    this.running.set(id, ac);
    const results: { id: string; passed: boolean; reason: string; output: string; latencyMs: number; error?: string; meta?: Record<string, unknown> }[] = [];
    let cost = 0;
    let servedVersion: string | undefined;
    try {
      for (const [i, item] of items.entries()) {
        if (ac.signal.aborted) break;
        const prompt = item.prompt + (meta.suffix ?? "");
        const t0 = Date.now();
        let output = "";
        let error: string | undefined;
        let extra: Record<string, unknown> | undefined;
        try {
          if (target.kind === "model") {
            for await (const ch of this.gateway.invoke({ userId, role: "evaluation", requestId: id }, target.providerId, target.modelId, {
              messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
              maxTokens: 1024,
              temperature: 0,
              effort: "low",
              signal: ac.signal,
            })) {
              if (ch.type === "text") output += ch.text;
              if (ch.type === "done") servedVersion = ch.servedModel ?? servedVersion;
            }
          } else {
            if (!this.systemRunner) throw new Error("system runner unavailable");
            const r = await this.systemRunner(userId, target.mode, prompt, ac.signal);
            output = r.text;
            cost += r.costUsd;
            extra = { strategy: r.strategy, models: r.models };
          }
        } catch (e) {
          error = (e as Error).message;
        }
        const g = error ? { passed: false, reason: `執行錯誤：${error}` } : await grade(item.grader, output, this.sandbox);
        results.push({ id: item.id, passed: g.passed, reason: g.reason, output: output.slice(0, 4000), latencyMs: Date.now() - t0, error, meta: extra ?? (servedVersion ? { servedModel: servedVersion } : undefined) });
        opts.onProgress?.(i + 1, items.length);
        await this.db.query(`UPDATE evaluation_runs SET passed=$2, results=$3 WHERE id=$1`, [id, results.filter((r) => r.passed).length, JSON.stringify(results)]);
      }
      if (target.kind === "model") {
        const c = await this.db.query<{ c: number | null }>(`SELECT sum(cost_usd) AS c FROM model_invocations WHERE request_id=$1`, [id]);
        cost = Number(c.rows[0]?.c ?? 0);
      }
      const passed = results.filter((r) => r.passed).length;
      const completed = results.filter((r) => !r.error);
      const status = ac.signal.aborted ? "cancelled" : "completed";
      await this.db.query(
        `UPDATE evaluation_runs SET status=$2, passed=$3, n=$4, score=$5, mean_latency_ms=$6, cost_usd=$7, results=$8, finished_at=now(), model_id=COALESCE($9, model_id) WHERE id=$1`,
        [id, status, passed, results.length, results.length ? passed / results.length : null, results.length ? results.reduce((s, r) => s + r.latencyMs, 0) / results.length : null, cost, JSON.stringify(results), null],
      );
      // Only model-level runs with real outputs feed the capability graph. Infrastructure
      // errors are excluded from the trial count so outages don't masquerade as inability.
      if (target.kind === "model" && completed.length) {
        await this.registry.recordObservation(target.providerId, target.modelId, meta.dimension, completed.filter((r) => r.passed).length, completed.length, id);
      }
    } catch (e) {
      await this.db.query(`UPDATE evaluation_runs SET status='failed', error=$2, finished_at=now() WHERE id=$1`, [id, (e as Error).message]);
    } finally {
      this.running.delete(id);
    }
    return (await this.detail(userId, id))!;
  }

  /** Fire-and-forget: returns the run id immediately; poll `detail()` for progress. */
  start(userId: string, datasetId: string, target: EvalTarget, limit?: number): string {
    if (!this.datasets().some((d) => d.id === datasetId)) throw Object.assign(new Error(`未知的資料集 ${datasetId}`), { statusCode: 404 });
    const id = newId("eval");
    void this.run(userId, datasetId, target, { limit, id }).catch(() => undefined);
    return id;
  }
}

/** Collect a system run's final text from the event stream. */
export function collectSystemRun(events: StreamEvent[]): { text: string; costUsd: number; strategy: string | null; models: string[] } {
  let text = "";
  let cost = 0;
  let strategy: string | null = null;
  const models: string[] = [];
  for (const e of events) {
    if (e.type === "response.delta") text += e.text;
    if (e.type === "plan.created") strategy = e.plan.strategy;
    if (e.type === "response.completed") {
      cost = e.usage.costUsd;
      models.push(...e.modelsUsed.map((m) => `${m.providerId}/${m.modelId}(${m.role})`));
    }
    if (e.type === "error") throw new Error(e.message);
  }
  return { text, costUsd: cost, strategy, models };
}
