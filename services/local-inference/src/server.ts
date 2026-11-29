/**
 * SYNTHESIS Local Inference Service
 *
 * An OpenAI-compatible HTTP server (subset: /v1/models, /v1/chat/completions with
 * streaming and function calling) backed by llama.cpp via node-llama-cpp. The main
 * API talks to it through the same adapter it would use for Ollama, vLLM or any
 * other OpenAI-compatible local runtime — this service is one interchangeable
 * implementation, not a special case.
 *
 * Binds to 127.0.0.1 by default. Set LOCAL_INFERENCE_TOKEN to require a bearer token.
 */
import Fastify from "fastify";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readdirSync, statSync, renameSync, unlinkSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  getLlama,
  LlamaChat,
  type ChatHistoryItem,
  type ChatModelFunctions,
  type ChatModelResponse,
  type Llama,
  type LlamaContext,
  type LlamaModel,
} from "node-llama-cpp";
import { CATALOG, type CatalogEntry } from "./catalog.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const MODELS_DIR = path.resolve(process.env.LOCAL_MODELS_DIR ?? path.join(here, "../../../data/models"));
const PORT = Number(process.env.LOCAL_INFERENCE_PORT ?? 8088);
const HOST = process.env.LOCAL_INFERENCE_HOST ?? "127.0.0.1";
const TOKEN = process.env.LOCAL_INFERENCE_TOKEN ?? "";
const SEQUENCES = Number(process.env.LOCAL_INFERENCE_SEQUENCES ?? 2);
const DEFAULT_CTX = Number(process.env.LOCAL_INFERENCE_CONTEXT ?? 4096);

/* ───────────────────────── Model registry ───────────────────────── */

interface LocalModel {
  id: string;
  file: string;
  displayName: string;
  vendor: string;
  license: string;
  sizeBytes: number;
  catalog?: CatalogEntry;
}

interface Loaded {
  model: LlamaModel;
  context: LlamaContext;
  slots: Semaphore;
  loadedAt: number;
}

class Semaphore {
  private queue: (() => void)[] = [];
  constructor(private available: number) {}
  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (this.available > 0) {
      this.available--;
      return () => this.release();
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        this.queue = this.queue.filter((r) => r !== resolve);
        reject(new Error("aborted while queued"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.queue.push(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      });
    });
    return () => this.release();
  }
  private release() {
    const next = this.queue.shift();
    if (next) next();
    else this.available++;
  }
}

let llama: Llama | null = null;
const loaded = new Map<string, Loaded>();
const loading = new Map<string, Promise<Loaded>>();
const shaCache = new Map<string, string>();

function scanModels(): LocalModel[] {
  if (!existsSync(MODELS_DIR)) return [];
  return readdirSync(MODELS_DIR)
    .filter((f) => f.endsWith(".gguf"))
    .map((file) => {
      const catalog = CATALOG.find((c) => c.file === file);
      return {
        id: catalog?.id ?? file.replace(/\.gguf$/, "").toLowerCase(),
        file,
        displayName: catalog?.displayName ?? file,
        vendor: catalog?.vendor ?? "unknown",
        license: catalog?.license ?? "unknown — verify the licence before use",
        sizeBytes: statSync(path.join(MODELS_DIR, file)).size,
        catalog,
      };
    });
}

async function ensureLoaded(id: string): Promise<Loaded> {
  const existing = loaded.get(id);
  if (existing) return existing;
  const pending = loading.get(id);
  if (pending) return pending;
  const entry = scanModels().find((m) => m.id === id);
  if (!entry) throw Object.assign(new Error(`model '${id}' not found in ${MODELS_DIR}`), { statusCode: 404 });
  const p = (async () => {
    llama ??= await getLlama({ gpu: process.env.LOCAL_INFERENCE_GPU === "1" ? "auto" : false });
    const model = await llama.loadModel({ modelPath: path.join(MODELS_DIR, entry.file) });
    const context = await model.createContext({
      contextSize: Math.min(entry.catalog?.contextSize ?? DEFAULT_CTX, DEFAULT_CTX * SEQUENCES),
      sequences: SEQUENCES,
    });
    const l: Loaded = { model, context, slots: new Semaphore(SEQUENCES), loadedAt: Date.now() };
    loaded.set(id, l);
    return l;
  })();
  loading.set(id, p);
  try {
    return await p;
  } finally {
    loading.delete(id);
  }
}

async function unload(id: string) {
  const l = loaded.get(id);
  if (!l) return false;
  loaded.delete(id);
  await l.context.dispose();
  await l.model.dispose();
  return true;
}

async function sha256File(file: string): Promise<string> {
  const cached = shaCache.get(file);
  if (cached) return cached;
  const h = createHash("sha256");
  await pipeline(createReadStream(file), h);
  const digest = h.digest("hex");
  shaCache.set(file, digest);
  return digest;
}

/* ───────────────────────── OpenAI ⇄ llama.cpp mapping ───────────────────────── */

type OAIContent = string | { type: string; text?: string }[] | null;
interface OAIMessage {
  role: "system" | "developer" | "user" | "assistant" | "tool";
  content: OAIContent;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
  name?: string;
}
interface OAITool {
  type: "function";
  function: { name: string; description?: string; parameters?: Record<string, unknown> };
}

function contentText(c: OAIContent): string {
  if (c == null) return "";
  if (typeof c === "string") return c;
  return c
    .map((p) => (p.type === "text" ? (p.text ?? "") : `[${p.type} omitted: this local model is text-only]`))
    .join("\n");
}

/** Convert OpenAI messages into node-llama-cpp chat history. */
export function toHistory(messages: OAIMessage[]): ChatHistoryItem[] {
  const history: ChatHistoryItem[] = [];
  const systemText = messages
    .filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => contentText(m.content))
    .join("\n\n");
  if (systemText) history.push({ type: "system", text: systemText });
  const pendingCalls = new Map<string, { item: ChatModelResponse; index: number }>();
  for (const m of messages) {
    if (m.role === "user") history.push({ type: "user", text: contentText(m.content) });
    else if (m.role === "assistant") {
      const response: ChatModelResponse["response"] = [];
      const text = contentText(m.content);
      if (text) response.push(text);
      const item: ChatModelResponse = { type: "model", response };
      for (const call of m.tool_calls ?? []) {
        let params: unknown = {};
        try {
          params = JSON.parse(call.function.arguments || "{}");
        } catch {
          params = {};
        }
        response.push({ type: "functionCall", name: call.function.name, params, result: null });
        pendingCalls.set(call.id, { item, index: response.length - 1 });
      }
      history.push(item);
    } else if (m.role === "tool" && m.tool_call_id) {
      const pending = pendingCalls.get(m.tool_call_id);
      const target = pending?.item.response[pending.index];
      if (target && typeof target === "object" && target.type === "functionCall") target.result = contentText(m.content);
    }
  }
  return history;
}

/** Keep only the JSON-schema subset that llama.cpp grammars support. */
function sanitizeSchema(s: unknown): Record<string, unknown> | undefined {
  if (!s || typeof s !== "object") return undefined;
  const src = s as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of ["type", "enum", "const", "description"]) if (k in src) out[k] = src[k];
  if (src.properties && typeof src.properties === "object") {
    out.properties = Object.fromEntries(
      Object.entries(src.properties as Record<string, unknown>).map(([k, v]) => [k, sanitizeSchema(v) ?? {}]),
    );
    out.required = Array.isArray(src.required) ? src.required : Object.keys(out.properties as object);
  }
  if (src.items) out.items = sanitizeSchema(src.items);
  return out;
}

function toFunctions(tools: OAITool[] | undefined): ChatModelFunctions | undefined {
  if (!tools?.length) return undefined;
  const fns: Record<string, { description?: string; params?: any }> = {};
  for (const t of tools) {
    if (t.type !== "function") continue;
    fns[t.function.name] = { description: t.function.description, params: sanitizeSchema(t.function.parameters) };
  }
  return fns;
}

/* ───────────────────────── HTTP server ───────────────────────── */

const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" }, bodyLimit: 8 * 1024 * 1024 });

app.addHook("onRequest", async (req, reply) => {
  if (!TOKEN || req.url === "/health") return;
  const header = req.headers.authorization ?? "";
  const given = Buffer.from(header.replace(/^Bearer\s+/i, ""));
  const expected = Buffer.from(TOKEN);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return reply.code(401).send({ error: { message: "invalid token", type: "authentication_error" } });
  }
});

app.get("/health", async () => ({ ok: true, modelsDir: MODELS_DIR, loaded: [...loaded.keys()] }));

app.get("/v1/models", async () => ({
  object: "list",
  data: scanModels().map((m) => ({ id: m.id, object: "model", created: 0, owned_by: m.vendor })),
}));

app.get("/admin/models", async () => {
  const models = scanModels();
  return {
    modelsDir: MODELS_DIR,
    models: await Promise.all(
      models.map(async (m) => ({
        id: m.id,
        file: m.file,
        displayName: m.displayName,
        vendor: m.vendor,
        license: m.license,
        sizeBytes: m.sizeBytes,
        loaded: loaded.has(m.id),
        sha256: shaCache.get(path.join(MODELS_DIR, m.file)) ?? null,
        expectedSha256: m.catalog?.sha256 ?? null,
      })),
    ),
    catalog: CATALOG.map((c) => ({ ...c, installed: existsSync(path.join(MODELS_DIR, c.file)) })),
  };
});

app.post<{ Params: { id: string } }>("/admin/models/:id/verify", async (req) => {
  const m = scanModels().find((x) => x.id === req.params.id);
  if (!m) throw Object.assign(new Error("not found"), { statusCode: 404 });
  const digest = await sha256File(path.join(MODELS_DIR, m.file));
  return { id: m.id, sha256: digest, expected: m.catalog?.sha256 ?? null, matches: m.catalog ? digest === m.catalog.sha256 : null };
});

app.post<{ Params: { id: string } }>("/admin/models/:id/load", async (req) => {
  const l = await ensureLoaded(req.params.id);
  return { id: req.params.id, loaded: true, loadedAt: l.loadedAt };
});

app.post<{ Params: { id: string } }>("/admin/models/:id/unload", async (req) => ({ id: req.params.id, unloaded: await unload(req.params.id) }));

app.delete<{ Params: { id: string } }>("/admin/models/:id", async (req) => {
  const m = scanModels().find((x) => x.id === req.params.id);
  if (!m) throw Object.assign(new Error("not found"), { statusCode: 404 });
  await unload(m.id);
  unlinkSync(path.join(MODELS_DIR, m.file));
  return { id: m.id, deleted: true };
});

const downloads = new Map<string, { received: number; total: number; status: string; error?: string }>();
app.get("/admin/downloads", async () => Object.fromEntries(downloads));
app.post<{ Body: { catalogId: string } }>("/admin/models/download", async (req, reply) => {
  const entry = CATALOG.find((c) => c.id === req.body?.catalogId);
  if (!entry) return reply.code(400).send({ error: "catalogId must be one of the allowlisted catalog entries" });
  if (downloads.get(entry.id)?.status === "downloading") return { id: entry.id, status: "downloading" };
  await mkdir(MODELS_DIR, { recursive: true });
  const state = { received: 0, total: entry.sizeBytes, status: "downloading" as string, error: undefined as string | undefined };
  downloads.set(entry.id, state);
  void (async () => {
    const tmp = path.join(MODELS_DIR, `${entry.file}.part`);
    try {
      const res = await fetch(entry.url, { redirect: "follow" });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const hash = createHash("sha256");
      const body = Readable.fromWeb(res.body as any);
      body.on("data", (chunk: Buffer) => {
        state.received += chunk.length;
        hash.update(chunk);
      });
      await pipeline(body, createWriteStream(tmp));
      const digest = hash.digest("hex");
      if (digest !== entry.sha256) throw new Error(`sha256 mismatch: got ${digest}`);
      renameSync(tmp, path.join(MODELS_DIR, entry.file));
      shaCache.set(path.join(MODELS_DIR, entry.file), digest);
      state.status = "completed";
    } catch (e) {
      state.status = "failed";
      state.error = (e as Error).message;
      if (existsSync(tmp)) unlinkSync(tmp);
    }
  })();
  return { id: entry.id, status: "downloading" };
});

interface ChatBody {
  model: string;
  messages: OAIMessage[];
  max_tokens?: number;
  max_completion_tokens?: number;
  temperature?: number;
  top_p?: number;
  stream?: boolean;
  tools?: OAITool[];
  tool_choice?: unknown;
  seed?: number;
}

app.post<{ Body: ChatBody }>("/v1/chat/completions", async (req, reply) => {
  const body = req.body;
  if (!body?.model || !Array.isArray(body.messages)) {
    return reply.code(400).send({ error: { message: "model and messages are required", type: "invalid_request_error" } });
  }
  const abort = new AbortController();
  // Note: IncomingMessage emits 'close' as soon as the body is consumed; only the
  // response closing before it finished means the client actually went away.
  reply.raw.on("close", () => {
    if (!reply.raw.writableFinished) abort.abort();
  });

  const l = await ensureLoaded(body.model);
  const release = await l.slots.acquire(abort.signal);
  // node-llama-cpp reclaims a disposed sequence asynchronously, so a slot can be free in our
  // semaphore before the context has a sequence again ("No sequences left"). Wait for it.
  for (let waited = 0; l.context.sequencesLeft === 0; waited += 20) {
    if (abort.signal.aborted || waited > 15_000) {
      release();
      throw Object.assign(new Error(abort.signal.aborted ? "aborted while waiting for a sequence" : "no free sequence after 15 s"), { statusCode: 503 });
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  const sequence = l.context.getSequence();
  const chat = new LlamaChat({ contextSequence: sequence });
  const id = `chatcmpl-${randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const maxTokens = Math.min(body.max_completion_tokens ?? body.max_tokens ?? 1024, 4096);
  const functions = body.tool_choice === "none" ? undefined : toFunctions(body.tools);

  const write = (obj: unknown) => reply.raw.write(`data: ${JSON.stringify(obj)}\n\n`);
  if (body.stream) {
    reply.hijack();
    reply.raw.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    write({ id, object: "chat.completion.chunk", created, model: body.model, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] });
  }

  try {
    const history = toHistory(body.messages);
    const before = sequence.tokenMeter.getState();
    const result = await chat.generateResponse(history, {
      maxTokens,
      temperature: body.temperature ?? 0.7,
      topP: body.top_p,
      seed: body.seed,
      signal: abort.signal,
      stopOnAbortSignal: true,
      functions,
      onTextChunk: body.stream
        ? (text) => write({ id, object: "chat.completion.chunk", created, model: body.model, choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })
        : undefined,
    });
    const after = sequence.tokenMeter.getState();
    const usage = {
      prompt_tokens: after.usedInputTokens - before.usedInputTokens,
      completion_tokens: after.usedOutputTokens - before.usedOutputTokens,
      total_tokens: after.usedInputTokens - before.usedInputTokens + (after.usedOutputTokens - before.usedOutputTokens),
    };
    const toolCalls = (result.functionCalls ?? []).map((fc, i) => ({
      index: i,
      id: `call_${randomUUID().slice(0, 12)}`,
      type: "function" as const,
      function: { name: fc.functionName, arguments: JSON.stringify(fc.params ?? {}) },
    }));
    const stop = result.metadata.stopReason;
    const finish = toolCalls.length ? "tool_calls" : stop === "maxTokens" ? "length" : "stop";

    if (body.stream) {
      if (toolCalls.length) write({ id, object: "chat.completion.chunk", created, model: body.model, choices: [{ index: 0, delta: { tool_calls: toolCalls }, finish_reason: null }] });
      write({ id, object: "chat.completion.chunk", created, model: body.model, choices: [{ index: 0, delta: {}, finish_reason: finish }] });
      write({ id, object: "chat.completion.chunk", created, model: body.model, choices: [], usage });
      reply.raw.write("data: [DONE]\n\n");
      reply.raw.end();
      return;
    }
    return {
      id,
      object: "chat.completion",
      created,
      model: body.model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: result.response, ...(toolCalls.length ? { tool_calls: toolCalls.map(({ index: _i, ...t }) => t) } : {}) },
          finish_reason: finish,
        },
      ],
      usage,
    };
  } catch (e) {
    req.log.error(e);
    if (body.stream) {
      write({ error: { message: (e as Error).message, type: "server_error" } });
      reply.raw.end();
      return;
    }
    throw e;
  } finally {
    chat.dispose({ disposeSequence: true });
    release();
  }
});

const preload = (process.env.LOCAL_INFERENCE_PRELOAD ?? "").split(",").filter(Boolean);
app.listen({ port: PORT, host: HOST }).then(async () => {
  app.log.info(`local inference on http://${HOST}:${PORT} — models dir ${MODELS_DIR}`);
  for (const id of preload) {
    try {
      await ensureLoaded(id);
      app.log.info(`preloaded ${id}`);
    } catch (e) {
      app.log.error(`preload ${id} failed: ${(e as Error).message}`);
    }
  }
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    await app.close();
    for (const id of [...loaded.keys()]) await unload(id);
    process.exit(0);
  });
}
