import type { ModeId, PlanStep, RunRecord, StreamEvent, Usage } from "@synthesis/schemas";
import type { Db } from "../db/index.js";
import { addUsage, ZERO_USAGE } from "../gateway/cost.js";
import { newId } from "../lib/util.js";

type EventBody = StreamEvent extends infer E ? (E extends StreamEvent ? Omit<E, "requestId" | "ts"> : never) : never;

/**
 * One request's execution: emits events to the client, maintains the RunRecord that
 * is stored with the assistant message, persists step checkpoints and tracks spend.
 */
export class Run {
  readonly record: RunRecord;
  readonly startedAt = Date.now();
  finalText = "";
  private listeners: ((e: StreamEvent) => void)[] = [];

  constructor(
    readonly db: Db,
    readonly requestId: string,
    readonly userId: string,
    readonly conversationId: string,
    readonly mode: ModeId,
    readonly signal: AbortSignal,
    readonly budgetUsd: number,
  ) {
    this.record = {
      requestId,
      plan: null as unknown as RunRecord["plan"],
      steps: [],
      tools: [],
      verification: [],
      citations: [],
      memoriesUsed: [],
      artifacts: [],
      usage: { ...ZERO_USAGE },
      durationMs: 0,
    };
  }

  onEvent(fn: (e: StreamEvent) => void) {
    this.listeners.push(fn);
  }

  emit(body: EventBody) {
    const e = { ...body, requestId: this.requestId, ts: Date.now() } as StreamEvent;
    this.apply(e);
    for (const l of this.listeners) l(e);
  }

  get spentUsd() {
    return this.record.usage.costUsd;
  }

  get overBudget() {
    return this.spentUsd > this.budgetUsd;
  }

  private step(id: string) {
    return this.record.steps.find((s) => s.id === id);
  }

  /** Keep the run record in sync with what the client sees. */
  private apply(e: StreamEvent) {
    switch (e.type) {
      case "plan.created":
        this.record.plan = e.plan;
        this.record.steps = e.plan.steps.map((s) => ({ id: s.id, role: s.role, label: s.label, providerId: s.providerId, modelId: s.modelId, status: "pending" }));
        break;
      case "model.selected": {
        const s = this.step(e.stepId);
        if (s) Object.assign(s, { providerId: e.providerId, modelId: e.modelId });
        break;
      }
      case "model.started": {
        const s = this.step(e.stepId);
        // A (re)attempt starts clean: output from a failed attempt is not mixed into the fallback's output.
        // Tool-loop steps stream to the response, so their step output is unaffected.
        if (s) Object.assign(s, { status: "running", providerId: e.providerId, modelId: e.modelId, error: undefined, ...(s.role !== "agent" ? { output: undefined } : {}) });
        break;
      }
      case "model.delta": {
        const s = this.step(e.stepId);
        if (s) s.output = (s.output ?? "") + e.text;
        break;
      }
      case "model.completed": {
        const s = this.step(e.stepId);
        if (s) Object.assign(s, { status: "succeeded", usage: e.usage, latencyMs: e.latencyMs });
        this.record.usage = addUsage(this.record.usage, e.usage);
        break;
      }
      case "model.failed": {
        const s = this.step(e.stepId);
        if (s) Object.assign(s, { status: e.willFallback ? "running" : "failed", error: e.error });
        break;
      }
      case "tool.started":
        this.record.tools.push({ id: e.toolCallId, name: e.name, arguments: e.arguments });
        break;
      case "tool.completed": {
        const t = this.record.tools.find((x) => x.id === e.toolCallId);
        if (t) Object.assign(t, { summary: e.summary, durationMs: e.durationMs });
        break;
      }
      case "tool.failed": {
        const t = this.record.tools.find((x) => x.id === e.toolCallId);
        if (t) t.error = e.error;
        break;
      }
      case "task.completed": {
        const s = this.step(e.taskId);
        if (s && s.status !== "succeeded" && s.status !== "failed") s.status = e.status === "skipped" ? "skipped" : e.status;
        break;
      }
      case "verification.completed":
        this.record.verification.push(e.result);
        break;
      case "citations":
        for (const c of e.citations) if (!this.record.citations.some((x) => x.id === c.id)) this.record.citations.push(c);
        break;
      case "memory.used":
        this.record.memoriesUsed = e.memories;
        break;
      case "artifact.created":
        this.record.artifacts.push(e.artifact);
        break;
      case "localization.applied":
        this.record.localization = { method: e.method, changedChars: (this.record.localization?.changedChars ?? 0) + e.changedChars };
        break;
      case "response.delta":
        this.finalText += e.text;
        break;
      case "request.cancelled":
        this.record.cancelled = true;
        break;
    }
  }

  /** Response text produced but not streamed (e.g. a draft accepted as final) is still emitted as a delta. */
  respond(text: string) {
    if (text) this.emit({ type: "response.delta", text });
  }

  async persistStep(step: PlanStep, status: string, extra: { output?: string; error?: string; providerId?: string; modelId?: string } = {}) {
    await this.db.query(
      `INSERT INTO task_steps (request_id, step_id, role, label, depends_on, status, provider_id, model_id, output, error, started_at, finished_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, CASE WHEN $6='running' THEN now() END, CASE WHEN $6 IN ('succeeded','failed','skipped','cancelled') THEN now() END)
       ON CONFLICT (request_id, step_id) DO UPDATE SET status=$6, provider_id=COALESCE($7, task_steps.provider_id), model_id=COALESCE($8, task_steps.model_id),
         output=COALESCE($9, task_steps.output), error=$10,
         started_at=COALESCE(task_steps.started_at, CASE WHEN $6='running' THEN now() END),
         finished_at=CASE WHEN $6 IN ('succeeded','failed','skipped','cancelled') THEN now() ELSE task_steps.finished_at END`,
      [this.requestId, step.id, step.role, step.label, step.dependsOn, status, extra.providerId ?? step.providerId ?? null, extra.modelId ?? step.modelId ?? null, extra.output ?? null, extra.error ?? null],
    );
  }

  addUsage(u: Usage) {
    this.record.usage = addUsage(this.record.usage, u);
  }
}

/* ───────────────────────── Approvals ───────────────────────── */

export type ApprovalDecision = "approved" | "denied" | "expired" | "retry";

export class ApprovalBroker {
  private waiters = new Map<string, { userId: string; kind: string; resolve: (d: ApprovalDecision) => void }>();
  constructor(private db: Db) {}

  async request(run: Run, kind: string, summary: string, details: Record<string, unknown>, timeoutMs = 120_000): Promise<{ id: string; decision: ApprovalDecision }> {
    const id = newId("apr");
    await this.db.query(`INSERT INTO approval_requests (id, user_id, request_id, kind, summary, details) VALUES ($1,$2,$3,$4,$5,$6)`, [id, run.userId, run.requestId, kind, summary, JSON.stringify(details)]);
    run.emit({ type: "approval.required", approvalId: id, kind, summary, details });
    const decision = await new Promise<ApprovalDecision>((resolve) => {
      const timer = setTimeout(() => resolve("expired"), timeoutMs);
      const onAbort = () => resolve("denied");
      run.signal.addEventListener("abort", onAbort, { once: true });
      this.waiters.set(id, {
        userId: run.userId,
        kind,
        resolve: (d) => {
          clearTimeout(timer);
          run.signal.removeEventListener("abort", onAbort);
          resolve(d);
        },
      });
    });
    this.waiters.delete(id);
    await this.db.query(`UPDATE approval_requests SET status=$2, resolved_at=now() WHERE id=$1`, [id, decision]);
    run.emit({ type: "approval.resolved", approvalId: id, decision });
    return { id, decision };
  }

  /** Resolve from the HTTP endpoint. Only the owning user can resolve. */
  resolve(userId: string, id: string, decision: "approved" | "denied" | "retry"): boolean {
    const w = this.waiters.get(id);
    if (!w || w.userId !== userId) return false;
    if (decision === "retry" && w.kind !== "downgrade") return false;
    w.resolve(decision);
    return true;
  }
}

/* ───────────────────────── Task graph ───────────────────────── */

export interface GraphNode {
  step: PlanStep;
  optional?: boolean;
  run: (inputs: Map<string, string>) => Promise<string>;
}

/**
 * Execute a DAG of steps: nodes whose dependencies are satisfied run concurrently;
 * outputs flow to dependants. Optional nodes may fail without failing the graph
 * (dependants see only successful inputs). Status is checkpointed to task_steps, and
 * `completed` can pre-seed outputs of steps that already succeeded (resume).
 */
export async function executeGraph(run: Run, nodes: GraphNode[], completed = new Map<string, string>()): Promise<Map<string, string>> {
  const outputs = new Map(completed);
  const failed = new Set<string>();
  const pending = new Map(nodes.filter((n) => !outputs.has(n.step.id)).map((n) => [n.step.id, n]));
  for (const n of nodes) if (outputs.has(n.step.id)) run.emit({ type: "task.completed", taskId: n.step.id, status: "succeeded", detail: "resumed from checkpoint" });
  while (pending.size) {
    if (run.signal.aborted) throw new DOMException("aborted", "AbortError");
    const ready = [...pending.values()].filter((n) => n.step.dependsOn.every((d) => outputs.has(d) || failed.has(d)));
    if (!ready.length) throw new Error("task graph has unsatisfiable dependencies");
    await Promise.all(
      ready.map(async (n) => {
        pending.delete(n.step.id);
        const inputs = new Map(n.step.dependsOn.filter((d) => outputs.has(d)).map((d) => [d, outputs.get(d)!]));
        if (n.step.dependsOn.length && !inputs.size) {
          failed.add(n.step.id);
          run.emit({ type: "task.completed", taskId: n.step.id, status: "skipped", detail: "all inputs failed" });
          await run.persistStep(n.step, "skipped");
          return;
        }
        run.emit({ type: "task.started", taskId: n.step.id, label: n.step.label });
        await run.persistStep(n.step, "running");
        try {
          const out = await n.run(inputs);
          outputs.set(n.step.id, out);
          run.emit({ type: "task.completed", taskId: n.step.id, status: "succeeded" });
          await run.persistStep(n.step, "succeeded", { output: out.slice(0, 100_000) });
        } catch (e) {
          failed.add(n.step.id);
          const aborted = run.signal.aborted;
          run.emit({ type: "task.completed", taskId: n.step.id, status: aborted ? "cancelled" : "failed", detail: (e as Error).message });
          await run.persistStep(n.step, aborted ? "cancelled" : "failed", { error: (e as Error).message.slice(0, 1000) });
          // A refusal stops the whole graph: other models must not answer what one declined (Ω §35).
          if (!n.optional || aborted || (e as { kind?: string }).kind === "refusal") throw e;
        }
      }),
    );
  }
  return outputs;
}
