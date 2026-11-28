import OpenAI from "openai";
import type { ContentPart } from "@synthesis/schemas";
import type { GenerateChunk, GenerateRequest, ImageRequest, ImageResult, ProviderClient, RunMessage, ToolSpec } from "../types.js";
import { toProviderError } from "./errors.js";

type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;

export interface OpenAIChatOptions {
  providerId: string;
  apiKey: string;
  baseURL: string;
  /** Provider-specific request extras (e.g. DeepSeek reasoning_effort). */
  extraBody?: (req: GenerateRequest) => Record<string, unknown>;
  supportsTemperature?: (model: string) => boolean;
  timeoutMs?: number;
}

function userContent(parts: ContentPart[]): OpenAI.Chat.Completions.ChatCompletionContentPart[] | string {
  const out: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [];
  for (const p of parts) {
    if (p.type === "text") out.push({ type: "text", text: p.text });
    else if (p.type === "image") out.push({ type: "image_url", image_url: { url: `data:${p.mediaType};base64,${p.data}` } });
    else if (p.type === "file") out.push({ type: "text", text: p.text ? `[附件：${p.name}]\n${p.text}` : `[附件：${p.name}]` });
  }
  if (out.every((p) => p.type === "text")) return out.map((p) => (p as { text: string }).text).join("\n");
  return out;
}

/**
 * Unified → Chat Completions messages. For the same provider+model, assistant turns
 * carry back `reasoning_content` (DeepSeek thinking mode requires it in tool loops;
 * Ark Seed models document the same field).
 */
export function toChatMessages(system: string | undefined, messages: RunMessage[], replayFor?: { providerId: string; model: string }): ChatMessage[] {
  const out: ChatMessage[] = [];
  if (system) out.push({ role: "system", content: system });
  for (const m of messages) {
    if (m.role === "system" || m.role === "developer") {
      out.push({ role: "system", content: m.content.map((p) => (p.type === "text" ? p.text : "")).join("\n") });
    } else if (m.role === "user") {
      out.push({ role: "user", content: userContent(m.content) });
    } else if (m.role === "assistant") {
      const text = m.content.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("");
      const calls = m.content.filter((p) => p.type === "tool_call");
      const rc =
        replayFor && m.replay?.providerId === replayFor.providerId && m.replay.modelId === replayFor.model
          ? (m.replay.data as { reasoning_content?: string } | undefined)?.reasoning_content
          : undefined;
      out.push({
        role: "assistant",
        content: text || (calls.length ? null : ""),
        ...(rc ? { reasoning_content: rc } : {}),
        ...(calls.length
          ? {
              tool_calls: calls.map((c) => {
                const call = c as Extract<ContentPart, { type: "tool_call" }>;
                return { id: call.id, type: "function" as const, function: { name: call.name, arguments: JSON.stringify(call.arguments) } };
              }),
            }
          : {}),
      });
    } else if (m.role === "tool") {
      for (const p of m.content) {
        if (p.type === "tool_result") out.push({ role: "tool", tool_call_id: p.toolCallId, content: p.content });
      }
    }
  }
  return out;
}

export function toChatTools(tools: ToolSpec[] | undefined): OpenAI.Chat.Completions.ChatCompletionTool[] | undefined {
  if (!tools?.length) return undefined;
  return tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

export class OpenAIChatAdapter implements ProviderClient {
  readonly providerId: string;
  private client: OpenAI;
  constructor(private opts: OpenAIChatOptions) {
    this.providerId = opts.providerId;
    this.client = new OpenAI({ apiKey: opts.apiKey || "not-needed", baseURL: opts.baseURL, timeout: opts.timeoutMs ?? 600_000, maxRetries: 0 });
  }

  async *stream(req: GenerateRequest): AsyncIterable<GenerateChunk> {
    const toolAcc = new Map<number, { id: string; name: string; args: string }>();
    let usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
    let finish: string | null = null;
    let servedModel: string | undefined;
    let reasoning = "";
    try {
      const params: Record<string, unknown> = {
        model: req.model,
        messages: toChatMessages(req.system, req.messages, { providerId: this.providerId, model: req.model }),
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: req.maxTokens ?? 4096,
        tools: toChatTools(req.tools),
        ...(req.temperature !== undefined && (this.opts.supportsTemperature?.(req.model) ?? true) ? { temperature: req.temperature } : {}),
        ...(this.opts.extraBody?.(req) ?? {}),
      };
      const stream = (await this.client.chat.completions.create(params as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming, {
        signal: req.signal,
      })) as AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>;
      for await (const chunk of stream) {
        servedModel ??= chunk.model;
        if (chunk.usage) {
          usage = {
            inputTokens: chunk.usage.prompt_tokens ?? 0,
            outputTokens: chunk.usage.completion_tokens ?? 0,
            cachedInputTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
          };
        }
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        const delta = choice.delta ?? {};
        if (delta.content) yield { type: "text", text: delta.content };
        const rc = (delta as { reasoning_content?: string }).reasoning_content;
        if (rc) reasoning += rc;
        for (const tc of delta.tool_calls ?? []) {
          const cur = toolAcc.get(tc.index) ?? { id: "", name: "", args: "" };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name += tc.function.name;
          if (tc.function?.arguments) cur.args += tc.function.arguments;
          toolAcc.set(tc.index, cur);
        }
        if (choice.finish_reason) finish = choice.finish_reason;
      }
    } catch (e) {
      throw toProviderError(e, this.providerId);
    }
    for (const [i, t] of [...toolAcc.entries()].sort((a, b) => a[0] - b[0])) {
      let args: Record<string, unknown> = {};
      try {
        args = t.args ? (JSON.parse(t.args) as Record<string, unknown>) : {};
      } catch {
        args = { _raw: t.args, _parseError: "invalid JSON arguments" };
      }
      yield { type: "tool_call", call: { type: "tool_call", id: t.id || `call_${i}`, name: t.name, arguments: args } };
    }
    yield {
      type: "done",
      usage,
      servedModel,
      finishReason: toolAcc.size ? "tool_calls" : finish === "length" ? "length" : finish === "content_filter" ? "refusal" : finish ? "stop" : "other",
      replay: reasoning ? { reasoning_content: reasoning } : undefined,
    };
  }

  async listModels(signal?: AbortSignal) {
    try {
      const out: { id: string }[] = [];
      for await (const m of this.client.models.list({ signal })) out.push({ id: m.id });
      return out;
    } catch (e) {
      throw toProviderError(e, this.providerId);
    }
  }

  async generateImage(req: ImageRequest): Promise<ImageResult> {
    try {
      const r = await this.client.images.generate(
        { model: req.model, prompt: req.prompt, size: (req.size ?? "1024x1024") as "1024x1024", response_format: "b64_json" },
        { signal: req.signal },
      );
      return {
        images: (r.data ?? []).filter((d) => d.b64_json).map((d) => ({ mediaType: "image/png", data: d.b64_json!, revisedPrompt: d.revised_prompt })),
      };
    } catch (e) {
      throw toProviderError(e, this.providerId);
    }
  }
}
