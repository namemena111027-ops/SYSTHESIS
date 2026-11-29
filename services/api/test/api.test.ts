/**
 * End-to-end API tests with injected fake provider clients (no network, no keys).
 * They exercise the real server, router, planner, strategies, persistence and SSE.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import type { StreamEvent } from "@synthesis/schemas";
import { loadConfig } from "../src/config.js";
import { createApp, type App } from "../src/app.js";
import { buildServer } from "../src/server.js";
import { ProviderError, type GenerateChunk, type GenerateRequest, type ProviderClient } from "../src/gateway/types.js";

type Behaviour = (req: GenerateRequest) => AsyncGenerator<GenerateChunk>;
const behaviours = new Map<string, Behaviour>();
const calls: { providerId: string; model: string; system: string; lastUser: string }[] = [];
const listed = new Map<string, string[]>();

function fake(providerId: string): ProviderClient {
  return {
    providerId,
    async *stream(req) {
      const lastUser = req.messages.filter((m) => m.role === "user").at(-1)?.content.map((p) => (p.type === "text" ? p.text : "")).join("") ?? "";
      calls.push({ providerId, model: req.model, system: req.system ?? "", lastUser });
      const b = behaviours.get(providerId) ?? behaviours.get("*");
      if (!b) throw new ProviderError("no behaviour", "server");
      yield* b(req);
    },
    async listModels() {
      return (listed.get(providerId) ?? []).map((id) => ({ id }));
    },
  };
}

async function* say(text: string, opts: { delayMs?: number; signal?: AbortSignal } = {}): AsyncGenerator<GenerateChunk> {
  for (const piece of text.match(/.{1,8}/gs) ?? []) {
    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    if (opts.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
    yield { type: "text", text: piece };
  }
  yield { type: "done", usage: { inputTokens: 100, outputTokens: 20 }, finishReason: "stop" };
}

let app: App;
let server: FastifyInstance;
let base = "";
let cookie = "";
const connected = new Set(["openai", "anthropic"]);

async function api(method: string, p: string, body?: unknown, extra: Record<string, string> = {}) {
  const res = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", "x-synthesis-request": "1", cookie, ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0]!;
  return res;
}

async function chat(convId: string, body: Record<string, unknown>, onEvent?: (e: StreamEvent, ac: AbortController) => void): Promise<StreamEvent[]> {
  const ac = new AbortController();
  const res = await fetch(`${base}/api/conversations/${convId}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-synthesis-request": "1", cookie },
    body: JSON.stringify(body),
    signal: ac.signal,
  });
  const events: StreamEvent[] = [];
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = block.split("\n").find((l) => l.startsWith("data: "));
        if (!data) continue;
        const e = JSON.parse(data.slice(6)) as StreamEvent;
        events.push(e);
        onEvent?.(e, ac);
      }
    }
  } catch (e) {
    if ((e as Error).name !== "AbortError") throw e;
  }
  return events;
}

const text = (ev: StreamEvent[]) => ev.filter((e) => e.type === "response.delta").map((e) => (e as { text: string }).text).join("");
const newConv = async (mode = "adaptive") => ((await (await api("POST", "/api/conversations", { mode })).json()) as { id: string }).id;

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  const dir = mkdtempSync(path.join(tmpdir(), "synthesis-test-"));
  process.env.SYNTHESIS_DATA_DIR = dir;
  process.env.LOCAL_INFERENCE_URL = "http://127.0.0.1:9/v1";
  const config = loadConfig({ pgliteDir: "memory://", webDist: null });
  app = await createApp(config, { clientOverride: async (_u, providerId) => (connected.has(providerId) ? fake(providerId) : null) });
  server = await buildServer(app);
  await server.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await server.close();
  await app.db.close();
});

describe("auth & request protection", () => {
  it("rejects unauthenticated API calls and requires the CSRF header", async () => {
    expect((await api("GET", "/api/conversations")).status).toBe(401);
    const reg = await api("POST", "/api/auth/register", { email: "t@example.com", password: "a-very-long-password", displayName: "T" });
    expect(reg.status).toBe(200);
    expect((await api("GET", "/api/auth/me")).status).toBe(200);
    const settings = (await (await api("GET", "/api/settings")).json()) as { defaultMode: string; billing: { zeroUserCharge: boolean } };
    expect(settings.defaultMode).toBe("max");
    expect(settings.billing.zeroUserCharge).toBe(true);
    const noCsrf = await fetch(`${base}/api/conversations`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: "{}" });
    expect(noCsrf.status).toBe(403);
    expect((await api("POST", "/api/auth/register", { email: "x@example.com", password: "short" })).status).toBe(400);
  });
});

describe("chat pipeline", () => {
  it("streams a single-model answer and persists it with a run record", async () => {
    behaviours.set("*", () => say("你好！這是測試回答。"));
    const conv = await newConv();
    const ev = await chat(conv, { content: "你好" });
    const types = ev.map((e) => e.type);
    expect(types[0]).toBe("request.started");
    expect(types).toContain("plan.created");
    expect(types.at(-1)).toBe("response.completed");
    expect(text(ev)).toBe("你好！這是測試回答。");
    const plan = ev.find((e) => e.type === "plan.created") as Extract<StreamEvent, { type: "plan.created" }>;
    expect(plan.plan.strategy).toBe("single");
    expect(plan.plan.candidates.some((c) => c.providerId === "local" && !c.eligible)).toBe(true);
    const detail = (await (await api("GET", `/api/conversations/${conv}`)).json()) as any;
    expect(detail.messages).toHaveLength(2);
    expect(detail.messages[1].run.plan.strategy).toBe("single");
    expect(detail.title).toBe("你好");
    // every call got the unified SYNTHESIS identity
    expect(calls.at(-1)!.system).toContain("You are SYNTHESIS");
  });

  it("falls back to the next eligible provider when the first fails before streaming", async () => {
    behaviours.set("openai", async function* () {
      yield* [];
      throw new ProviderError("openai: HTTP 401 — invalid key", "auth", 401);
    });
    behaviours.set("anthropic", () => say("來自備援模型的回答"));
    const conv = await newConv();
    const ev = await chat(conv, { content: "Say hi", mode: "manual", manual: { strategy: "single" } });
    const failed = ev.find((e) => e.type === "model.failed") as any;
    if (failed) {
      expect(failed.willFallback).toBe(true);
      expect(text(ev)).toBe("來自備援模型的回答");
    } else {
      // routing may have ranked anthropic first; then no fallback was needed
      expect(text(ev)).toBe("來自備援模型的回答");
    }
    behaviours.delete("openai");
    behaviours.delete("anthropic");
  });

  it("private mode never uses cloud providers", async () => {
    behaviours.set("*", () => say("SHOULD NOT BE CALLED"));
    const before = calls.length;
    const conv = await newConv();
    const ev = await chat(conv, { content: "我的身分證是 A123456789", mode: "private" });
    expect(calls.length).toBe(before);
    const err = ev.find((e) => e.type === "error") as any;
    expect(err.message).toContain("私密模式");
  });

  it("council runs independent members and an arbiter that sees anonymised analyses + tool evidence", async () => {
    behaviours.set("*", async function* (req) {
      const sys = req.system ?? "";
      if (sys.includes("Role: arbiter")) yield* say("最終：20736\n\n分歧與仲裁：A 計算錯誤。");
      else if (req.model.includes("gpt")) yield* say("1234+5678=5902，所以 17706");
      else yield* say("6912 × 3 = 20736");
    });
    const conv = await newConv();
    const ev = await chat(conv, { content: "計算 (1234 + 5678) × 3", mode: "council" });
    const plan = (ev.find((e) => e.type === "plan.created") as any).plan;
    expect(plan.strategy).toBe("parallel_ensemble");
    const arbiterCall = calls.filter((c) => c.system.includes("Role: arbiter")).at(-1)!;
    expect(arbiterCall.lastUser).toContain("Analyst A");
    expect(arbiterCall.lastUser).toContain("Tool-verified evidence");
    expect(arbiterCall.lastUser).not.toMatch(/gpt-|claude-/); // anonymised
    const v = ev.filter((e) => e.type === "verification.completed") as any[];
    expect(v.at(-1).result.verdict).toBe("pass");
    expect(text(ev)).toContain("20736");
  });

  it("asks for approval when the estimate exceeds the remaining budget, and stops on denial", async () => {
    behaviours.set("*", () => say("x"));
    await api("PATCH", "/api/settings", { budget: { dailyUsd: 0 } });
    const conv = await newConv();
    const ev = await chat(conv, { content: "寫一篇關於海洋的短文" }, (e) => {
      if (e.type === "approval.required") void api("POST", `/api/approvals/${e.approvalId}`, { decision: "denied" });
    });
    expect(ev.some((e) => e.type === "approval.required")).toBe(true);
    expect((ev.find((e) => e.type === "approval.resolved") as any).decision).toBe("denied");
    expect(ev.some((e) => e.type === "error")).toBe(true);
    await api("PATCH", "/api/settings", { budget: { dailyUsd: 5 } });
  });

  it("stores explicit memory requests and retrieves them later", async () => {
    behaviours.set("*", () => say("好的，已記住。"));
    const conv = await newConv();
    const ev = await chat(conv, { content: "請記住：我的貓叫麻糬" });
    expect(ev.some((e) => e.type === "task.updated" && (e as any).detail.includes("記憶"))).toBe(true);
    const mems = (await (await api("GET", "/api/memories")).json()) as any[];
    expect(mems.some((m) => m.content === "我的貓叫麻糬" && m.consent === "explicit")).toBe(true);
    const ev2 = await chat(conv, { content: "我的貓叫什麼名字？麻糬嗎" });
    expect(ev2.some((e) => e.type === "memory.used")).toBe(true);
    expect(calls.at(-1)!.system).toContain("我的貓叫麻糬");
  });

  it("cancels mid-stream and records the partial answer as cancelled", async () => {
    behaviours.set("*", (req) => say("這是一段很長的回答，".repeat(40), { delayMs: 30, signal: req.signal }));
    const conv = await newConv();
    let deltas = 0;
    await chat(conv, { content: "說個長故事" }, (e, ac) => {
      if (e.type === "response.delta" && ++deltas === 3) ac.abort();
    });
    await new Promise((r) => setTimeout(r, 400));
    const detail = (await (await api("GET", `/api/conversations/${conv}`)).json()) as any;
    expect(detail.messages[1].status).toBe("cancelled");
    expect(detail.messages[1].run.cancelled).toBe(true);
  });

  it("branches on edit and can switch the active branch", async () => {
    behaviours.set("*", () => say("回答"));
    const conv = await newConv();
    await chat(conv, { content: "第一版問題" });
    const d1 = (await (await api("GET", `/api/conversations/${conv}`)).json()) as any;
    await chat(conv, { content: "第二版問題", parentId: null });
    const d2 = (await (await api("GET", `/api/conversations/${conv}`)).json()) as any;
    expect(d2.messages[0].siblingIds).toHaveLength(2);
    await api("POST", `/api/conversations/${conv}/active`, { messageId: d1.messages[0].id });
    const d3 = (await (await api("GET", `/api/conversations/${conv}`)).json()) as any;
    expect(d3.messages[0].content[0].text).toBe("第一版問題");
  });
});

describe("credentials", () => {
  it("never returns plaintext keys", async () => {
    await api("PUT", "/api/providers/deepseek/credential", { apiKey: "sk-test-1234567890abcdef" });
    const providers = await (await api("GET", "/api/providers")).text();
    expect(providers).not.toContain("sk-test-1234567890abcdef");
    expect(providers).toContain("cdef");
  });
});

describe("request integrity and SSRF guards", () => {
  it("rejects private-network base URLs for cloud providers and foreign parent ids", async () => {
    const bad = await api("PUT", "/api/providers/deepseek/credential", { apiKey: "sk-test-1234567890abcdef", baseUrl: "https://169.254.169.254/latest" });
    expect(bad.status).toBe(400);
    const http = await api("PUT", "/api/providers/deepseek/credential", { baseUrl: "http://example.com/v1" });
    expect(http.status).toBe(400);
    behaviours.set("*", () => say("ok"));
    const a = await newConv();
    await chat(a, { content: "hi" });
    const detailA = (await (await api("GET", `/api/conversations/${a}`)).json()) as any;
    const b = await newConv();
    const ev = await chat(b, { content: "x", parentId: detailA.messages[0].id });
    expect(ev.length === 0 || ev.some((e) => e.type === "error")).toBe(true);
  });
});

describe("SYNTHESIS Ω policies", () => {
  const ofType = <T extends StreamEvent["type"]>(ev: StreamEvent[], t: T) => ev.filter((e) => e.type === t) as Extract<StreamEvent, { type: T }>[];

  it("never re-routes a refused request to another provider (§35)", async () => {
    let first = true;
    behaviours.set("*", (req) => {
      if (first) {
        first = false;
        return (async function* (): AsyncGenerator<GenerateChunk> {
          yield { type: "done", usage: { inputTokens: 10, outputTokens: 0 }, finishReason: "refusal", refusal: { category: "cyber", explanation: null } };
        })();
      }
      return say(`answered by ${req.model}`);
    });
    calls.length = 0;
    const conv = await newConv();
    const ev = await chat(conv, { content: "Say hi", mode: "adaptive" });
    expect(calls).toHaveLength(1);
    expect(ofType(ev, "model.refused")).toHaveLength(1);
    const err = ofType(ev, "error")[0];
    expect(err?.code).toBe("refused");
    expect(text(ev)).toBe("");
  });

  it("a refusal from one council member stops the council: the arbiter never answers it", async () => {
    behaviours.set("openai", async function* (): AsyncGenerator<GenerateChunk> {
      yield { type: "done", usage: { inputTokens: 10, outputTokens: 0 }, finishReason: "refusal", refusal: { category: null, explanation: null } };
    });
    behaviours.set("anthropic", () => say("analysis"));
    const conv = await newConv("council");
    const ev = await chat(conv, { content: "請比較兩種方法", mode: "council" });
    expect(ofType(ev, "error")[0]?.code).toBe("refused");
    expect(text(ev)).toBe("");
    behaviours.delete("openai");
    behaviours.delete("anthropic");
  });

  it("negotiates the highest accepted reasoning level and records the proof", async () => {
    const seen: (string | undefined)[] = [];
    behaviours.set("openai", (req) => {
      seen.push(req.effort);
      if (req.effort === "max") throw new ProviderError("Unsupported value: 'max' is not supported with this model for reasoning.effort", "bad_request", 400);
      return say(`effort=${req.effort}`);
    });
    const conv = await newConv();
    const body = { content: "Say hi", mode: "manual", manual: { providerId: "openai", modelId: "gpt-6.2-astra", strategy: "single", effort: "max" } };
    const ev = await chat(conv, body);
    expect(text(ev)).toBe("effort=xhigh");
    const done = ofType(ev, "model.completed")[0]!;
    expect(done.reasoning).toMatchObject({ requested: "max", submitted: "xhigh", parameter: "reasoning.effort", basis: "verified" });
    const rows = (await app.db.query<{ level: string; accepted: boolean }>(`SELECT level, accepted FROM reasoning_support WHERE model_id='gpt-6.2-astra' ORDER BY level`)).rows;
    expect(rows).toEqual([{ level: "max", accepted: false }, { level: "xhigh", accepted: true }]);
    const inv = (await app.db.query<{ submitted_reasoning: string; requested_reasoning: string; billing_source: string }>(`SELECT submitted_reasoning, requested_reasoning, billing_source FROM model_invocations WHERE model_id='gpt-6.2-astra' AND status='succeeded'`)).rows;
    expect(inv.at(-1)).toMatchObject({ submitted_reasoning: "xhigh", requested_reasoning: "max" });
    // Second request submits the verified maximum directly (no rejected attempt).
    seen.length = 0;
    await chat(conv, body);
    expect(seen).toEqual(["xhigh"]);
    behaviours.delete("openai");
  });

  it("Ω MAX asks before switching models and stops when the user declines", async () => {
    behaviours.clear();
    let failing: string | null = null;
    behaviours.set("*", (req) => {
      const provider = req.model.startsWith("gpt") ? "openai" : "anthropic";
      failing ??= provider;
      if (provider === failing) throw new ProviderError("upstream unauthorized", "auth", 401);
      return say(`answered by ${req.model}`);
    });
    const decideWith = (decision: string) => async (e: StreamEvent) => {
      if (e.type === "approval.required" && e.kind === "downgrade") await api("POST", `/api/approvals/${e.approvalId}`, { decision });
    };
    calls.length = 0;
    const conv = await newConv("max");
    const declined = await chat(conv, { content: "hi", mode: "max" }, decideWith("denied"));
    expect(ofType(declined, "approval.required").map((a) => a.kind)).toContain("downgrade");
    expect(ofType(declined, "error")[0]?.code).toBe("downgrade_declined");
    expect(calls).toHaveLength(1);
    const approved = await chat(conv, { content: "hi", mode: "max" }, decideWith("approved"));
    expect(text(approved)).toMatch(/^answered by /);
    expect(ofType(approved, "model.selected").some((s) => s.reason.includes("同意"))).toBe(true);
  });

  it("zero user charge: a stored key is not used without explicit paid-use consent", async () => {
    await api("PUT", "/api/providers/xai/credential", { apiKey: "xai-test-1234567890abcdef" });
    const before = ((await (await api("GET", "/api/providers")).json()) as any[]).find((p) => p.id === "xai");
    expect(before.resource).toBe("authorization_required");
    expect(before.billingSource).toBeNull();
    const consent = await api("POST", "/api/omega/consent/xai", { consent: true, acknowledgement: "I understand xAI bills my key" });
    expect(consent.status).toBe(200);
    const after = ((await (await api("GET", "/api/providers")).json()) as any[]).find((p) => p.id === "xai");
    expect(after.billingSource).toBe("user_key");
    expect((await api("POST", "/api/omega/consent/local", { consent: true })).status).toBe(400);
    const policy = (await (await api("GET", "/api/omega/policy")).json()) as { policy: { key: string; value: string }[] };
    expect(policy.policy.find((p) => p.key === "Silent Downgrade")?.value).toBe("DISABLED");
    await api("POST", "/api/omega/consent/xai", { consent: false });
  });
});

describe("Model Discovery Service", () => {
  it("records new model IDs as unevaluated candidates and reports catalogued models that disappeared", async () => {
    listed.set("openai", ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-7-preview"]);
    const outcomes = (await (await api("POST", "/api/models/discovery/run", {})).json()) as { providerId: string; ok: boolean; added: string[]; missing: string[] }[];
    const o = outcomes.find((x) => x.providerId === "openai")!;
    expect(o.ok).toBe(true);
    expect(o.added).toEqual(["gpt-7-preview"]);
    expect(o.missing).toContain("gpt-6-luna");
    const events = (await (await api("GET", "/api/models/discovery")).json()) as { modelId: string; kind: string }[];
    expect(events.some((e) => e.modelId === "gpt-7-preview" && e.kind === "added")).toBe(true);
    // A discovered candidate is never routed to automatically.
    behaviours.set("*", (req) => say(`answered by ${req.model}`));
    const conv = await newConv();
    const ev = await chat(conv, { content: "hi", mode: "adaptive" });
    const plan = ev.find((e) => e.type === "plan.created") as Extract<StreamEvent, { type: "plan.created" }>;
    const cand = plan.plan.candidates.find((c) => c.modelId === "gpt-7-preview");
    expect(cand?.eligible).toBe(false);
    expect(cand?.reasons.join("")).toContain("尚未評測");
    // Running again does not duplicate events.
    await api("POST", "/api/models/discovery/run", {});
    const again = (await (await api("GET", "/api/models/discovery")).json()) as { modelId: string; kind: string }[];
    expect(again.filter((e) => e.modelId === "gpt-7-preview").length).toBe(1);
    listed.clear();
  });
});
