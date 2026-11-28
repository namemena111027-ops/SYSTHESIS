import { GoogleGenAI, ThinkingLevel, type Content, type Part } from "@google/genai";
import type { GenerateChunk, GenerateRequest, ImageRequest, ImageResult, ProviderClient, RunMessage } from "../types.js";
import { toProviderError } from "./errors.js";

/** Unified → Gemini contents. Model turns are replayed verbatim (incl. thought signatures) for the same model. */
export function toGeminiContents(messages: RunMessage[], model: string): Content[] {
  const out: Content[] = [];
  const callNames = new Map<string, string>();
  for (const m of messages) {
    if (m.role === "assistant") {
      for (const p of m.content) if (p.type === "tool_call") callNames.set(p.id, p.name);
      if (m.replay?.providerId === "gemini" && m.replay.modelId === model && Array.isArray(m.replay.data)) {
        out.push({ role: "model", parts: m.replay.data as Part[] });
        continue;
      }
      const parts: Part[] = [];
      for (const p of m.content) {
        if (p.type === "text" && p.text) parts.push({ text: p.text });
        else if (p.type === "tool_call") parts.push({ functionCall: { id: p.id, name: p.name, args: p.arguments } });
      }
      if (parts.length) out.push({ role: "model", parts });
    } else if (m.role === "tool") {
      const parts: Part[] = m.content
        .filter((p) => p.type === "tool_result")
        .map((p) => {
          const r = p as Extract<typeof p, { type: "tool_result" }>;
          return { functionResponse: { id: r.toolCallId, name: callNames.get(r.toolCallId) ?? r.name, response: r.isError ? { error: r.content } : { output: r.content } } };
        });
      if (parts.length) out.push({ role: "user", parts });
    } else {
      const parts: Part[] = [];
      for (const p of m.content) {
        if (p.type === "text") parts.push({ text: p.text });
        else if (p.type === "image") parts.push({ inlineData: { mimeType: p.mediaType, data: p.data } });
        else if (p.type === "file") parts.push({ text: p.text ? `[附件：${p.name}]\n${p.text}` : `[附件：${p.name}]` });
      }
      if (parts.length) out.push({ role: "user", parts });
    }
  }
  return out;
}

// SDK enum values (ThinkingLevel). `max` is not a Gemini level; the catalog never resolves to it.
const thinkingLevel: Record<string, ThinkingLevel> = { low: ThinkingLevel.LOW, medium: ThinkingLevel.MEDIUM, high: ThinkingLevel.HIGH, xhigh: ThinkingLevel.XHIGH };

/** Gemini via the official @google/genai SDK. */
export class GeminiAdapter implements ProviderClient {
  readonly providerId = "gemini";
  private ai: GoogleGenAI;
  constructor(apiKey: string, baseUrl?: string) {
    this.ai = new GoogleGenAI({ apiKey, ...(baseUrl ? { httpOptions: { baseUrl } } : {}) });
  }

  async *stream(req: GenerateRequest): AsyncIterable<GenerateChunk> {
    let usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
    let finish: string | undefined;
    let servedModel: string | undefined;
    const modelParts: Part[] = [];
    const calls: { id: string; name: string; args: Record<string, unknown> }[] = [];
    try {
      const stream = await this.ai.models.generateContentStream({
        model: req.model,
        contents: toGeminiContents(req.messages, req.model),
        config: {
          systemInstruction: req.system,
          maxOutputTokens: req.maxTokens ?? 8192,
          abortSignal: req.signal,
          ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
          ...(req.effort && thinkingLevel[req.effort] ? { thinkingConfig: { thinkingLevel: thinkingLevel[req.effort] } } : {}),
          ...(req.tools?.length
            ? { tools: [{ functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }] }
            : {}),
        },
      });
      for await (const chunk of stream) {
        servedModel ??= chunk.modelVersion;
        const cand = chunk.candidates?.[0];
        for (const part of cand?.content?.parts ?? []) {
          modelParts.push(part);
          if (part.text && !part.thought) yield { type: "text", text: part.text };
          if (part.functionCall?.name) {
            calls.push({ id: part.functionCall.id ?? `call_${calls.length}`, name: part.functionCall.name, args: (part.functionCall.args ?? {}) as Record<string, unknown> });
          }
        }
        if (cand?.finishReason) finish = cand.finishReason;
        const u = chunk.usageMetadata;
        if (u) {
          usage = {
            inputTokens: u.promptTokenCount ?? 0,
            outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
            cachedInputTokens: u.cachedContentTokenCount ?? 0,
          };
        }
      }
    } catch (e) {
      throw toProviderError(e, this.providerId);
    }
    for (const c of calls) yield { type: "tool_call", call: { type: "tool_call", id: c.id, name: c.name, arguments: c.args } };
    yield {
      type: "done",
      usage,
      servedModel,
      replay: modelParts,
      finishReason: calls.length
        ? "tool_calls"
        : finish === "MAX_TOKENS"
          ? "length"
          : finish === "SAFETY" || finish === "PROHIBITED_CONTENT" || finish === "BLOCKLIST"
            ? "refusal"
            : finish === "STOP" || !finish
              ? "stop"
              : "other",
    };
  }

  async listModels() {
    try {
      const out: { id: string; displayName?: string }[] = [];
      const pager = await this.ai.models.list();
      for await (const m of pager) if (m.name) out.push({ id: m.name.replace(/^models\//, ""), displayName: m.displayName });
      return out;
    } catch (e) {
      throw toProviderError(e, this.providerId);
    }
  }

  async generateImage(req: ImageRequest): Promise<ImageResult> {
    try {
      const parts: Part[] = [{ text: req.prompt }, ...(req.referenceImages ?? []).map((r) => ({ inlineData: { mimeType: r.mediaType, data: r.data } }))];
      const r = await this.ai.models.generateContent({
        model: req.model,
        contents: [{ role: "user", parts }],
        config: { responseModalities: ["IMAGE", "TEXT"], abortSignal: req.signal },
      });
      const images = (r.candidates?.[0]?.content?.parts ?? [])
        .filter((p) => p.inlineData?.data)
        .map((p) => ({ mediaType: p.inlineData!.mimeType ?? "image/png", data: p.inlineData!.data! }));
      const u = r.usageMetadata;
      return { images, usage: u ? { inputTokens: u.promptTokenCount ?? 0, outputTokens: u.candidatesTokenCount ?? 0 } : undefined };
    } catch (e) {
      throw toProviderError(e, this.providerId);
    }
  }
}
