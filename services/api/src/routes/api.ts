import type { FastifyInstance } from "fastify";
import { createReadStream, existsSync } from "node:fs";
import { z } from "zod";
import {
  MemoryType,
  ModeId,
  SendMessageBody,
  type LocalModelStatus,
  type ModelInfo,
  type ProviderStatus,
  type StreamEvent,
  type ToolInfo,
  type UsageSummary,
} from "@synthesis/schemas";
import type { App } from "../app.js";
import { PRODUCT_POLICY } from "../policy/productPolicy.js";
import { getProvider, PROVIDERS } from "../gateway/providers.js";
import { setSessionCookie, requireUser } from "../server.js";
import { SESSION_COOKIE } from "../auth/auth.js";
import { HttpError, newId } from "../lib/util.js";
import { TOOLS } from "../tools/registry.js";
import { sandboxAvailability } from "../tools/sandbox.js";
import { assertPublicUrl } from "../tools/net.js";
import { collectSystemRun } from "../evaluation/service.js";

export async function registerApiRoutes(f: FastifyInstance, app: App) {
  /* ───────────────────────── auth ───────────────────────── */
  const authLimit = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };
  f.post("/api/auth/register", authLimit, async (req, reply) => {
    if (!app.config.allowRegistration) throw new HttpError(403, "此伺服器未開放註冊");
    const b = z.object({ email: z.string().max(200), password: z.string().max(200), displayName: z.string().max(60).default("") }).parse(req.body);
    const user = await app.auth.register(b.email, b.password, b.displayName);
    setSessionCookie(reply, await app.auth.createSession(user.id, { ua: req.headers["user-agent"], ip: req.ip }), app.config.cookieSecure);
    await app.auth.audit(user.id, "auth.register", null, {}, req.ip);
    return { user };
  });
  f.post("/api/auth/login", authLimit, async (req, reply) => {
    const b = z.object({ email: z.string().max(200), password: z.string().max(200) }).parse(req.body);
    const user = await app.auth.login(b.email, b.password);
    setSessionCookie(reply, await app.auth.createSession(user.id, { ua: req.headers["user-agent"], ip: req.ip }), app.config.cookieSecure);
    await app.auth.audit(user.id, "auth.login", null, {}, req.ip);
    return { user };
  });
  f.post("/api/auth/logout", async (req, reply) => {
    await app.auth.destroySession(req.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });
  f.get("/api/auth/me", async (req) => ({ user: req.user, allowRegistration: app.config.allowRegistration }));

  f.get("/api/health", async () => {
    const local = await fetch(`${app.config.localInferenceAdminUrl}/health`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok).catch(() => false);
    return {
      ok: true,
      version: "0.1.0",
      database: app.db.driver,
      embeddings: app.embedder.status,
      localInference: local,
      sandbox: { networkIsolation: app.config.sandbox.networkIsolation, requireIsolation: app.config.sandbox.requireIsolation, available: sandboxAvailability(app.config.sandbox).ok },
      masterKey: app.config.masterKeySource,
    };
  });

  /* ───────────────────────── settings ───────────────────────── */
  f.get("/api/settings", async (req) => app.settings.get(requireUser(req).id));
  f.patch("/api/settings", async (req) => {
    const u = requireUser(req);
    const s = await app.settings.patch(u.id, req.body);
    await app.auth.audit(u.id, "settings.update", null, {}, req.ip);
    return s;
  });

  /* ───────────────────────── providers & models ───────────────────────── */
  f.get("/api/providers", async (req): Promise<ProviderStatus[]> => {
    const u = requireUser(req);
    const access = await app.gateway.accessAll(u.id);
    return Promise.all(
      PROVIDERS.map(async (p) => {
        const meta = await app.vault.meta(u.id, p.id);
        const a = access.get(p.id)!;
        return {
          resource: a.status,
          billingSource: a.billing,
          resourceDetail: a.detail,
          id: p.id,
          name: p.name,
          vendor: p.vendor,
          role: p.role,
          connection: await app.gateway.connection(u.id, p.id),
          credentialLast4: meta?.has_secret ? meta.last4 : null,
          baseUrl: meta?.base_url ?? null,
          defaultBaseUrl: p.id === "local" ? app.config.localInferenceUrl : p.defaultBaseUrl,
          needsCredential: p.needsCredential,
          lastTestedAt: meta?.last_tested_at?.toISOString() ?? null,
          lastTestMessage: meta?.last_test_message ?? null,
          circuit: app.gateway.breaker.status(u.id, p.id),
          notes: p.notes,
          docsUrl: p.docsUrl,
        };
      }),
    );
  });
  f.put("/api/providers/:id/credential", async (req) => {
    const u = requireUser(req);
    const { id } = req.params as { id: string };
    const def = getProvider(id);
    if (!def || def.kind === "native_apple" || def.kind === "handoff") throw new HttpError(400, "此提供者不接受 API 金鑰");
    const b = z.object({ apiKey: z.string().trim().max(500).optional(), baseUrl: z.string().trim().url().max(300).nullable().optional() }).parse(req.body);
    if (b.baseUrl && !def.baseUrlConfigurable) throw new HttpError(400, "此提供者不允許自訂 Base URL");
    if (b.baseUrl) {
      // The server will send requests (and the user's key) to this URL: prevent SSRF into private networks.
      if (def.local) {
        if (!app.config.allowCustomLocalEndpoints) throw new HttpError(403, "此伺服器不允許自訂本地推論端點（由管理者以 LOCAL_INFERENCE_URL 設定）");
      } else {
        if (!b.baseUrl.startsWith("https://")) throw new HttpError(400, "雲端提供者的 Base URL 必須使用 https");
        try {
          await assertPublicUrl(b.baseUrl);
        } catch (e) {
          throw new HttpError(400, `Base URL 不允許：${(e as Error).message}`);
        }
      }
    }
    if (b.apiKey) await app.vault.put(u.id, id, b.apiKey, b.baseUrl ?? null);
    else if (b.baseUrl !== undefined) await app.vault.setBaseUrl(u.id, id, b.baseUrl);
    await app.auth.audit(u.id, "credential.put", id, { baseUrl: !!b.baseUrl }, req.ip);
    return { ok: true };
  });
  f.delete("/api/providers/:id/credential", async (req) => {
    const u = requireUser(req);
    const { id } = req.params as { id: string };
    await app.vault.remove(u.id, id);
    await app.auth.audit(u.id, "credential.delete", id, {}, req.ip);
    return { ok: true };
  });
  f.post("/api/providers/:id/test", async (req) => {
    const u = requireUser(req);
    return app.gateway.test(u.id, (req.params as { id: string }).id);
  });
  f.put("/api/tool-credentials/:id", async (req) => {
    const u = requireUser(req);
    const { id } = req.params as { id: string };
    if (id !== "brave_search") throw new HttpError(400, "未知的工具憑證");
    const b = z.object({ apiKey: z.string().trim().min(8).max(500) }).parse(req.body);
    await app.vault.put(u.id, id, b.apiKey, null);
    await app.auth.audit(u.id, "credential.put", id, {}, req.ip);
    return { ok: true };
  });
  f.delete("/api/tool-credentials/:id", async (req) => {
    const u = requireUser(req);
    await app.vault.remove(u.id, (req.params as { id: string }).id);
    return { ok: true };
  });

  f.get("/api/models", async (req): Promise<ModelInfo[]> => {
    const u = requireUser(req);
    const access = await app.gateway.accessAll(u.id);
    const usable = new Set([...access].filter(([, a]) => a.billing).map(([id]) => id));
    const local = usable.has("local") ? await app.gateway.localModels(u.id) : [];
    const models = await app.registry.allModels();
    const evidence = await app.reasoning.evidence();
    return Promise.all(
      models.map(async (m) => {
        const def = getProvider(m.providerId);
        let reason: string | null = null;
        if (!usable.has(m.providerId)) reason = access.get(m.providerId)?.detail ?? "提供者尚未連接";
        else if (m.providerId === "local" && !local.includes(m.modelId)) reason = "本地端點未載入此模型檔";
        return {
          providerId: m.providerId,
          modelId: m.modelId,
          displayName: m.displayName,
          family: m.family,
          tier: m.tier,
          modalities: m.modalities,
          features: m.features,
          contextTokens: m.contextTokens,
          pricing: m.pricing ? { inputPerMTok: m.pricing.inputPerMTok, outputPerMTok: m.pricing.outputPerMTok, currency: "USD" as const, source: m.pricing.source, asOf: m.pricing.asOf } : null,
          license: m.license,
          local: !!def?.local,
          documentationStatus: m.documentation.status,
          available: !reason,
          unavailableReason: reason,
          scores: await app.registry.scores(m),
          reasoning: m.reasoning
            ? {
                levels: m.reasoning.levels,
                documentedMax: m.reasoning.documentedMax,
                // Unconfirmed levels the API has already accepted here are reported as verified.
                unconfirmed: m.reasoning.unconfirmed.filter((l) => evidence.get(`${m.providerId}/${m.modelId}`)?.get(l) !== false),
                source: m.reasoning.source,
              }
            : null,
        };
      }),
    );
  });

  /* ───────────────────────── conversations ───────────────────────── */
  f.get("/api/conversations", async (req) => {
    const u = requireUser(req);
    const q = z.object({ q: z.string().max(200).optional(), archived: z.enum(["true", "false"]).optional(), projectId: z.string().max(64).optional() }).parse(req.query);
    return app.conversations.list(u.id, { q: q.q, archived: q.archived === "true", projectId: q.projectId });
  });
  f.post("/api/conversations", async (req) => {
    const u = requireUser(req);
    const b = z.object({ mode: ModeId.optional(), projectId: z.string().max(64).nullable().optional(), temporary: z.boolean().optional() }).parse(req.body ?? {});
    const settings = await app.settings.get(u.id);
    if (b.projectId) await ownedProject(app, u.id, b.projectId);
    return app.conversations.create(u.id, { mode: b.mode ?? settings.defaultMode, projectId: b.projectId, temporary: b.temporary });
  });
  f.get("/api/conversations/:id", async (req) => app.conversations.detail(requireUser(req).id, (req.params as { id: string }).id));
  f.patch("/api/conversations/:id", async (req) => {
    const u = requireUser(req);
    const b = z.object({ title: z.string().max(120).optional(), pinned: z.boolean().optional(), archived: z.boolean().optional(), mode: ModeId.optional(), projectId: z.string().max(64).nullable().optional() }).parse(req.body);
    if (b.projectId) await ownedProject(app, u.id, b.projectId);
    await app.conversations.update(u.id, (req.params as { id: string }).id, b);
    return { ok: true };
  });
  f.delete("/api/conversations/:id", async (req) => {
    await app.conversations.remove(requireUser(req).id, (req.params as { id: string }).id);
    return { ok: true };
  });
  f.post("/api/conversations/:id/active", async (req) => {
    const u = requireUser(req);
    const b = z.object({ messageId: z.string().max(64) }).parse(req.body);
    return { activeLeafId: await app.conversations.setActiveLeaf(u.id, (req.params as { id: string }).id, b.messageId) };
  });
  f.get("/api/conversations/:id/export", async (req, reply) => {
    const u = requireUser(req);
    const c = await app.conversations.detail(u.id, (req.params as { id: string }).id);
    const md = [`# ${c.title}`, "", ...c.messages.map((m) => `## ${m.role === "user" ? "你" : "SYNTHESIS"}\n\n${m.content.map((p) => (p.type === "text" ? p.text : p.type === "file" ? `[附件：${p.name}]` : "")).join("\n")}\n`)].join("\n");
    reply.header("content-disposition", `attachment; filename="conversation-${c.id}.md"`).type("text/markdown; charset=utf-8");
    return md;
  });

  // Streaming chat (Server-Sent Events)
  f.post("/api/conversations/:id/messages", { config: { rateLimit: { max: 40, timeWindow: "1 minute" } } }, async (req, reply) => {
    const u = requireUser(req);
    const body = SendMessageBody.parse(req.body);
    const convId = (req.params as { id: string }).id;
    await app.conversations.owned(u.id, convId);
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
    });
    const abort = new AbortController();
    raw.on("close", () => {
      if (!raw.writableFinished) abort.abort();
    });
    const heartbeat = setInterval(() => raw.write(": keep-alive\n\n"), 15_000);
    const send = (e: StreamEvent) => {
      if (!raw.destroyed) raw.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    };
    try {
      await app.core.handle(u.id, convId, body, send, abort.signal);
    } catch (e) {
      send({ type: "error", code: "failed", message: (e as Error).message, requestId: "", ts: Date.now() });
    } finally {
      clearInterval(heartbeat);
      raw.end();
    }
  });
  f.post("/api/runs/:id/cancel", async (req) => ({ cancelled: app.core.cancel(requireUser(req).id, (req.params as { id: string }).id) }));
  f.get("/api/runs/:id", async (req) => {
    const u = requireUser(req);
    const id = (req.params as { id: string }).id;
    const r = await app.db.query(`SELECT request_id, mode, strategy, status, plan, cost_usd, created_at, completed_at FROM runs WHERE request_id=$1 AND user_id=$2`, [id, u.id]);
    if (!r.rows[0]) throw new HttpError(404, "找不到執行紀錄");
    const steps = await app.db.query(`SELECT step_id, role, label, depends_on, status, provider_id, model_id, error, started_at, finished_at FROM task_steps WHERE request_id=$1 ORDER BY started_at NULLS LAST`, [id]);
    const tools = await app.db.query(`SELECT tool_name, arguments, status, risk, result_summary, duration_ms, created_at FROM tool_calls WHERE request_id=$1 AND user_id=$2 ORDER BY created_at`, [id, u.id]);
    const inv = await app.db.query(`SELECT provider_id, model_id, role, input_tokens, output_tokens, cost_usd, latency_ms, status, attempts, error FROM model_invocations WHERE request_id=$1 AND user_id=$2 ORDER BY created_at`, [id, u.id]);
    return { run: r.rows[0], steps: steps.rows, tools: tools.rows, invocations: inv.rows };
  });
  f.post("/api/approvals/:id", async (req) => {
    const u = requireUser(req);
    const b = z.object({ decision: z.enum(["approved", "denied", "retry"]) }).parse(req.body);
    const ok = app.approvals.resolve(u.id, (req.params as { id: string }).id, b.decision);
    if (!ok) throw new HttpError(404, "授權請求不存在或已失效");
    await app.auth.audit(u.id, "approval.resolve", (req.params as { id: string }).id, { decision: b.decision }, req.ip);
    return { ok: true };
  });

  /* ───────────────────────── Ω Live (speech) ───────────────────────── */
  f.post("/api/live/transcribe", async (req) => {
    const u = requireUser(req);
    const file = await req.file();
    if (!file) throw new HttpError(400, "缺少音訊");
    const buf = await file.toBuffer();
    if (buf.length > 20 * 1024 * 1024) throw new HttpError(413, "音訊過大（上限 20 MB）");
    const lang = (req.query as { lang?: string }).lang;
    try {
      const r = await app.stt.transcribe(buf, lang && /^[a-z]{2}$/.test(lang) ? lang : undefined);
      await app.auth.audit(u.id, "live.transcribe", null, { seconds: r.seconds }, req.ip);
      return { ...r, processedOn: "this server (local Whisper; audio not sent to third parties)" };
    } catch (e) {
      throw new HttpError(422, (e as Error).message);
    }
  });
  f.get("/api/live/status", async (req) => {
    requireUser(req);
    return { stt: app.stt.status, error: app.stt.error, model: app.config.stt.model };
  });

  /* ───────────────────────── model discovery ───────────────────────── */
  f.get("/api/models/discovery", async (req) => {
    requireUser(req);
    return app.discovery.recent(50);
  });
  f.post("/api/models/discovery/run", async (req) => {
    const u = requireUser(req);
    const outcomes = await app.discovery.runForUser(u.id);
    await app.auth.audit(u.id, "models.discovery", null, { providers: outcomes.filter((o) => o.ok).map((o) => o.providerId) }, req.ip);
    return outcomes;
  });

  /* ───────────────────────── Ω policy & resources ───────────────────────── */
  f.get("/api/omega/policy", async (req) => {
    requireUser(req);
    return { policy: PRODUCT_POLICY };
  });
  f.get("/api/omega/resources", async (req) => {
    const u = requireUser(req);
    const settings = await app.settings.get(u.id);
    const access = await app.gateway.accessAll(u.id, settings.billing);
    const sponsoredToday = await app.db.query<{ c: number | null; n: string }>(
      `SELECT sum(cost_usd) AS c, count(*) AS n FROM model_invocations WHERE billing_source='sponsored' AND created_at >= date_trunc('day', now())`,
    );
    const mine = await app.db.query<{ billing_source: string | null; c: number | null; n: string }>(
      `SELECT billing_source, sum(cost_usd) AS c, count(*) AS n FROM model_invocations WHERE user_id=$1 AND created_at >= date_trunc('month', now()) GROUP BY billing_source`,
      [u.id],
    );
    const sp = app.config.sponsored;
    return {
      zeroUserCharge: settings.billing.zeroUserCharge,
      providers: PROVIDERS.map((p) => ({ id: p.id, name: p.name, ...access.get(p.id)! })),
      pools: app.gateway.scheduler.stats(),
      sponsored: {
        providers: Object.keys(sp.keys),
        dailyBudgetUsd: sp.dailyUsd,
        perUserDailyUsd: sp.perUserDailyUsd,
        spentTodayUsd: Number(sponsoredToday.rows[0]?.c ?? 0),
        callsToday: Number(sponsoredToday.rows[0]?.n ?? 0),
      },
      // Financial sustainability (operator view): what this month's usage would have cost by source.
      myMonth: mine.rows.map((r) => ({ billingSource: r.billing_source ?? "unrecorded", costUsd: Number(r.c ?? 0), calls: Number(r.n) })),
    };
  });
  f.post("/api/omega/consent/:providerId", async (req) => {
    const u = requireUser(req);
    const { providerId } = req.params as { providerId: string };
    const def = getProvider(providerId);
    if (!def || def.local || !def.needsCredential) throw new HttpError(400, "此提供者不會產生費用，不需要同意");
    const b = z.object({ consent: z.boolean(), acknowledgement: z.string().max(200).optional() }).parse(req.body);
    const cur = await app.settings.get(u.id);
    const next = await app.settings.patch(u.id, { billing: { paidConsent: { ...cur.billing.paidConsent, [providerId]: b.consent } } });
    await app.auth.audit(u.id, b.consent ? "billing.consent.grant" : "billing.consent.revoke", providerId, { acknowledgement: b.acknowledgement ?? null }, req.ip);
    return next.billing;
  });

  /* ───────────────────────── memory ───────────────────────── */
  f.get("/api/memories", async (req) => app.memory.list(requireUser(req).id, { includeExpired: true }));
  f.post("/api/memories", async (req) => {
    const u = requireUser(req);
    const b = z.object({ content: z.string().trim().min(1).max(2000), type: MemoryType.optional(), projectId: z.string().max(64).nullable().optional(), allowExternal: z.boolean().optional(), expiresAt: z.string().datetime().nullable().optional() }).parse(req.body);
    if (b.projectId) await ownedProject(app, u.id, b.projectId);
    return app.memory.create(u.id, { ...b, source: "manual", consent: "explicit" });
  });
  f.patch("/api/memories/:id", async (req) => {
    const u = requireUser(req);
    const b = z.object({ content: z.string().trim().min(1).max(2000).optional(), type: MemoryType.optional(), allowExternal: z.boolean().optional(), expiresAt: z.string().datetime().nullable().optional() }).parse(req.body);
    const m = await app.memory.update(u.id, (req.params as { id: string }).id, b);
    if (!m) throw new HttpError(404, "找不到記憶");
    return m;
  });
  f.delete("/api/memories/:id", async (req) => {
    const u = requireUser(req);
    if (!(await app.memory.remove(u.id, (req.params as { id: string }).id))) throw new HttpError(404, "找不到記憶");
    await app.auth.audit(u.id, "memory.delete", (req.params as { id: string }).id, {}, req.ip);
    return { ok: true };
  });
  f.delete("/api/memories", async (req) => {
    const u = requireUser(req);
    const n = await app.memory.removeAll(u.id);
    await app.auth.audit(u.id, "memory.delete_all", null, { count: n }, req.ip);
    return { deleted: n };
  });
  f.get("/api/memories/export", async (req, reply) => {
    const u = requireUser(req);
    reply.header("content-disposition", 'attachment; filename="synthesis-memories.json"');
    return { exportedAt: new Date().toISOString(), memories: await app.memory.list(u.id, { includeExpired: true }) };
  });

  /* ───────────────────────── files & artifacts ───────────────────────── */
  f.post("/api/files", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req) => {
    const u = requireUser(req);
    const q = z.object({ projectId: z.string().max(64).optional(), conversationId: z.string().max(64).optional() }).parse(req.query);
    if (q.projectId) await ownedProject(app, u.id, q.projectId);
    if (q.conversationId) await app.conversations.owned(u.id, q.conversationId);
    const file = await req.file();
    if (!file) throw new HttpError(400, "沒有檔案");
    const data = await file.toBuffer();
    return app.files.ingest(u.id, { name: file.filename, mediaType: file.mimetype || "application/octet-stream", data, projectId: q.projectId, conversationId: q.conversationId });
  });
  f.get("/api/files", async (req) => app.files.list(requireUser(req).id, { projectId: (req.query as { projectId?: string }).projectId }));
  f.delete("/api/files/:id", async (req) => {
    if (!(await app.files.remove(requireUser(req).id, (req.params as { id: string }).id))) throw new HttpError(404, "找不到檔案");
    return { ok: true };
  });
  f.get("/api/files/:id/content", async (req, reply) => {
    const u = requireUser(req);
    const file = await app.files.get(u.id, (req.params as { id: string }).id);
    if (!file || !existsSync(file.storage_path)) throw new HttpError(404, "找不到檔案");
    return sendUserContent(reply, file.storage_path, file.media_type, file.name);
  });
  f.get("/api/artifacts/:id", async (req, reply) => {
    const u = requireUser(req);
    const a = await app.artifacts.get(u.id, (req.params as { id: string }).id);
    if (!a || !existsSync(a.storage_path)) throw new HttpError(404, "找不到成果物");
    return sendUserContent(reply, a.storage_path, a.media_type, a.name);
  });

  /* ───────────────────────── projects ───────────────────────── */
  f.get("/api/projects", async (req) => {
    const u = requireUser(req);
    const r = await app.db.query<any>(
      `SELECT p.*, (SELECT count(*) FROM files f WHERE f.project_id=p.id) AS file_count, (SELECT count(*) FROM conversations c WHERE c.project_id=p.id) AS conv_count
       FROM projects p WHERE p.user_id=$1 ORDER BY p.updated_at DESC`,
      [u.id],
    );
    return r.rows.map((p) => ({ id: p.id, name: p.name, instructions: p.instructions, createdAt: p.created_at.toISOString(), fileCount: Number(p.file_count), conversationCount: Number(p.conv_count) }));
  });
  f.post("/api/projects", async (req) => {
    const u = requireUser(req);
    const b = z.object({ name: z.string().trim().min(1).max(80), instructions: z.string().max(8000).default("") }).parse(req.body);
    const id = newId("proj");
    await app.db.query(`INSERT INTO projects (id, user_id, name, instructions) VALUES ($1,$2,$3,$4)`, [id, u.id, b.name, b.instructions]);
    return { id, name: b.name, instructions: b.instructions, createdAt: new Date().toISOString(), fileCount: 0, conversationCount: 0 };
  });
  f.patch("/api/projects/:id", async (req) => {
    const u = requireUser(req);
    const id = (req.params as { id: string }).id;
    await ownedProject(app, u.id, id);
    const b = z.object({ name: z.string().trim().min(1).max(80).optional(), instructions: z.string().max(8000).optional() }).parse(req.body);
    await app.db.query(`UPDATE projects SET name=COALESCE($3,name), instructions=COALESCE($4,instructions), updated_at=now() WHERE id=$1 AND user_id=$2`, [id, u.id, b.name ?? null, b.instructions ?? null]);
    return { ok: true };
  });
  f.delete("/api/projects/:id", async (req) => {
    const u = requireUser(req);
    const id = (req.params as { id: string }).id;
    await ownedProject(app, u.id, id);
    await app.db.query(`DELETE FROM projects WHERE id=$1 AND user_id=$2`, [id, u.id]);
    return { ok: true };
  });

  /* ───────────────────────── usage, tools, local models ───────────────────────── */
  f.get("/api/usage", async (req): Promise<UsageSummary> => {
    const u = requireUser(req);
    const s = await app.settings.get(u.id);
    const spend = await app.settings.spend(u.id);
    const byProvider = await app.db.query<any>(
      `SELECT provider_id, count(*) AS calls, sum(input_tokens) AS i, sum(output_tokens) AS o, sum(cost_usd) AS c FROM model_invocations
       WHERE user_id=$1 AND created_at >= date_trunc('month', now()) GROUP BY provider_id ORDER BY c DESC NULLS LAST`,
      [u.id],
    );
    const byDay = await app.db.query<any>(
      `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day, count(*) AS calls, sum(cost_usd) AS c FROM model_invocations
       WHERE user_id=$1 AND created_at >= now() - interval '30 days' GROUP BY 1 ORDER BY 1`,
      [u.id],
    );
    const recent = await app.db.query<any>(`SELECT id, provider_id, model_id, role, status, latency_ms, cost_usd, estimated, created_at FROM model_invocations WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50`, [u.id]);
    return {
      todayUsd: spend.todayUsd,
      monthUsd: spend.monthUsd,
      limits: s.budget,
      byProvider: byProvider.rows.map((r) => ({ providerId: r.provider_id, calls: Number(r.calls), inputTokens: Number(r.i ?? 0), outputTokens: Number(r.o ?? 0), costUsd: Number(r.c ?? 0) })),
      byDay: byDay.rows.map((r) => ({ day: r.day, calls: Number(r.calls), costUsd: Number(r.c ?? 0) })),
      recent: recent.rows.map((r) => ({ id: r.id, providerId: r.provider_id, modelId: r.model_id, role: r.role, status: r.status, latencyMs: r.latency_ms, costUsd: Number(r.cost_usd), estimated: r.estimated, createdAt: r.created_at.toISOString() })),
    };
  });
  f.get("/api/tools", async (req): Promise<ToolInfo[]> => {
    const u = requireUser(req);
    return Promise.all(
      TOOLS.map(async (t) => {
        const a = await t.available({ localOnly: false, vault: app.vault, userId: u.id, searchKnowledge: async () => [], config: app.config });
        return { name: t.name, title: t.title, description: t.description, risk: t.risk, requiresApproval: t.requiresApproval, available: a.ok, unavailableReason: a.reason ?? null };
      }),
    );
  });
  const adminFetch = async (p: string, init?: RequestInit) => {
    const res = await fetch(`${app.config.localInferenceAdminUrl}${p}`, { ...init, signal: AbortSignal.timeout(p.includes("verify") ? 120_000 : 60_000), headers: { "content-type": "application/json", ...(process.env.LOCAL_INFERENCE_TOKEN ? { authorization: `Bearer ${process.env.LOCAL_INFERENCE_TOKEN}` } : {}) } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new HttpError(res.status, (body as { error?: string }).error ?? `local inference HTTP ${res.status}`);
    return body;
  };
  f.get("/api/local", async (): Promise<LocalModelStatus & { catalog?: unknown; downloads?: unknown }> => {
    try {
      const m = (await adminFetch("/admin/models")) as { models: any[]; catalog: unknown };
      const downloads = await adminFetch("/admin/downloads").catch(() => ({}));
      return { endpoint: app.config.localInferenceUrl, reachable: true, error: null, models: m.models.map((x) => ({ id: x.id, file: x.file, sizeBytes: x.sizeBytes, loaded: x.loaded, license: x.license, sha256: x.sha256 ?? undefined })), catalog: m.catalog, downloads };
    } catch (e) {
      return { endpoint: app.config.localInferenceUrl, reachable: false, models: [], error: (e as Error).message };
    }
  });
  f.post("/api/local/models/:id/:action", async (req) => {
    const { id, action } = req.params as { id: string; action: string };
    if (!["load", "unload", "verify"].includes(action)) throw new HttpError(400, "未知的操作");
    const u = requireUser(req);
    await app.auth.audit(u.id, `local.${action}`, id, {}, req.ip);
    return adminFetch(`/admin/models/${encodeURIComponent(id)}/${action}`, { method: "POST", body: "{}" });
  });
  f.post("/api/local/download", async (req) => {
    const u = requireUser(req);
    const b = z.object({ catalogId: z.string().max(80) }).parse(req.body);
    await app.auth.audit(u.id, "local.download", b.catalogId, {}, req.ip);
    return adminFetch("/admin/models/download", { method: "POST", body: JSON.stringify(b) });
  });

  /* ───────────────────────── evaluation lab ───────────────────────── */
  app.evals.systemRunner = async (userId, mode, prompt, signal) => {
    const conv = await app.conversations.create(userId, { mode, temporary: true, title: "evaluation" });
    const events: StreamEvent[] = [];
    try {
      // No human is present during an evaluation: every approval (budget, downgrade,
      // side-effecting tools) is declined, so results measure the system without them.
      await app.core.handle(
        userId,
        conv.id,
        SendMessageBody.parse({ content: prompt, mode }),
        (e) => {
          events.push(e);
          if (e.type === "approval.required") setTimeout(() => app.approvals.resolve(userId, e.approvalId, "denied"), 0);
        },
        signal,
      );
      return collectSystemRun(events);
    } finally {
      await app.conversations.remove(userId, conv.id);
    }
  };
  f.get("/api/evals/datasets", async () => app.evals.datasets().map(({ suffix: _s, ...d }) => d));
  f.get("/api/evals/runs", async (req) => app.evals.list(requireUser(req).id));
  f.get("/api/evals/runs/:id", async (req) => {
    const r = await app.evals.detail(requireUser(req).id, (req.params as { id: string }).id);
    if (!r) throw new HttpError(404, "找不到評測");
    return r;
  });
  f.post("/api/evals/runs", async (req) => {
    const u = requireUser(req);
    const b = z
      .object({
        datasetId: z.string().max(80),
        target: z.discriminatedUnion("kind", [z.object({ kind: z.literal("model"), providerId: z.string().max(40), modelId: z.string().max(120) }), z.object({ kind: z.literal("system"), mode: ModeId })]),
        limit: z.number().int().min(1).max(500).optional(),
      })
      .parse(req.body);
    return { id: app.evals.start(u.id, b.datasetId, b.target, b.limit) };
  });
  f.post("/api/evals/runs/:id/cancel", async (req) => {
    requireUser(req);
    app.evals.cancel((req.params as { id: string }).id);
    return { ok: true };
  });
}

async function ownedProject(app: App, userId: string, id: string) {
  const r = await app.db.query(`SELECT 1 FROM projects WHERE id=$1 AND user_id=$2`, [id, userId]);
  if (!r.rows.length) throw new HttpError(404, "找不到專案");
}

/** Serve user-supplied or generated content without letting it run as active content on our origin. */
function sendUserContent(reply: import("fastify").FastifyReply, file: string, mediaType: string, name: string) {
  const inlineSafe = /^image\/(png|jpeg|gif|webp)$|^video\/mp4$/.test(mediaType);
  reply
    .header("content-security-policy", "default-src 'none'; img-src 'self'; media-src 'self'; sandbox")
    .header("x-content-type-options", "nosniff")
    .header("content-disposition", `${inlineSafe ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`)
    .header("cache-control", "private, max-age=3600")
    .type(inlineSafe ? mediaType : "application/octet-stream");
  return reply.send(createReadStream(file));
}
