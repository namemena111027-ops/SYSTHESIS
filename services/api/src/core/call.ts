import type { ContentPart, PlanStep, StepRole, ToolCallPart, Usage } from "@synthesis/schemas";
import { costOf, estimateTokens } from "../gateway/cost.js";
import type { ModelGateway } from "../gateway/gateway.js";
import { getProvider } from "../gateway/providers.js";
import type { RegistryModel } from "../gateway/registry.js";
import { ProviderError, type Effort, type GenerateChunk, type RunMessage, type ToolSpec } from "../gateway/types.js";
import { StreamingLocalizer, type Locale } from "./localization.js";
import { redact, type DataPolicy } from "./privacy.js";
import type { Run } from "./run.js";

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
}

export interface CallEnv {
  gateway: ModelGateway;
  policy: DataPolicy;
  locale: Locale;
  convertToTraditional: boolean;
  /** Precise tasks (math, code, facts) use low sampling temperature where the provider accepts one. */
  precise?: boolean;
}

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
  const localizer = new StreamingLocalizer(env.locale, env.convertToTraditional && spec.target === "response");
  const t0 = Date.now();
  let text = "";
  const toolCalls: ToolCallPart[] = [];
  let done: Extract<GenerateChunk, { type: "done" }> | undefined;
  run.emit({ type: "model.started", stepId: spec.step.id, providerId: model.providerId, modelId: model.modelId });
  const emitText = (t: string) => {
    if (!t) return;
    if (spec.target === "response") run.emit({ type: "response.delta", text: t });
    else if (spec.target === "step") run.emit({ type: "model.delta", stepId: spec.step.id, text: t });
  };
  const ctx = { userId: run.userId, requestId: run.requestId, stepId: spec.step.id, role: spec.step.role, privacyClass: env.policy.sensitivity };
  for await (const chunk of env.gateway.invoke(ctx, model.providerId, model.modelId, {
    system,
    messages,
    tools: spec.tools,
    effort: spec.effort,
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
  });
  if (done?.finishReason === "refusal") {
    const why = done.refusal?.category ? `（類別：${done.refusal.category}）` : "";
    throw new ProviderError(`模型拒絕回應${why}`, "refusal");
  }
  return { text, toolCalls, usage, finishReason: done?.finishReason ?? "other", replay: done?.replay, model, servedModel: done?.servedModel, latencyMs };
}

/**
 * Call with fallback: try each candidate in order. A failure only falls back when no
 * output reached the user yet; otherwise the partial answer is kept and the error is
 * surfaced. Privacy/eligibility was already enforced when building the candidate list.
 */
export async function callWithFallback(run: Run, env: CallEnv, candidates: RegistryModel[], spec: CallSpec): Promise<CallResult> {
  let lastErr: unknown;
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i]!;
    if (run.signal.aborted) throw new DOMException("aborted", "AbortError");
    if (i > 0) run.emit({ type: "model.selected", stepId: spec.step.id, providerId: model.providerId, modelId: model.modelId, displayName: model.displayName, reason: "前一個模型失敗，改用下一個符合資格的模型" });
    const before = run.finalText.length;
    try {
      return await callModel(run, env, model, spec);
    } catch (e) {
      lastErr = e;
      const pe = e instanceof ProviderError ? e : null;
      const streamed = spec.target === "response" ? run.finalText.length > before : false;
      const canFallback = !!pe && pe.fallbackable && !streamed && i < candidates.length - 1 && !run.signal.aborted;
      run.emit({
        type: "model.failed",
        stepId: spec.step.id,
        providerId: model.providerId,
        modelId: model.modelId,
        error: (e as Error).message,
        retryable: pe?.retryable ?? false,
        willFallback: canFallback,
      });
      if (!canFallback) throw e;
    }
  }
  throw lastErr;
}

export function stepOf(id: string, role: StepRole, label: string, dependsOn: string[] = [], model?: RegistryModel): PlanStep {
  return { id, role, label, dependsOn, providerId: model?.providerId, modelId: model?.modelId };
}
