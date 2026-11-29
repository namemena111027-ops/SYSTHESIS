import type { BillingSource, ProviderConnection, ResourceStatus } from "@synthesis/schemas";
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
import { FairScheduler } from "./scheduler.js";
import { ProviderError, type GenerateChunk, type GenerateRequest, type ImageRequest, type ImageResult, type ProviderClient } from "./types.js";
import { CredentialVault } from "./vault.js";

export interface InvokeContext {
  userId: string;
  requestId?: string;
  stepId?: string;
  role: string;
  privacyClass?: string;
  /** Proof fields recorded in the ledger. */
  reasoning?: { requested: string; submitted: string | null; parameter: string | null };
  /** Called with the 1-based queue position while waiting for a shared resource slot. */
  onQueue?: (position: number, pool: string) => void;
}

export interface BillingPrefs {
  zeroUserCharge: boolean;
  paidConsent: Record<string, boolean>;
}

const DEFAULT_PREFS: BillingPrefs = { zeroUserCharge: true, paidConsent: {} };

/** Who would serve (and pay for) a provider right now, and why. */
export interface AccessInfo {
  status: ResourceStatus;
  billing: BillingSource | null;
  detail: string;
  /** Scheduler pool for capacity-bound resources. */
  pool: string | null;
}

const MAX_ATTEMPTS = 3;

/**
 * Provider-specific reasoning parameters for OpenAI-compatible Chat APIs.
 * DeepSeek (api-docs.deepseek.com/guides/thinking_mode): thinking.type + reasoning_effort
 * low/high/max (the documented mapping folds medium→high and xhigh→high).
 * Ark/Doubao (深度思考 guide): thinking.type + reasoning_effort (xhigh/max map to high on 2-1 Pro).
 */
function reasoningBody(providerId: string): ((r: GenerateRequest) => Record<string, unknown>) | undefined {
  if (providerId === "deepseek")
    return (r) => (r.effort ? { thinking: { type: "enabled" }, reasoning_effort: r.effort === "max" ? "max" : r.effort === "low" ? "low" : "high" } : {});
  if (providerId === "doubao") return (r) => (r.effort ? { thinking: { type: "enabled" }, reasoning_effort: r.effort } : {});
  // Meta Model API (dev.meta.ai/docs/reasoning): reasoning_effort minimal…max on Chat Completions.
  if (providerId === "meta") return (r) => (r.effort ? { reasoning_effort: r.effort } : {});
  return undefined;
}

/**
 * Model Gateway: resolves a per-user client for each provider (BYOK), and invokes
 * models with bounded retries, a circuit breaker and an invocation ledger. Retries
 * only happen before any output has streamed — once tokens reach the user, a
 * failure is surfaced rather than silently replayed.
 */
export class ModelGateway {
  readonly breaker = new CircuitBreaker();
  readonly scheduler = new FairScheduler();
  private localProbe = new Map<string, { at: number; ok: boolean; models: string[] }>();
  private prefsFor: (userId: string) => Promise<BillingPrefs> = async () => DEFAULT_PREFS;
  private sponsoredSpendCache: { at: number; total: number; byUser: Map<string, number> } | null = null;

  constructor(
    private db: Db,
    private vault: CredentialVault,
    readonly registry: ModelRegistry,
    private config: Config,
    /** Test hook: inject clients without network. */
    private clientOverride?: (userId: string, providerId: string) => Promise<ProviderClient | null>,
  ) {
    this.scheduler.configure("local", config.localConcurrency);
    for (const p of Object.keys(config.sponsored.keys)) this.scheduler.configure(`sponsored:${p}`, config.sponsored.concurrency);
  }

  /** Billing preferences come from user settings (wired by the app). */
  setPrefsSource(fn: (userId: string) => Promise<BillingPrefs>) {
    this.prefsFor = fn;
  }

  /** Platform-sponsored spend today (all users / per user), cached briefly. */
  private async sponsoredSpend(): Promise<{ total: number; byUser: Map<string, number> }> {
    if (this.sponsoredSpendCache && Date.now() - this.sponsoredSpendCache.at < 10_000) return this.sponsoredSpendCache;
    const r = await this.db.query<{ user_id: string; c: number }>(
      `SELECT user_id, sum(cost_usd) AS c FROM model_invocations WHERE billing_source='sponsored' AND created_at >= date_trunc('day', now()) GROUP BY user_id`,
    );
    const byUser = new Map(r.rows.map((x) => [x.user_id, Number(x.c)]));
    const total = [...byUser.values()].reduce((a, b) => a + b, 0);
    this.sponsoredSpendCache = { at: Date.now(), total, byUser };
    return this.sponsoredSpendCache;
  }

  /** Sponsored pool availability for this user: null = not configured. */
  private async sponsoredState(userId: string, providerId: string): Promise<null | { ok: boolean; detail: string }> {
    if (!this.config.sponsored.keys[providerId]) return null;
    const { dailyUsd, perUserDailyUsd } = this.config.sponsored;
    const spend = await this.sponsoredSpend();
    if (dailyUsd <= 0) return { ok: false, detail: "平台贊助額度未設定預算（SPONSORED_DAILY_USD=0），暫不提供" };
    if (spend.total >= dailyUsd) return { ok: false, detail: `平台今日贊助預算已用完（$${spend.total.toFixed(2)} / $${dailyUsd.toFixed(2)}），明日重置；不會改向你收費` };
    const mine = spend.byUser.get(userId) ?? 0;
    if (mine >= perUserDailyUsd) return { ok: false, detail: `你今日的公平分配額度已用完（$${mine.toFixed(3)} / $${perUserDailyUsd.toFixed(3)}），以保留資源給其他使用者；不會改向你收費` };
    return { ok: true, detail: `平台贊助：今日剩餘 $${(dailyUsd - spend.total).toFixed(2)}，你的公平分配剩餘 $${(perUserDailyUsd - mine).toFixed(3)}` };
  }

  /**
   * Resolve who serves a provider for this user under Zero User Charge:
   * local (your hardware) → sponsored (platform pays) → your own key, only with consent.
   */
  async access(userId: string, providerId: string, prefs?: BillingPrefs): Promise<AccessInfo> {
    const def = getProvider(providerId);
    if (!def) return { status: "unsupported", billing: null, detail: "未知的提供者", pool: null };
    if (this.clientOverride && (await this.clientOverride(userId, providerId))) return { status: "ready", billing: def.local ? "local" : "user_key", detail: "test client", pool: null };
    if (def.kind === "native_apple") return { status: "unsupported", billing: null, detail: "需要在支援 Apple Intelligence 的裝置上以原生 App 呼叫；網頁伺服器無法使用", pool: null };
    if (def.kind === "handoff") return { status: "authorization_required", billing: null, detail: "沒有官方授權的 API：SYNTHESIS 產生提示詞，由你在官方服務執行（人工交接）", pool: null };
    if (providerId === "local") {
      if (!(await this.probeLocal(userId)).ok)
        return {
          status: "offline",
          billing: null,
          // In GitHub Codespaces the fix is one command; elsewhere, start the local inference service.
          detail: process.env.CODESPACES === "true"
            ? "本地推論服務沒有回應：在 Codespace 的終端機執行 bash .devcontainer/start.sh（會檢查模型檔、啟動服務並等它就緒），再重新整理此頁"
            : "本地推論服務沒有回應：請啟動本地推論服務（pnpm dev:local-inference，或 docker compose 的 local profile）",
          pool: null,
        };
      const st = this.scheduler.statsFor("local");
      const busy = st && st.active >= st.capacity;
      return { status: busy ? "queued" : "local", billing: "local", detail: busy ? `本地運算忙碌中：${st.active}/${st.capacity} 使用中、${st.waiting} 個請求排隊（公平輪替）` : "在你控制的硬體上執行，免費", pool: "local" };
    }
    if (this.breaker.status(userId, providerId) === "open") return { status: "temporarily_unavailable", billing: null, detail: "連續失敗後暫停使用（斷路器開啟），稍後自動重試", pool: null };
    const p = prefs ?? (await this.prefsFor(userId));
    const meta = await this.vault.meta(userId, providerId);
    const hasKey = !!meta?.has_secret;
    const consent = !p.zeroUserCharge || p.paidConsent[providerId] === true;
    const sponsored = await this.sponsoredState(userId, providerId);
    const viaSponsor = (): AccessInfo => {
      const st = this.scheduler.statsFor(`sponsored:${providerId}`);
      const busy = st && st.active >= st.capacity;
      return { status: busy ? "queued" : "sponsored", billing: "sponsored", detail: sponsored!.detail, pool: `sponsored:${providerId}` };
    };
    const viaKey = (): AccessInfo =>
      meta?.last_test_ok === false
        ? { status: "temporarily_unavailable", billing: null, detail: `你的金鑰上次測試失敗：${meta.last_test_message ?? ""}`.trim(), pool: null }
        : { status: meta?.last_test_ok ? "ready" : "connected", billing: "user_key", detail: p.zeroUserCharge ? "使用你的金鑰（你已同意由供應商向你收費）" : "使用你的金鑰（零收費模式已關閉）", pool: null };
    if (p.zeroUserCharge && sponsored?.ok) return viaSponsor();
    if (hasKey && consent) return viaKey();
    if (!p.zeroUserCharge && sponsored?.ok) return viaSponsor();
    if (hasKey && !consent) return { status: "authorization_required", billing: null, detail: "已儲存你的金鑰，但「零使用者收費」開啟中：使用它會由供應商向你收費，需要你在設定中明確同意", pool: null };
    if (sponsored && !sponsored.ok) return { status: "capacity_limited", billing: null, detail: sponsored.detail, pool: null };
    return { status: "credentials_required", billing: null, detail: "沒有可用的免費或贊助資源；可在設定中加入你自己的金鑰（需同意付費）", pool: null };
  }

  async accessAll(userId: string, prefs?: BillingPrefs): Promise<Map<string, AccessInfo>> {
    const p = prefs ?? (await this.prefsFor(userId));
    const out = new Map<string, AccessInfo>();
    for (const def of PROVIDERS) out.set(def.id, await this.access(userId, def.id, p));
    return out;
  }

  async baseUrlFor(userId: string, providerId: string): Promise<string | null> {
    const def = getProvider(providerId);
    if (!def) return null;
    const meta = await this.vault.meta(userId, providerId);
    if (meta?.base_url) return meta.base_url;
    if (providerId === "local") return this.config.localInferenceUrl;
    return def.defaultBaseUrl;
  }

  async clientFor(userId: string, providerId: string, billing: BillingSource | null = "user_key"): Promise<ProviderClient> {
    const override = await this.clientOverride?.(userId, providerId);
    if (override) return override;
    const def = getProvider(providerId);
    if (!def) throw new ProviderError(`unknown provider ${providerId}`, "not_found");
    if (def.kind === "native_apple")
      throw new ProviderError("Apple Foundation Models require the native Companion app on an Apple Intelligence device", "unsupported");
    if (def.kind === "handoff") throw new ProviderError("Midjourney has no authorised API here; use the creative handoff flow", "unsupported");
    const sponsoredKey = billing === "sponsored" ? this.config.sponsored.keys[providerId] : undefined;
    // Sponsored calls always go to the vendor's official endpoint, never a user-set base URL.
    const cred = sponsoredKey ? { secret: sponsoredKey, baseUrl: null } : await this.vault.get(userId, providerId);
    const baseURL = (sponsoredKey ? def.defaultBaseUrl : await this.baseUrlFor(userId, providerId)) ?? undefined;
    if (def.needsCredential && !cred?.secret) throw new ProviderError(`${def.name}: 尚未連接（需要 API 金鑰）`, "auth");
    const key = cred?.secret ?? "";
    switch (def.kind) {
      case "openai":
        return new OpenAIResponsesAdapter(key, baseURL, { providerId, includeEncryptedReasoning: providerId === "openai" });
      case "anthropic":
        return new AnthropicAdapter(key, cred?.baseUrl ?? undefined);
      case "gemini":
        return new GeminiAdapter(key, cred?.baseUrl ?? undefined);
      case "openai_compatible":
        return new OpenAIChatAdapter({
          providerId,
          apiKey: key,
          baseURL: baseURL!,
          extraBody: reasoningBody(providerId),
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

  /** Providers usable for routing right now under the user's billing preferences. */
  async usableProviders(userId: string, prefs?: BillingPrefs): Promise<Set<string>> {
    const out = new Set<string>();
    for (const [id, a] of await this.accessAll(userId, prefs)) if (a.billing) out.add(id);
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
    const access = await this.access(ctx.userId, providerId);
    if (!access.billing) throw new ProviderError(`${getProvider(providerId)?.name ?? providerId}：${access.detail}`, access.status === "capacity_limited" ? "quota" : "auth");
    const client = await this.clientFor(ctx.userId, providerId, access.billing);
    const release = access.pool
      ? await this.scheduler.acquire(access.pool, ctx.userId, { signal: req.signal, onPosition: (pos) => ctx.onQueue?.(pos, access.pool!) }).catch((e) => {
          throw isAbort(e) ? new ProviderError("request cancelled", "aborted") : e;
        })
      : () => undefined;
    try {
      yield* this.invokeWith(ctx, providerId, modelId, req, client, access.billing);
    } finally {
      release();
    }
  }

  private async *invokeWith(
    ctx: InvokeContext,
    providerId: string,
    modelId: string,
    req: Omit<GenerateRequest, "model">,
    client: ProviderClient,
    billing: BillingSource,
  ): AsyncGenerator<GenerateChunk> {
    const t0 = Date.now();
    let attempt = 0;
    let emittedText = "";
    const proof = { billing, reasoning: ctx.reasoning };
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
            await this.record(ctx, providerId, modelId, {
              status: chunk.finishReason === "refusal" ? "refused" : "succeeded",
              usage: chunk.usage,
              latencyMs: Date.now() - t0,
              attempts: attempt,
              estimatedUsage: false,
              servedModel: chunk.servedModel,
              ...proof,
            });
            yield { ...chunk, billing };
            continue;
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
            ...proof,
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
          ...proof,
        });
        throw pe;
      }
    }
  }

  async generateImage(ctx: InvokeContext, providerId: string, modelId: string, req: Omit<ImageRequest, "model">): Promise<ImageResult> {
    const access = await this.access(ctx.userId, providerId);
    if (!access.billing) throw new ProviderError(`${getProvider(providerId)?.name ?? providerId}：${access.detail}`, "auth");
    const client = await this.clientFor(ctx.userId, providerId, access.billing);
    if (!client.generateImage) throw new ProviderError(`${providerId} adapter has no image generation`, "unsupported");
    const t0 = Date.now();
    try {
      const r = await client.generateImage({ ...req, model: modelId });
      await this.record(ctx, providerId, modelId, { status: "succeeded", usage: r.usage ?? { inputTokens: 0, outputTokens: 0 }, latencyMs: Date.now() - t0, attempts: 1, estimatedUsage: !r.usage, billing: access.billing });
      return r;
    } catch (e) {
      const pe = toProviderError(e, providerId);
      await this.record(ctx, providerId, modelId, { status: "failed", usage: { inputTokens: 0, outputTokens: 0 }, latencyMs: Date.now() - t0, attempts: 1, estimatedUsage: true, error: pe.message, billing: access.billing });
      throw pe;
    }
  }

  private async record(
    ctx: InvokeContext,
    providerId: string,
    modelId: string,
    r: {
      status: string;
      usage: { inputTokens: number; outputTokens: number; cachedInputTokens?: number };
      latencyMs: number;
      attempts: number;
      estimatedUsage: boolean;
      error?: string;
      billing?: BillingSource;
      servedModel?: string;
      reasoning?: InvokeContext["reasoning"];
    },
  ) {
    const cost = costOf(providerId, modelId, r.usage);
    if (r.billing === "sponsored") this.sponsoredSpendCache = null;
    await this.db.query(
      `INSERT INTO model_invocations (id, user_id, request_id, step_id, provider_id, model_id, role, input_tokens, output_tokens, cost_usd, estimated, latency_ms, status, error, attempts, privacy_class,
                                      billing_source, served_model, requested_reasoning, submitted_reasoning, reasoning_parameter)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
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
        r.billing ?? null,
        r.servedModel ?? null,
        r.reasoning?.requested ?? null,
        r.reasoning?.submitted ?? null,
        r.reasoning?.parameter ?? null,
      ],
    );
  }

  /** Validate a credential by listing models; also registers discovered model IDs. */
  async test(userId: string, providerId: string): Promise<{ ok: boolean; message: string; models: string[] }> {
    try {
      // Listing models is free on every supported vendor; it tests the user's own key.
      const client = await this.clientFor(userId, providerId, "user_key");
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

function isAbort(e: unknown): boolean {
  return e instanceof Error && e.name === "AbortError";
}
