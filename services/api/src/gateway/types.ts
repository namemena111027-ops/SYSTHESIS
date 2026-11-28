import type { ContentPart, ToolCallPart, UnifiedMessage } from "@synthesis/schemas";

/** A tool as offered to a model: JSON-schema parameters, provider-neutral. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/**
 * An in-run message. `replay` lets an adapter re-send its own provider-native
 * assistant content (e.g. Claude thinking blocks, Gemini thought signatures) on
 * the next call to the SAME provider+model within a run. It is never forwarded to
 * a different provider and never persisted.
 */
export interface RunMessage extends UnifiedMessage {
  replay?: { providerId: string; modelId: string; data: unknown };
}

/** Concrete reasoning level submitted to a provider (already resolved per model). */
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export const EFFORT_ORDER: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];
export const effortRank = (e: Effort) => EFFORT_ORDER.indexOf(e);

export interface GenerateRequest {
  model: string;
  system?: string;
  messages: RunMessage[];
  maxTokens?: number;
  /** Ignored by providers/models that reject sampling parameters. */
  temperature?: number;
  effort?: Effort;
  tools?: ToolSpec[];
  signal?: AbortSignal;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
}

export type GenerateChunk =
  | { type: "text"; text: string }
  | { type: "tool_call"; call: ToolCallPart }
  | {
      type: "done";
      usage: TokenUsage;
      finishReason: "stop" | "length" | "tool_calls" | "refusal" | "other";
      /** Model that actually produced the output (differs on server-side fallback). */
      servedModel?: string;
      refusal?: { category: string | null; explanation: string | null };
      /** Provider-native assistant content to replay on the next same-provider call. */
      replay?: unknown;
      /** Set by the gateway: who paid for this call (local | sponsored | user_key). */
      billing?: string;
    };

export interface ImageRequest {
  model: string;
  prompt: string;
  size?: string;
  referenceImages?: { mediaType: string; data: string }[];
  signal?: AbortSignal;
}

export interface ImageResult {
  images: { mediaType: string; data: string; revisedPrompt?: string }[];
  usage?: TokenUsage;
}

export interface ProviderClient {
  readonly providerId: string;
  stream(req: GenerateRequest): AsyncIterable<GenerateChunk>;
  /** Live model discovery via the provider's own list endpoint. */
  listModels(signal?: AbortSignal): Promise<{ id: string; displayName?: string }[]>;
  generateImage?(req: ImageRequest): Promise<ImageResult>;
}

export type ProviderKind = "openai" | "anthropic" | "gemini" | "openai_compatible" | "native_apple" | "handoff";

export interface ProviderDefinition {
  id: string;
  name: string;
  vendor: string;
  /** Initial role hypothesis from the SYNTHESIS brief; routing is decided by measured scores. */
  role: string;
  kind: ProviderKind;
  defaultBaseUrl: string | null;
  needsCredential: boolean;
  /** Whether users may override the base URL (e.g. regional endpoints, self-hosted). */
  baseUrlConfigurable: boolean;
  docsUrl: string;
  notes: string[];
  /** Local providers process data on infrastructure the operator controls. */
  local: boolean;
}

export type ProviderErrorKind =
  | "auth"
  | "rate_limit"
  | "quota"
  | "not_found"
  | "bad_request"
  | "server"
  | "network"
  | "timeout"
  | "aborted"
  | "unsupported"
  | "refusal";

export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly kind: ProviderErrorKind,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
  get retryable(): boolean {
    return this.kind === "rate_limit" || this.kind === "server" || this.kind === "network" || this.kind === "timeout";
  }
  /**
   * Whether trying a *different* model/provider might succeed.
   * A refusal is never fallbackable: re-sending a declined request to another vendor
   * would turn routing into a way around safety policies (Ω brief §35). The vendor's
   * own server-side fallback (e.g. Anthropic `fallbacks`) is the only permitted path.
   */
  get fallbackable(): boolean {
    return this.kind !== "aborted" && this.kind !== "bad_request" && this.kind !== "refusal";
  }
}

export function classifyHttpStatus(status: number | undefined): ProviderErrorKind {
  if (status === undefined) return "network";
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "quota";
  if (status === 404) return "not_found";
  if (status === 408) return "timeout";
  if (status === 429) return "rate_limit";
  if (status >= 500) return "server";
  return "bad_request";
}

/** Text of a message's parts suitable for text-only providers. */
export function flattenForTextOnly(parts: ContentPart[]): string {
  return parts
    .map((p) => {
      switch (p.type) {
        case "text":
          return p.text;
        case "file":
          return p.text ? `[附件：${p.name}]\n${p.text}` : `[附件：${p.name}（無可擷取文字）]`;
        case "image":
          return "[圖片：此模型不支援圖片輸入]";
        case "tool_result":
          return `[工具結果 ${p.name}]\n${p.content}`;
        case "tool_call":
          return `[工具呼叫 ${p.name} ${JSON.stringify(p.arguments)}]`;
      }
    })
    .join("\n");
}
