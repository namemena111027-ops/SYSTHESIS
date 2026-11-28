import type { ContentPart, PlanStep, ReasoningProof, StepRole, ToolCallPart, Usage } from "@synthesis/schemas";
import { costOf, estimateTokens } from "../gateway/cost.js";
import type { ModelGateway } from "../gateway/gateway.js";
import { getProvider } from "../gateway/providers.js";
import type { RegistryModel } from "../gateway/registry.js";
import { looksLikeReasoningRejection, type ReasoningLedger } from "../gateway/reasoning.js";
import { ProviderError, type Effort, type GenerateChunk, type RunMessage, type ToolSpec } from "../gateway/types.js";
import { StreamingLocalizer, type Locale } from "./localization.js";
import { redact, type DataPolicy } from "./privacy.js";
import type { ApprovalBroker, Run } from "./run.js";

export interface CallSpec {
  step: PlanStep;
  system: string;
  messages: RunMessage[];
  tools?: ToolSpec[];
  effort?: Effort;
  maxTokens?: number;
  temperature?: number;
  /** response: stream to the user's answer; step: stream into the step panel; none: silent */
  target: "response" | "step" | "none";
}

export interface CallResult {
  text: string;
  toolCalls: ToolCallPart[];
  usage: Usage;
  finishReason: string;
  replay?: unknown;
  model: RegistryModel;
  servedModel?: string;
  latencyMs: number;
  reasoning?: ReasoningProof;
  billing?: string;
}

export interface CallEnv {
  gateway: ModelGateway;
  policy: DataPolicy;
  locale: Locale;
  convertToTraditional: boolean;
  /** Precise tasks (math, code, facts) use low sampling temperature where the provider accepts one. */
  precise?: boolean;
  /** Resolves requested reasoning levels to what each model accepts (MAX_SUPPORTED). */
  reasoning?: ReasoningLedger;
  /**
   * Ω MAX: never switch to another model without the user's choice. When set, a failed
   * call asks (switch / retry / stop) instead of falling back automatically.
   */
  noSilentDowngrade?: { approvals: ApprovalBroker };
}

/** Refusal surfaced to the user; never retried on another provider. */
export class RefusalError extends ProviderError {
  constructor(
    message: string,
    public readonly modelName: string,
    public readonly category: string | null,
    public readonly explanation: string | null,
  ) {
    super(message, "refusal");
    this.name = "RefusalError";
  }
}

/** The user declined an Ω MAX model switch. */
export class DowngradeDeclinedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DowngradeDeclinedError";
  }
}

const POOL_LABEL = (pool: string) => (pool === "local" ? "本地運算" : pool.startsWith("sponsored:") ? `平台贊助 ${pool.slice(10)}` : pool);

/** Fit history into a token budget, keeping the most recent turns (and never splitting tool call/result pairs). */
export function fitHistory(messages: RunMessage[], maxTokens: number): RunMessage[] {
  let total = 0;
  const out: RunMessage[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    const t = estimateTokens(JSON.stringify(m.content).slice(0, 400_000));
    if (out.length && total + t > maxTokens) break;
    total += t;
    out.unshift(m);
  }
  while (out[0] && out[0].role !== "user") out.shift();
  return out;
}

/** Adapt the run's messages to what this particular model may and can receive. */
export function adaptMessages(messages: RunMessage[], model: RegistryModel, policy: DataPolicy): { messages: RunMessage[]; redactions: number } {
  const external = !getProvider(model.providerId)?.local;
  const vision = model.features.includes("vision");
  let redactions = 0;
  const fix = (p: ContentPart): ContentPart => {
    if (p.type === "image" && !vision) return { type: "text", text: "[使用者附上了一張圖片，但此模型不支援圖片輸入]" };
    if (external && policy.redactForExternal) {
      if (p.type === "text") {
        const r = redact(p.text);
        redactions += r.count;
        return { ...p, text: r.text };
      }
      if (p.type === "file" && p.text) {
        const r = redact(p.text);
        redactions += r.count;
        return { ...p, text: r.text };
      }
      if (p.type === "tool_result") {
        const r = redact(p.content);
        redactions += r.count;
        return { ...p, content: r.text };
      }
    }
    return p;
  };
  const out = messages.map((m) => ({ ...m, content: m.content.map(fix) }));
  const ctx = model.contextTokens ?? 128_000;
  const budget = Math.min(Math.floor(ctx * 0.45), 60_000);
  return { messages: fitHistory(out, budget), redactions };
}

/** Invoke one model for one step, streaming to the chosen target. */
export async function callModel(run: Run, env: CallEnv, model: RegistryModel, spec: CallSpec): Promise<CallResult> {
  const { messages, redactions } = adaptMessages(spec.messages, model, env.policy);
  const system = redactions ? `${spec.system}\n\n部分敏感內容（金鑰、證號、卡號、密碼）已在傳送前遮蔽為 [已遮蔽：…]；請勿要求使用者重新提供。` : spec.system;
  // ── reasoning level: requested → what this model accepts (with proof) ──
  let submitted: Effort | null = null;
  let proof: ReasoningProof | undefined;
  if (spec.effort && env.reasoning) {
    const r = await env.reasoning.resolve(model, spec.effort);
    submitted = r.submitted;
    proof = r.proof;
  } else if (spec.effort) submitted = spec.effort;
  const t0 = Date.now();
  run.emit({ type: "model.started", stepId: spec.step.id, providerId: model.providerId, modelId: model.modelId });
  for (;;) {
    try {
      return await callOnce(run, env, model, spec, system, messages, submitted, proof, t0);
    } catch (e) {
      const pe = e instanceof ProviderError ? e : null;
      // A level beyond the documented ones (unconfirmed, or verified earlier but now refused)
      // rejected with a 400 before any output: record it and step down — disclosed in the
      // proof, never silent.
      if (pe?.kind === "bad_request" && submitted && (proof?.basis === "unconfirmed" || proof?.basis === "verified") && env.reasoning && looksLikeReasoningRejection(pe.message)) {
        await env.reasoning.record(model.providerId, model.modelId, submitted, false, pe.message);
        const lower = env.reasoning.nextLower(model, submitted);
        if (lower) {
          const documented = model.reasoning?.levels.includes(lower) ?? false;
          proof = {
            ...proof,
            submitted: lower,
            basis: documented ? "documented" : "unconfirmed",
            note: `API 拒絕 ${submitted}（${pe.message.slice(0, 120)}）→ 改送 ${lower}；已記錄，之後直接送出 ${lower}`,
          };
          run.emit({ type: "task.updated", taskId: spec.step.id, detail: `${model.displayName}：API 不接受推理等級 ${submitted}，改用 ${lower}（已記錄為此模型的實際上限）` });
          submitted = lower;
          continue;
        }
      }
      throw e;
    }
  }
}

async function callOnce(
  run: Run,
  env: CallEnv,
  model: RegistryModel,
  spec: CallSpec,
  system: string,
  messages: RunMessage[],
  submitted: Effort | null,
  proof: ReasoningProof | undefined,
  t0: number,
): Promise<CallResult> {
  const localizer = new StreamingLocalizer(env.locale, env.convertToTraditional && spec.target === "response");
  let text = "";
  const toolCalls: ToolCallPart[] = [];
  let done: Extract<GenerateChunk, { type: "done" }> | undefined;
  const emitText = (t: string) => {
    if (!t) return;
    if (spec.target === "response") run.emit({ type: "response.delta", text: t });
    else if (spec.target === "step") run.emit({ type: "model.delta", stepId: spec.step.id, text: t });
  };
  const ctx = {
    userId: run.userId,
    requestId: run.requestId,
    stepId: spec.step.id,
    role: spec.step.role,
    privacyClass: env.policy.sensitivity,
    reasoning: proof ? { requested: proof.requested, submitted: proof.submitted, parameter: proof.parameter } : undefined,
    onQueue: (position: number, pool: string) =>
      run.emit({ type: "queue.waiting", stepId: spec.step.id, pool, position, detail: `${model.displayName} 排隊中：第 ${position} 位（${POOL_LABEL(pool)}，跨使用者公平輪替；沒有訊息數上限）` }),
  };
  for await (const chunk of env.gateway.invoke(ctx, model.providerId, model.modelId, {
    system,
    messages,
    tools: spec.tools,
    effort: submitted ?? undefined,
    // Small-context models (e.g. local 4K) must leave room for the prompt.
    maxTokens: Math.min(spec.maxTokens ?? Math.min(model.maxOutputTokens ?? 8192, spec.target === "response" ? 8192 : 4096), model.contextTokens ? Math.floor(model.contextTokens * 0.35) : Infinity),
    temperature: spec.temperature ?? (env.precise ? 0.1 : undefined),
    signal: run.signal,
  })) {
    if (chunk.type === "text") {
      text += chunk.text;
      emitText(spec.target === "response" ? localizer.push(chunk.text) : chunk.text);
    } else if (chunk.type === "tool_call") toolCalls.push(chunk.call);
    else done = chunk;
  }
  if (spec.target === "response") emitText(localizer.flush());
  if (localizer.changedChars) run.emit({ type: "localization.applied", method: "OpenCC s2twp（簡轉臺灣正體＋用詞）", changedChars: localizer.changedChars });
  // An unconfirmed level the API just accepted becomes verified evidence for this deployment.
  if (proof && submitted && proof.basis === "unconfirmed" && env.reasoning && done && done.finishReason !== "refusal") {
    await env.reasoning.record(model.providerId, model.modelId, submitted, true, "accepted by API");
    proof = { ...proof, basis: "verified", note: [proof.note?.replace(/；?若 API 拒絕.*$/, ""), "API 已接受此等級（已記錄）"].filter(Boolean).join("；") };
  }
  const usage = costOf(model.providerId, model.modelId, done?.usage ?? { inputTokens: 0, outputTokens: 0 });
  const latencyMs = Date.now() - t0;
  run.emit({
    type: "model.completed",
    stepId: spec.step.id,
    providerId: model.providerId,
    modelId: model.modelId,
    usage,
    latencyMs,
    finishReason: done?.finishReason ?? "other",
    servedModel: done?.servedModel,
    reasoning: proof,
    billingSource: done?.billing,
  });
  if (done?.finishReason === "refusal") {
    const category = done.refusal?.category ?? null;
    const explanation = done.refusal?.explanation ?? null;
    run.emit({ type: "model.refused", stepId: spec.step.id, providerId: model.providerId, modelId: model.modelId, category, explanation });
    throw new RefusalError(`${model.displayName} 拒絕了這個請求${category ? `（類別：${category}）` : ""}`, model.displayName, category, explanation);
  }
  return { text, toolCalls, usage, finishReason: done?.finishReason ?? "other", replay: done?.replay, model, servedModel: done?.servedModel, latencyMs, reasoning: proof, billing: done?.billing };
}

/**
 * Call with fallback: try each candidate in order. A failure only falls back when no
 * output reached the user yet; otherwise the partial answer is kept and the error is
 * surfaced. Privacy/eligibility was already enforced when building the candidate list.
 */
export async function callWithFallback(run: Run, env: CallEnv, candidates: RegistryModel[], spec: CallSpec): Promise<CallResult> {
  let lastErr: unknown;
  let retries = 0;
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i]!;
    if (run.signal.aborted) throw new DOMException("aborted", "AbortError");
    const before = run.finalText.length;
    try {
      return await callModel(run, env, model, spec);
    } catch (e) {
      lastErr = e;
      const pe = e instanceof ProviderError ? e : null;
      const streamed = spec.target === "response" ? run.finalText.length > before : false;
      // Refusals are never fallbackable (see ProviderError.fallbackable).
      const canFallback = !!pe && pe.fallbackable && !streamed && i < candidates.length - 1 && !run.signal.aborted;
      const ask = canFallback && !!env.noSilentDowngrade;
      run.emit({
        type: "model.failed",
        stepId: spec.step.id,
        providerId: model.providerId,
        modelId: model.modelId,
        error: (e as Error).message,
        retryable: pe?.retryable ?? false,
        willFallback: canFallback && !ask,
      });
      if (!canFallback) throw e;
      const next = candidates[i + 1]!;
      if (ask) {
        // Ω MAX: no silent downgrade — show the reason and let the user choose.
        const { decision } = await env.noSilentDowngrade!.approvals.request(
          run,
          "downgrade",
          `${model.displayName} 目前無法完成這一步（${pe!.message.slice(0, 140)}）。Ω MAX 不會自動換模型：要改用 ${next.displayName}、重試，還是停止？`,
          {
            from: `${model.displayName}（${model.providerId}/${model.modelId}）`,
            to: `${next.displayName}（${next.providerId}/${next.modelId}）`,
            reason: pe!.message.slice(0, 300),
            errorKind: pe!.kind,
            step: spec.step.label,
            affected: describeDifference(model, next),
            options: ["approved:改用替代模型", "retry:重試原模型", "denied:停止"],
          },
          10 * 60_000,
        );
        if (decision === "retry" && retries < 3) {
          retries++;
          i--; // same model again
          continue;
        }
        if (decision !== "approved") throw new DowngradeDeclinedError(`${model.displayName} 無法使用，且未同意改用其他模型；Ω MAX 已停止，不會靜默降級。原因：${pe!.message.slice(0, 200)}`);
      }
      run.emit({
        type: "model.selected",
        stepId: spec.step.id,
        providerId: next.providerId,
        modelId: next.modelId,
        displayName: next.displayName,
        reason: ask ? "你已同意改用替代模型" : "前一個模型失敗，改用下一個符合資格的模型",
      });
    }
  }
  throw lastErr;
}

/** What changes for the user when switching from one model to another (shown in the downgrade dialog). */
export function describeDifference(a: RegistryModel, b: RegistryModel): string[] {
  const out: string[] = [];
  if (a.tier !== b.tier) out.push(`等級：${a.tier} → ${b.tier}`);
  const lost = a.features.filter((f) => !b.features.includes(f));
  if (lost.length) out.push(`失去能力：${lost.join(", ")}`);
  const ra = a.reasoning?.documentedMax ?? "無";
  const rb = b.reasoning?.documentedMax ?? "無";
  if (ra !== rb) out.push(`最高推理等級：${ra} → ${rb}`);
  if ((a.contextTokens ?? 0) !== (b.contextTokens ?? 0)) out.push(`上下文：${a.contextTokens ?? "未知"} → ${b.contextTokens ?? "未知"}`);
  if (getProvider(a.providerId)?.local !== getProvider(b.providerId)?.local) out.push(getProvider(b.providerId)?.local ? "資料改留在本地" : "資料將送往雲端提供者");
  if (a.providerId !== b.providerId) out.push(`提供者：${a.providerId} → ${b.providerId}`);
  return out.length ? out : ["同等級替代"];
}

export function stepOf(id: string, role: StepRole, label: string, dependsOn: string[] = [], model?: RegistryModel): PlanStep {
  return { id, role, label, dependsOn, providerId: model?.providerId, modelId: model?.modelId };
}
