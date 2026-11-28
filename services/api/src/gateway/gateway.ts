import type { ProviderConnection } from "@synthesis/schemas";
import type { Config } from "../config.js";
import type { Db } from "../db/index.js";
import { newId, sleep } from "../lib/util.js";
import { AnthropicAdapter } from "./adapters/anthropic.js";
import { toProviderError } from "./adapters/errors.js";
import { GeminiAdapter } from "./adapters/gemini.js";
import { OpenAIChatAdapter } from "./adapters/openaiChat.js";
import { OpenAIResponsesAdapter } from "./adapters/openaiResponses.js";
import { costOf, estimateTokens } from "./cost.js";
import { CircuitBreaker } from "./health.js";
import { getProvider, PROVIDERS } from "./providers.js";
import { ModelRegistry } from "./registry.js";
import { ProviderError, type GenerateChunk, type GenerateRequest, type ImageRequest, type ImageResult, type ProviderClient } from "./types.js";
import { CredentialVault } from "./vault.js";

export interface InvokeContext {
  userId: string;
  requestId?: string;
  stepId?: string;
  role: string;
  privacyClass?: string;
}

const MAX_ATTEMPTS = 3;

/**
 * Model Gateway: resolves a per-user client for each provider (BYOK), and invokes
 * models with bounded retries, a circuit breaker and an invocation ledger. Retries
 * only happen before any output has streamed — once tokens reach the user, a
 * failure is surfaced rather than silently replayed.
 */
export class ModelGateway {
  readonly breaker = new CircuitBreaker();
  private localProbe = new Map<string, { at: number; ok: boolean; models: string[] }>();

  constructor(
    private db: Db,
    private vault: CredentialVault,
    readonly registry: ModelRegistry,
    private config: Config,
    /** Test hook: inject clients without network. */
    private clientOverride?: (userId: string, providerId: string) => Promise<ProviderClient | null>,
  ) {}

  async baseUrlFor(userId: string, providerId: string): Promise<string | null> {
    const def = getProvider(providerId);
    if (!def) return null;
    const meta = await this.vault.meta(userId, providerId);
    if (meta?.base_url) return meta.base_url;
    if (providerId === "local") return this.config.localInferenceUrl;
    return def.defaultBaseUrl;
  }

  async clientFor(userId: string, providerId: string): Promise<ProviderClient> {
    const override = await this.clientOverride?.(userId, providerId);
    if (override) return override;
    const def = getProvider(providerId);
    if (!def) throw new ProviderError(`unknown provider ${providerId}`, "not_found");
    if (def.kind === "native_apple")
      throw new ProviderError("Apple Foundation Models require the native Companion app on an Apple Intelligence device", "unsupported");
    if (def.kind === "handoff") throw new ProviderError("Midjourney has no authorised API here; use the creative handoff flow", "unsupported");
    const cred = await this.vault.get(userId, providerId);
    const baseURL = (await this.baseUrlFor(userId, providerId)) ?? undefined;
    if (def.needsCredential && !cred?.secret) throw new ProviderError(`${def.name}: 尚未連接（需要 API 金鑰）`, "auth");
    const key = cred?.secret ?? "";
    switch (def.kind) {
      case "openai":
        return new OpenAIResponsesAdapter(key, baseURL);
      case "anthropic":
        return new AnthropicAdapter(key, cred?.baseUrl ?? undefined);
      case "gemini":
        return new GeminiAdapter(key, cred?.baseUrl ?? undefined);
      case "openai_compatible":
        return new OpenAIChatAdapter({
          providerId,
          apiKey: key,
          baseURL: baseURL!,
          // DeepSeek documents `reasoning_effort` for thinking depth.
          extraBody: providerId === "deepseek" ? (r) => (r.effort ? { reasoning_effort: r.effort } : {}) : undefined,
        });
    }
  }

  /** Probe a local OpenAI-compatible endpoint (cached briefly). */
  async probeLocal(userId: string, force = false): Promise<{ ok: boolean; models: string[] }> {
    const base = (await this.baseUrlFor(userId, "local")) ?? this.config.localInferenceUrl;
    const cached = this.localProbe.get(base);
    if (!force && cached && Date.now() - cached.at < 15_000) return cached;
    let result = { ok: false, models: [] as string[] };
    try {
      const res = await fetch(`${base.replace(/\/$/, "")}/models`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) {
        const body = (await res.json()) as { data?: { id: string }[] };
        result = { ok: true, models: (body.data ?? []).map((m) => m.id) };
      }
    } catch {
      /* unreachable */
    }
    this.localProbe.set(base, { at: Date.now(), ...result });
    return result;
  }

  async connection(userId: string, providerId: string): Promise<ProviderConnection> {
    if (this.clientOverride && (await this.clientOverride(userId, providerId))) return "connected";
    const def = getProvider(providerId);
    if (!def) return "error";
    if (def.kind === "native_apple") return "native_only";
    if (def.kind === "handoff") return "handoff_only";
    if (providerId === "local") return (await this.probeLocal(userId)).ok ? "connected" : "unreachable";
    const meta = await this.vault.meta(userId, providerId);
    if (!meta?.has_secret) return "needs_credentials";
    if (meta.last_test_ok === false) return "error";
    return meta.last_test_ok ? "connected" : "untested";
  }

  /** Providers usable for routing right now (credential present / endpoint reachable, circuit not open). */
  async usableProviders(userId: string): Promise<Set<string>> {
    const out = new Set<string>();
    for (const p of PROVIDERS) {
      const c = await this.connection(userId, p.id);
      if ((c === "connected" || c === "untested") && this.breaker.status(userId, p.id) !== "open") out.add(p.id);
    }
    return out;
  }

  /** Model IDs a local endpoint actually serves (others are unavailable even if catalogued). */
  async localModels(userId: string): Promise<string[]> {
    return (await this.probeLocal(userId)).models;
  }

  async *invoke(ctx: InvokeContext, providerId: string, modelId: string, req: Omit<GenerateRequest, "model">): AsyncGenerator<GenerateChunk> {
    if (!this.breaker.allow(ctx.userId, providerId)) {
      throw new ProviderError(`${providerId}: circuit open after repeated failures; skipping`, "server");
    }
    const client = await this.clientFor(ctx.userId, providerId);
    const t0 = Date.now();
    let attempt = 0;
    let emittedText = "";
    for (;;) {
      attempt++;
      let emitted = false;
      try {
        for await (const chunk of client.stream({ ...req, model: modelId })) {
          if (chunk.type === "text") {
            emitted = true;
            emittedText += chunk.text;
          } else if (chunk.type === "tool_call") emitted = true;
          else if (chunk.type === "done") {
            this.breaker.success(ctx.userId, providerId);
            await this.record(ctx, providerId, chunk.servedModel ?? modelId, {
              status: chunk.finishReason === "refusal" ? "refused" : "succeeded",
              usage: chunk.usage,
              latencyMs: Date.now() - t0,
              attempts: attempt,
              estimatedUsage: false,
            });
          }
          yield chunk;
        }
        return;
      } catch (e) {
        const pe = toProviderError(e, providerId);
        if (pe.kind === "aborted" || req.signal?.aborted) {
          await this.record(ctx, providerId, modelId, {
            status: "cancelled",
            usage: { inputTokens: estimateTokens(JSON.stringify(req.messages).slice(0, 200_000)), outputTokens: estimateTokens(emittedText) },
            latencyMs: Date.now() - t0,
            attempts: attempt,
            estimatedUsage: true,
            error: "cancelled by user",
          });
          throw new ProviderError("request cancelled", "aborted");
        }
        if (pe.retryable && !emitted && attempt < MAX_ATTEMPTS) {
          await sleep(400 * 3 ** (attempt - 1), req.signal).catch(() => undefined);
          continue;
        }
        this.breaker.failure(ctx.userId, providerId, pe.kind);
        await this.record(ctx, providerId, modelId, {
          status: "failed",
          usage: { inputTokens: 0, outputTokens: estimateTokens(emittedText) },
          latencyMs: Date.now() - t0,
          attempts: attempt,
          estimatedUsage: true,
          error: pe.message,
        });
        throw pe;
      }
    }
  }

  async generateImage(ctx: InvokeContext, providerId: string, modelId: string, req: Omit<ImageRequest, "model">): Promise<ImageResult> {
    const client = await this.clientFor(ctx.userId, providerId);
    if (!client.generateImage) throw new ProviderError(`${providerId} adapter has no image generation`, "unsupported");
    const t0 = Date.now();
    try {
      const r = await client.generateImage({ ...req, model: modelId });
      await this.record(ctx, providerId, modelId, { status: "succeeded", usage: r.usage ?? { inputTokens: 0, outputTokens: 0 }, latencyMs: Date.now() - t0, attempts: 1, estimatedUsage: !r.usage });
      return r;
    } catch (e) {
      const pe = toProviderError(e, providerId);
      await this.record(ctx, providerId, modelId, { status: "failed", usage: { inputTokens: 0, outputTokens: 0 }, latencyMs: Date.now() - t0, attempts: 1, estimatedUsage: true, error: pe.message });
      throw pe;
    }
  }

  private async record(
    ctx: InvokeContext,
    providerId: string,
    modelId: string,
    r: { status: string; usage: { inputTokens: number; outputTokens: number; cachedInputTokens?: number }; latencyMs: number; attempts: number; estimatedUsage: boolean; error?: string },
  ) {
    const cost = costOf(providerId, modelId, r.usage);
    await this.db.query(
      `INSERT INTO model_invocations (id, user_id, request_id, step_id, provider_id, model_id, role, input_tokens, output_tokens, cost_usd, estimated, latency_ms, status, error, attempts, privacy_class)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [
        newId("inv"),
        ctx.userId,
        ctx.requestId ?? null,
        ctx.stepId ?? null,
        providerId,
        modelId,
        ctx.role,
        r.usage.inputTokens,
        r.usage.outputTokens,
        cost.costUsd,
        true,
        r.latencyMs,
        r.status,
        r.error?.slice(0, 1000) ?? null,
        r.attempts,
        ctx.privacyClass ?? "none",
      ],
    );
  }

  /** Validate a credential by listing models; also registers discovered model IDs. */
  async test(userId: string, providerId: string): Promise<{ ok: boolean; message: string; models: string[] }> {
    try {
      const client = await this.clientFor(userId, providerId);
      const models = await client.listModels(AbortSignal.timeout(15_000));
      await this.registry.upsertDiscovered(providerId, models);
      const msg = `連線成功：可存取 ${models.length} 個模型`;
      await this.vault.recordTest(userId, providerId, true, msg).catch(() => undefined);
      if (providerId === "local") await this.probeLocal(userId, true);
      return { ok: true, message: msg, models: models.map((m) => m.id) };
    } catch (e) {
      const pe = toProviderError(e, providerId);
      const msg = pe.kind === "auth" ? `驗證失敗：金鑰無效或沒有權限（${pe.message}）` : pe.message;
      await this.vault.recordTest(userId, providerId, false, msg).catch(() => undefined);
      return { ok: false, message: msg, models: [] };
    }
  }
}
