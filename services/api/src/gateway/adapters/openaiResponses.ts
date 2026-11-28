import OpenAI from "openai";
import type { ContentPart } from "@synthesis/schemas";
import type { GenerateChunk, GenerateRequest, ImageRequest, ImageResult, ProviderClient, RunMessage } from "../types.js";
import { toProviderError } from "./errors.js";

type InputItem = OpenAI.Responses.ResponseInputItem;

/** Unified → Responses API input items. Replay (encrypted reasoning items) is only reused for the same model. */
export function toResponsesInput(messages: RunMessage[], model: string, providerId = "openai"): InputItem[] {
  const out: InputItem[] = [];
  for (const m of messages) {
    if (m.role === "assistant" && m.replay?.providerId === providerId && m.replay.modelId === model && Array.isArray(m.replay.data)) {
      out.push(...(m.replay.data as InputItem[]));
      continue;
    }
    if (m.role === "user" || m.role === "system" || m.role === "developer") {
      const content: OpenAI.Responses.ResponseInputContent[] = [];
      for (const p of m.content) {
        if (p.type === "text") content.push({ type: "input_text", text: p.text });
        else if (p.type === "image") content.push({ type: "input_image", image_url: `data:${p.mediaType};base64,${p.data}`, detail: "auto" });
        else if (p.type === "file") content.push({ type: "input_text", text: p.text ? `[附件：${p.name}]\n${p.text}` : `[附件：${p.name}]` });
      }
      out.push({ role: m.role === "user" ? "user" : "developer", content } as InputItem);
    } else if (m.role === "assistant") {
      const text = m.content.filter((p): p is Extract<ContentPart, { type: "text" }> => p.type === "text").map((p) => p.text).join("");
      if (text) out.push({ role: "assistant", content: text } as InputItem);
      for (const p of m.content) {
        if (p.type === "tool_call") out.push({ type: "function_call", call_id: p.id, name: p.name, arguments: JSON.stringify(p.arguments) } as InputItem);
      }
    } else if (m.role === "tool") {
      for (const p of m.content) {
        if (p.type === "tool_result") out.push({ type: "function_call_output", call_id: p.toolCallId, output: p.content } as InputItem);
      }
    }
  }
  return out;
}

export interface ResponsesOptions {
  providerId?: string;
  /** OpenAI: request encrypted reasoning items for same-model replay in tool loops. */
  includeEncryptedReasoning?: boolean;
}

/** OpenAI (and Responses-compatible vendors such as xAI) via the official Responses API. */
export class OpenAIResponsesAdapter implements ProviderClient {
  readonly providerId: string;
  private client: OpenAI;
  private includeEncrypted: boolean;
  constructor(apiKey: string, baseURL?: string, opts: ResponsesOptions = {}) {
    this.providerId = opts.providerId ?? "openai";
    this.includeEncrypted = opts.includeEncryptedReasoning ?? this.providerId === "openai";
    this.client = new OpenAI({ apiKey, baseURL, maxRetries: 0, timeout: 600_000 });
  }

  async *stream(req: GenerateRequest): AsyncIterable<GenerateChunk> {
    let usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
    let finish: "stop" | "length" | "tool_calls" | "refusal" | "other" = "stop";
    let servedModel: string | undefined;
    let replay: unknown;
    const calls: { id: string; name: string; args: string }[] = [];
    try {
      const params = {
        model: req.model,
        instructions: req.system,
        input: toResponsesInput(req.messages, req.model, this.providerId),
        stream: true as const,
        store: false,
        max_output_tokens: req.maxTokens ?? 8192,
        ...(req.effort ? { reasoning: { effort: req.effort } } : {}),
        ...(this.includeEncrypted ? { include: ["reasoning.encrypted_content"] } : {}),
        tools: req.tools?.map((t) => ({ type: "function" as const, name: t.name, description: t.description, parameters: t.parameters, strict: false })),
      };
      const stream = await this.client.responses.create(params as unknown as OpenAI.Responses.ResponseCreateParamsStreaming, { signal: req.signal });
      for await (const ev of stream) {
        switch (ev.type) {
          case "response.output_text.delta":
            yield { type: "text", text: ev.delta };
            break;
          case "response.refusal.delta":
            yield { type: "text", text: ev.delta };
            finish = "refusal";
            break;
          case "response.output_item.done":
            if (ev.item.type === "function_call") calls.push({ id: ev.item.call_id, name: ev.item.name, args: ev.item.arguments });
            break;
          case "response.completed":
          case "response.incomplete": {
            const r = ev.response;
            servedModel = r.model;
            usage = {
              inputTokens: r.usage?.input_tokens ?? 0,
              outputTokens: r.usage?.output_tokens ?? 0,
              cachedInputTokens: r.usage?.input_tokens_details?.cached_tokens ?? 0,
            };
            if (ev.type === "response.incomplete") finish = r.incomplete_details?.reason === "max_output_tokens" ? "length" : "other";
            // Same-model replay: reasoning + function_call items must be sent back verbatim in tool loops.
            replay = r.output.filter((o) => o.type === "reasoning" || o.type === "function_call" || o.type === "message");
            break;
          }
          case "response.failed":
            throw Object.assign(new Error(ev.response.error?.message ?? "response failed"), { status: 500 });
          case "error":
            throw Object.assign(new Error(ev.message), { status: 500 });
        }
      }
    } catch (e) {
      throw toProviderError(e, this.providerId);
    }
    for (const c of calls) {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(c.args || "{}") as Record<string, unknown>;
      } catch {
        args = { _raw: c.args, _parseError: "invalid JSON arguments" };
      }
      yield { type: "tool_call", call: { type: "tool_call", id: c.id, name: c.name, arguments: args } };
    }
    yield { type: "done", usage, servedModel, finishReason: calls.length ? "tool_calls" : finish, replay };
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
      const r = await this.client.images.generate({ model: req.model, prompt: req.prompt, size: (req.size ?? "1024x1024") as "1024x1024" }, { signal: req.signal });
      return {
        images: (r.data ?? []).filter((d) => d.b64_json).map((d) => ({ mediaType: "image/png", data: d.b64_json!, revisedPrompt: d.revised_prompt })),
        usage: r.usage ? { inputTokens: r.usage.input_tokens ?? 0, outputTokens: r.usage.output_tokens ?? 0 } : undefined,
      };
    } catch (e) {
      throw toProviderError(e, this.providerId);
    }
  }
}
