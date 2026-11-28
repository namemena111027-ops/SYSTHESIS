/**
 * Protocol tests: each adapter is pointed at a local mock server that emits the
 * vendor's documented streaming wire format. These verify parsing (text deltas,
 * split tool-call deltas, usage, finish reasons, refusal) — they do NOT claim live
 * connectivity to the vendor, which requires real credentials.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { OpenAIChatAdapter } from "../src/gateway/adapters/openaiChat.js";
import { OpenAIResponsesAdapter } from "../src/gateway/adapters/openaiResponses.js";
import { AnthropicAdapter } from "../src/gateway/adapters/anthropic.js";
import { GeminiAdapter } from "../src/gateway/adapters/gemini.js";
import type { GenerateChunk, GenerateRequest } from "../src/gateway/types.js";

type Handler = (req: http.IncomingMessage, body: any, res: http.ServerResponse) => void;
let server: http.Server;
let base = "";
let handler: Handler = () => {};
const seen: { url: string; headers: http.IncomingHttpHeaders; body: any }[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : null;
      seen.push({ url: req.url ?? "", headers: req.headers, body });
      handler(req, body, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

function sse(res: http.ServerResponse, events: (string | object)[], named = false) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const e of events) {
    if (typeof e === "string") res.write(`data: ${e}\n\n`);
    else if (named) res.write(`event: ${(e as any).type}\ndata: ${JSON.stringify(e)}\n\n`);
    else res.write(`data: ${JSON.stringify(e)}\n\n`);
  }
  res.end();
}

async function collect(it: AsyncIterable<GenerateChunk>) {
  let text = "";
  const calls: any[] = [];
  let done: any;
  for await (const c of it) {
    if (c.type === "text") text += c.text;
    else if (c.type === "tool_call") calls.push(c.call);
    else done = c;
  }
  return { text, calls, done };
}

const req = (extra: Partial<GenerateRequest> = {}): GenerateRequest => ({
  model: "m",
  system: "sys",
  messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
  tools: [{ name: "get_weather", description: "w", parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } }],
  ...extra,
});

describe("OpenAI-compatible Chat Completions adapter", () => {
  it("streams text, reassembles split tool-call deltas, reads usage", async () => {
    handler = (_req, _body, res) =>
      sse(res, [
        { id: "1", model: "deepseek-flash", choices: [{ index: 0, delta: { role: "assistant", content: "Hel" } }] },
        { id: "1", model: "deepseek-flash", choices: [{ index: 0, delta: { content: "lo" } }] },
        { id: "1", model: "deepseek-flash", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "get_", arguments: '{"ci' } }] } }] },
        { id: "1", model: "deepseek-flash", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: "weather", arguments: 'ty":"Taipei"}' } }] } }] },
        { id: "1", model: "deepseek-flash", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        { id: "1", model: "deepseek-flash", choices: [], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } },
        "[DONE]",
      ]);
    const a = new OpenAIChatAdapter({ providerId: "deepseek", apiKey: "k", baseURL: base, extraBody: () => ({ reasoning_effort: "high" }) });
    const out = await collect(a.stream(req({ effort: "high" })));
    expect(out.text).toBe("Hello");
    expect(out.calls).toEqual([{ type: "tool_call", id: "call_a", name: "get_weather", arguments: { city: "Taipei" } }]);
    expect(out.done.usage).toMatchObject({ inputTokens: 11, outputTokens: 7 });
    expect(out.done.finishReason).toBe("tool_calls");
    const sent = seen.at(-1)!;
    expect(sent.url).toBe("/chat/completions");
    expect(sent.body.reasoning_effort).toBe("high");
    expect(sent.body.messages[0]).toEqual({ role: "system", content: "sys" });
    expect(sent.body.stream_options).toEqual({ include_usage: true });
    expect(sent.headers.authorization).toBe("Bearer k");
  });

  it("maps HTTP 401 to an auth ProviderError without leaking the key", async () => {
    handler = (_r, _b, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Incorrect API key provided: sk-abcdefghijklmnop" } }));
    };
    const a = new OpenAIChatAdapter({ providerId: "deepseek", apiKey: "sk-abcdefghijklmnop", baseURL: base });
    await expect(collect(a.stream(req()))).rejects.toMatchObject({ kind: "auth", status: 401 });
    try {
      await collect(a.stream(req()));
    } catch (e) {
      expect(String((e as Error).message)).not.toContain("sk-abcdefghijklmnop");
    }
  });
});

describe("OpenAI Responses adapter", () => {
  it("parses output_text deltas, function_call items and usage", async () => {
    handler = (_r, _b, res) =>
      sse(
        res,
        [
          { type: "response.created", sequence_number: 0, response: { id: "r1", model: "gpt-6-luna", output: [] } },
          { type: "response.output_text.delta", sequence_number: 1, item_id: "m1", output_index: 0, content_index: 0, delta: "Hi ", logprobs: [] },
          { type: "response.output_text.delta", sequence_number: 2, item_id: "m1", output_index: 0, content_index: 0, delta: "there", logprobs: [] },
          {
            type: "response.output_item.done",
            sequence_number: 3,
            output_index: 1,
            item: { type: "function_call", id: "fc1", call_id: "call_1", name: "get_weather", arguments: '{"city":"Tokyo"}', status: "completed" },
          },
          {
            type: "response.completed",
            sequence_number: 4,
            response: {
              id: "r1",
              model: "gpt-6-luna-2026",
              output: [{ type: "function_call", id: "fc1", call_id: "call_1", name: "get_weather", arguments: '{"city":"Tokyo"}', status: "completed" }],
              usage: { input_tokens: 20, output_tokens: 5, input_tokens_details: { cached_tokens: 4 }, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 25 },
            },
          },
        ],
        true,
      );
    const a = new OpenAIResponsesAdapter("k", base);
    const out = await collect(a.stream(req({ effort: "low" })));
    expect(out.text).toBe("Hi there");
    expect(out.calls[0]).toMatchObject({ id: "call_1", name: "get_weather", arguments: { city: "Tokyo" } });
    expect(out.done).toMatchObject({ finishReason: "tool_calls", servedModel: "gpt-6-luna-2026", usage: { inputTokens: 20, outputTokens: 5, cachedInputTokens: 4 } });
    const sent = seen.at(-1)!;
    expect(sent.url).toBe("/responses");
    expect(sent.body.instructions).toBe("sys");
    expect(sent.body.reasoning).toEqual({ effort: "low" });
    expect(sent.body.store).toBe(false);
    expect(sent.body.input[0]).toMatchObject({ role: "user", content: [{ type: "input_text", text: "hi" }] });
  });
});

describe("Anthropic adapter", () => {
  const anthropicStream = (stop: string, extra: object = {}) => [
    { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 30, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Let me " } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "check." } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "get_weather", input: {} } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"city": "Ky' } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: 'oto"}' } },
    { type: "content_block_stop", index: 1 },
    { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null, ...extra }, usage: { output_tokens: 15 } },
    { type: "message_stop" },
  ];

  it("streams text, returns tool_use from the final message, enables server-side fallback for Opus 5.5", async () => {
    handler = (_r, _b, res) => sse(res, anthropicStream("tool_use"), true);
    const a = new AnthropicAdapter("k", base);
    const out = await collect(a.stream(req({ model: "claude-opus-5-5", effort: "medium" })));
    expect(out.text).toBe("Let me check.");
    expect(out.calls).toEqual([{ type: "tool_call", id: "toolu_1", name: "get_weather", arguments: { city: "Kyoto" } }]);
    expect(out.done).toMatchObject({ finishReason: "tool_calls", usage: { inputTokens: 30, outputTokens: 15 } });
    expect(Array.isArray(out.done.replay)).toBe(true);
    const sent = seen.at(-1)!;
    expect(sent.url).toContain("/v1/messages");
    expect(sent.headers["anthropic-beta"]).toContain("server-side-fallback-2026-07-01");
    expect(sent.body.fallbacks).toBe("default");
    expect(sent.body.output_config).toEqual({ effort: "medium" });
    expect(sent.body.temperature).toBeUndefined();
    expect(sent.body.thinking).toBeUndefined();
    // Anthropic SDK 1.x sends API keys as a bearer token.
    expect(sent.headers.authorization).toBe("Bearer k");
  });

  it("does not send fallbacks for models without support and surfaces refusals", async () => {
    handler = (_r, _b, res) => sse(res, anthropicStream("refusal", { stop_details: { type: "refusal", category: "cyber", explanation: "x" } }), true);
    const a = new AnthropicAdapter("k", base);
    const out = await collect(a.stream(req({ model: "claude-haiku-5-5", tools: undefined })));
    expect(out.done.finishReason).toBe("refusal");
    const sent = seen.at(-1)!;
    expect(sent.body.fallbacks).toBeUndefined();
  });

  it("replays thinking blocks only for the same model", async () => {
    const { toAnthropicMessages } = await import("../src/gateway/adapters/anthropic.js");
    const replay = [{ type: "thinking", thinking: "", signature: "sig" }, { type: "tool_use", id: "t", name: "x", input: {} }];
    const msgs: any[] = [
      { role: "user", content: [{ type: "text", text: "q" }] },
      { role: "assistant", content: [{ type: "tool_call", id: "t", name: "x", arguments: {} }], replay: { providerId: "anthropic", modelId: "claude-opus-5-5", data: replay } },
      { role: "tool", content: [{ type: "tool_result", toolCallId: "t", name: "x", content: "ok", isError: false }] },
    ];
    expect(toAnthropicMessages(msgs, "claude-opus-5-5")[1]!.content).toEqual(replay);
    expect(toAnthropicMessages(msgs, "claude-sonnet-5-5")[1]!.content).toEqual([{ type: "tool_use", id: "t", name: "x", input: {} }]);
    expect(toAnthropicMessages(msgs, "claude-sonnet-5-5")[2]).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "ok", is_error: false }] });
  });
});

describe("credential isolation", () => {
  it("Anthropic adapter ignores ambient ANTHROPIC_BASE_URL when no base URL is configured", async () => {
    const prev = process.env.ANTHROPIC_BASE_URL;
    process.env.ANTHROPIC_BASE_URL = "http://ambient.invalid";
    try {
      const a = new AnthropicAdapter("k") as unknown as { client: { baseURL: string } };
      expect(a.client.baseURL).toBe("https://api.anthropic.com");
    } finally {
      if (prev === undefined) delete process.env.ANTHROPIC_BASE_URL;
      else process.env.ANTHROPIC_BASE_URL = prev;
    }
  });
});

describe("Gemini adapter", () => {
  it("parses streamGenerateContent SSE chunks, function calls and usage", async () => {
    handler = (_r, _b, res) =>
      sse(res, [
        { candidates: [{ content: { role: "model", parts: [{ text: "Sure, " }] } }], modelVersion: "gemini-4-hydrogen-001" },
        { candidates: [{ content: { role: "model", parts: [{ text: "checking." }] } }] },
        {
          candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "get_weather", args: { city: "Osaka" } }, thoughtSignature: "abc" }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 6, thoughtsTokenCount: 4, totalTokenCount: 22 },
        },
      ]);
    const a = new GeminiAdapter("k", base);
    const out = await collect(a.stream(req({ model: "gemini-4-hydrogen" })));
    expect(out.text).toBe("Sure, checking.");
    expect(out.calls[0]).toMatchObject({ name: "get_weather", arguments: { city: "Osaka" } });
    expect(out.done).toMatchObject({ finishReason: "tool_calls", usage: { inputTokens: 12, outputTokens: 10 } });
    expect((out.done.replay as any[]).some((p) => p.thoughtSignature === "abc")).toBe(true);
    const sent = seen.at(-1)!;
    expect(sent.url).toContain("gemini-4-hydrogen:streamGenerateContent");
    expect(sent.body.systemInstruction).toBeTruthy();
    expect(sent.body.tools[0].functionDeclarations[0].name).toBe("get_weather");
  });
});
