import { z } from "zod";

/**
 * Unified Message Schema. Provider adapters translate this to/from each vendor's
 * wire format. Vendor-private fields (e.g. hidden reasoning, thinking signatures)
 * are never carried across providers.
 */
export const Role = z.enum(["system", "developer", "user", "assistant", "tool"]);
export type Role = z.infer<typeof Role>;

export const TextPart = z.object({ type: z.literal("text"), text: z.string() });
export const ImagePart = z.object({
  type: z.literal("image"),
  mediaType: z.string(),
  /** base64 data (no data: prefix) */
  data: z.string(),
  attachmentId: z.string().optional(),
});
export const FilePart = z.object({
  type: z.literal("file"),
  attachmentId: z.string(),
  name: z.string(),
  mediaType: z.string(),
  /** extracted text, when available */
  text: z.string().optional(),
});
export const ToolCallPart = z.object({
  type: z.literal("tool_call"),
  id: z.string(),
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()),
});
export const ToolResultPart = z.object({
  type: z.literal("tool_result"),
  toolCallId: z.string(),
  name: z.string(),
  content: z.string(),
  isError: z.boolean().default(false),
});

export const ContentPart = z.discriminatedUnion("type", [TextPart, ImagePart, FilePart, ToolCallPart, ToolResultPart]);
export type ContentPart = z.infer<typeof ContentPart>;
export type TextPart = z.infer<typeof TextPart>;
export type ImagePart = z.infer<typeof ImagePart>;
export type ToolCallPart = z.infer<typeof ToolCallPart>;
export type ToolResultPart = z.infer<typeof ToolResultPart>;

export const UnifiedMessage = z.object({
  role: Role,
  content: z.array(ContentPart),
});
export type UnifiedMessage = z.infer<typeof UnifiedMessage>;

export const Citation = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string().optional(),
  /** e.g. "page 3", "chunk 12", "§2.1" — only when actually known */
  location: z.string().optional(),
  snippet: z.string().optional(),
  sourceType: z.enum(["web", "document", "memory", "academic", "tool"]),
  retrievedAt: z.string().optional(),
});
export type Citation = z.infer<typeof Citation>;

export const Usage = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative().optional(),
  /** USD. `estimated` true when computed from a configured price table. */
  costUsd: z.number().nonnegative(),
  estimated: z.boolean(),
});
export type Usage = z.infer<typeof Usage>;

/** Convenience: concatenate all text parts. */
export function textOf(parts: ContentPart[]): string {
  return parts
    .filter((p): p is TextPart => p.type === "text")
    .map((p) => p.text)
    .join("");
}
