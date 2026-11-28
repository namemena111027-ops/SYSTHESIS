import Anthropic from "@anthropic-ai/sdk";
import type { GenerateChunk, GenerateRequest, ProviderClient, RunMessage } from "../types.js";
import { toProviderError } from "./errors.js";

type BetaParam = Anthropic.Beta.Messages.BetaMessageParam;
type BetaBlock = Anthropic.Beta.Messages.BetaContentBlockParam;

/** Models that accept the server-side refusal fallback (`fallbacks: "default"`). */
const FALLBACK_MODELS = /^claude-(opus-5(-5)?|sonnet-5-5|fable-5(-[12])?)$/;
/** Models that accept output_config.effort. */
const EFFORT_MODELS = /^claude-(opus-(5|4-[5-8])|sonnet-5|sonnet-4-6|haiku-5|fable|mythos)/;
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export function toAnthropicMessages(messages: RunMessage[], model: string): BetaParam[] {
  const out: BetaParam[] = [];
  for (const m of messages) {
    if (m.role === "assistant") {
      // Same model within a run: replay the exact content (thinking blocks must be passed back unchanged).
      if (m.replay?.providerId === "anthropic" && m.replay.modelId === model && Array.isArray(m.replay.data)) {
        out.push({ role: "assistant", content: m.replay.data as BetaBlock[] });
        continue;
      }
      const blocks: BetaBlock[] = [];
      for (const p of m.content) {
        if (p.type === "text" && p.text) blocks.push({ type: "text", text: p.text });
        else if (p.type === "tool_call") blocks.push({ type: "tool_use", id: p.id, name: p.name, input: p.arguments });
      }
      if (blocks.length) out.push({ role: "assistant", content: blocks });
    } else if (m.role === "tool") {
      const blocks: BetaBlock[] = m.content
        .filter((p) => p.type === "tool_result")
        .map((p) => {
          const r = p as Extract<typeof p, { type: "tool_result" }>;
          return { type: "tool_result", tool_use_id: r.toolCallId, content: r.content, is_error: r.isError };
        });
      if (blocks.length) out.push({ role: "user", content: blocks });
    } else {
      // user (and any stray system/developer turns, rendered as user-visible context)
      const blocks: BetaBlock[] = [];
      for (const p of m.content) {
        if (p.type === "text") blocks.push({ type: "text", text: m.role === "user" ? p.text : `[系統資訊] ${p.text}` });
        else if (p.type === "image")
          blocks.push({ type: "image", source: { type: "base64", media_type: p.mediaType as "image/png", data: p.data } });
        else if (p.type === "file") blocks.push({ type: "text", text: p.text ? `[附件：${p.name}]\n${p.text}` : `[附件：${p.name}]` });
      }
      if (blocks.length) out.push({ role: "user", content: blocks });
    }
  }
  // The Messages API requires the first turn to be from the user.
  if (out[0]?.role === "assistant") out.unshift({ role: "user", content: "(continuing conversation)" });
  return out;
}

/** Claude via the official Messages API. */
export class AnthropicAdapter implements ProviderClient {
  readonly providerId = "anthropic";
  private client: Anthropic;
  constructor(apiKey: string, baseURL?: string) {
    // Always pass an explicit base URL: otherwise the SDK falls back to the ambient
    // ANTHROPIC_BASE_URL environment variable, which could send a user's BYOK key to
    // a host they never configured. (An explicit apiKey likewise stops the SDK from
    // reading credentials from the environment.)
    this.client = new Anthropic({ apiKey, baseURL: baseURL || "https://api.anthropic.com", maxRetries: 0 });
  }

  async *stream(req: GenerateRequest): AsyncIterable<GenerateChunk> {
    const useFallback = FALLBACK_MODELS.test(req.model);
    let final: Anthropic.Beta.Messages.BetaMessage;
    try {
      // No temperature/top_p: current models reject sampling parameters. Thinking stays
      // adaptive (the default; Opus 5.5 cannot disable it) — depth is set via effort.
      const stream = this.client.beta.messages.stream(
        {
          model: req.model,
          max_tokens: req.maxTokens ?? 16000,
          system: req.system,
          messages: toAnthropicMessages(req.messages, req.model),
          ...(req.tools?.length
            ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Beta.Messages.BetaTool.InputSchema })) }
            : {}),
          ...(req.effort && EFFORT_MODELS.test(req.model) ? { output_config: { effort: req.effort } } : {}),
          ...(useFallback ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
        },
        { signal: req.signal },
      );
      for await (const ev of stream) {
        if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") yield { type: "text", text: ev.delta.text };
      }
      final = await stream.finalMessage();
    } catch (e) {
      throw toProviderError(e, this.providerId);
    }
    for (const block of final.content) {
      if (block.type === "tool_use") {
        yield { type: "tool_call", call: { type: "tool_call", id: block.id, name: block.name, arguments: (block.input ?? {}) as Record<string, unknown> } };
      }
    }
    const stop = final.stop_reason;
    yield {
      type: "done",
      usage: {
        inputTokens: (final.usage.input_tokens ?? 0) + (final.usage.cache_creation_input_tokens ?? 0) + (final.usage.cache_read_input_tokens ?? 0),
        outputTokens: final.usage.output_tokens ?? 0,
        cachedInputTokens: final.usage.cache_read_input_tokens ?? 0,
      },
      servedModel: final.model,
      finishReason: stop === "tool_use" ? "tool_calls" : stop === "max_tokens" ? "length" : stop === "refusal" ? "refusal" : stop === "end_turn" || stop === "stop_sequence" ? "stop" : "other",
      refusal: stop === "refusal" ? { category: final.stop_details?.category ?? null, explanation: final.stop_details?.explanation ?? null } : undefined,
      replay: final.content,
    };
  }

  async listModels(signal?: AbortSignal) {
    try {
      const out: { id: string; displayName?: string }[] = [];
      for await (const m of this.client.models.list({}, { signal })) out.push({ id: m.id, displayName: m.display_name });
      return out;
    } catch (e) {
      throw toProviderError(e, this.providerId);
    }
  }
}
