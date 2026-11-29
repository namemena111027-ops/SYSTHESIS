import { z } from "zod";
import { ModeId, PrivacyMode, ReasoningLevel } from "./modes.js";
import type { ContentPart } from "./messages.js";
import type { RunRecord } from "./events.js";

/* ───────────────────────── Settings ───────────────────────── */

export const UserSettings = z.object({
  defaultMode: ModeId.default("max"),
  /** Response language preference. "auto" follows the user's writing. */
  language: z.enum(["auto", "zh-TW", "zh-HK", "zh-CN", "en", "ja"]).default("auto"),
  privacyMode: PrivacyMode.default("standard"),
  /** Providers the user allows. null = any connected provider. */
  allowedProviders: z.array(z.string()).nullable().default(null),
  memoryEnabled: z.boolean().default(true),
  /** off: never store. explicit: only "remember …" requests. suggest: propose, user confirms. */
  memoryAutoSave: z.enum(["off", "explicit", "suggest"]).default("explicit"),
  /** Whether non-sensitive memories may be included in prompts sent to cloud providers. */
  memoryToExternal: z.boolean().default(true),
  /**
   * Zero User Charge (default ON): SYNTHESIS never sends a request that the provider
   * would bill to the user unless the user has consented for that provider. Local and
   * platform-sponsored resources are always free to the user.
   */
  billing: z
    .object({
      zeroUserCharge: z.boolean().default(true),
      /** providerId → user consented to paid use of THEIR OWN key with that provider. */
      paidConsent: z.record(z.string(), z.boolean()).default({}),
    })
    .default({ zeroUserCharge: true, paidConsent: {} }),
  /** User-set spending limits for consented paid use (not platform quotas). */
  budget: z
    .object({
      perRequestUsd: z.number().min(0).max(100).default(0.5),
      dailyUsd: z.number().min(0).max(10_000).default(5),
      monthlyUsd: z.number().min(0).max(100_000).default(50),
    })
    .default({ perRequestUsd: 0.5, dailyUsd: 5, monthlyUsd: 50 }),
  personality: z
    .object({
      tone: z.enum(["warm", "neutral", "concise", "playful"]).default("neutral"),
      verbosity: z.enum(["brief", "balanced", "detailed"]).default("balanced"),
      formality: z.enum(["casual", "standard", "formal"]).default("standard"),
      criticality: z.enum(["gentle", "balanced", "rigorous"]).default("balanced"),
      citeSources: z.boolean().default(true),
      customInstructions: z.string().max(4000).default(""),
    })
    .default({ tone: "neutral", verbosity: "balanced", formality: "standard", criticality: "balanced", citeSources: true, customInstructions: "" }),
  localization: z
    .object({
      /** Convert Simplified Chinese output to Traditional (Taiwan phrasing) when the user writes Traditional. */
      convertToTraditional: z.boolean().default(true),
    })
    .default({ convertToTraditional: true }),
});
export type UserSettings = z.infer<typeof UserSettings>;

/* ───────────────────────── Providers & models ───────────────────────── */

export type ProviderConnection =
  | "connected" // credential present and last test passed (or local endpoint reachable)
  | "untested" // credential present, not yet tested
  | "needs_credentials"
  | "error"
  | "unreachable" // local endpoint configured but not responding
  | "native_only" // requires a native Apple app — not callable from a web server
  | "handoff_only"; // no authorised API: SYNTHESIS prepares work for the user to run in the official service

export interface ProviderStatus {
  id: string;
  name: string;
  vendor: string;
  role: string;
  connection: ProviderConnection;
  credentialLast4: string | null;
  baseUrl: string | null;
  defaultBaseUrl: string | null;
  needsCredential: boolean;
  lastTestedAt: string | null;
  lastTestMessage: string | null;
  circuit: "closed" | "open" | "half_open";
  notes: string[];
  docsUrl: string;
  /** Ω resource status shown in the Observatory. */
  resource: ResourceStatus;
  /** Who pays when this provider is used right now. */
  billingSource: BillingSource | null;
  /** Human explanation of the resource status. */
  resourceDetail: string;
}

/** Ω resource statuses (brief §8). */
export type ResourceStatus =
  | "ready"
  | "connected"
  | "local"
  | "sponsored"
  | "queued"
  | "capacity_limited"
  | "credentials_required"
  | "authorization_required"
  | "temporarily_unavailable"
  | "unsupported"
  | "offline";

/** local: your hardware · sponsored: platform pays · user_key: billed to you by the vendor (needs consent) */
export type BillingSource = "local" | "sponsored" | "user_key";

export type CapabilityProvenance = "documented_prior" | "evaluated" | "blended";

export interface CapabilityScore {
  dimension: string;
  /** 0..1 */
  value: number;
  provenance: CapabilityProvenance;
  prior: number;
  priorSource: string;
  observedMean: number | null;
  observedN: number;
  lastEvaluatedAt: string | null;
}

export interface ModelInfo {
  providerId: string;
  modelId: string;
  displayName: string;
  family: string;
  tier: "flagship" | "balanced" | "fast" | "local" | "specialist";
  modalities: { input: string[]; output: string[] };
  features: string[];
  contextTokens: number | null;
  pricing: { inputPerMTok: number; outputPerMTok: number; currency: "USD"; source: string; asOf: string } | null;
  license: string | null;
  local: boolean;
  documentationStatus: string;
  available: boolean;
  unavailableReason: string | null;
  scores: CapabilityScore[];
  /** Reasoning control as documented by the vendor. null = no reasoning parameter. */
  reasoning: { levels: string[]; documentedMax: string; unconfirmed: string[]; source: string } | null;
}

/* ───────────────────────── Conversations ───────────────────────── */

export interface ConversationSummary {
  id: string;
  title: string;
  mode: ModeId;
  pinned: boolean;
  archived: boolean;
  temporary: boolean;
  projectId: string | null;
  updatedAt: string;
  createdAt: string;
}

export interface MessageDTO {
  id: string;
  parentId: string | null;
  role: "user" | "assistant";
  content: ContentPart[];
  mode: ModeId | null;
  status: "complete" | "streaming" | "cancelled" | "error";
  run: RunRecord | null;
  createdAt: string;
  /** ids of sibling branches (same parent), including this one, oldest first */
  siblingIds: string[];
}

export interface ConversationDetail extends ConversationSummary {
  messages: MessageDTO[];
  activeLeafId: string | null;
}

export const SendMessageBody = z.object({
  content: z.string().max(200_000),
  mode: ModeId.optional(),
  attachmentIds: z.array(z.string()).max(20).default([]),
  /** Reply under this message (for edits / regenerations). Defaults to the active leaf. */
  parentId: z.string().nullable().optional(),
  /** Regenerate: reuse the existing user message `parentId` instead of creating a new one. */
  regenerate: z.boolean().default(false),
  /** Ground the answer in Ω Search's own index (AI Answer view of the search page). */
  grounding: z.enum(["omega_search"]).optional(),
  manual: z
    .object({
      providerId: z.string().optional(),
      modelId: z.string().optional(),
      strategy: z.enum(["single", "critic_revision", "parallel_ensemble", "tool_loop"]).optional(),
      tools: z.array(z.string()).optional(),
      effort: ReasoningLevel.optional(),
    })
    .optional(),
});
export type SendMessageBody = z.infer<typeof SendMessageBody>;

/* ───────────────────────── Memory ───────────────────────── */

export const MemoryType = z.enum(["semantic", "preference", "episodic", "procedural", "project", "creative"]);
export type MemoryType = z.infer<typeof MemoryType>;

export interface MemoryDTO {
  id: string;
  type: MemoryType;
  content: string;
  scope: "global" | "project";
  projectId: string | null;
  sensitivity: "normal" | "sensitive";
  consent: "explicit" | "confirmed" | "suggested";
  allowExternal: boolean;
  source: string;
  sourceConversationId: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
  useCount: number;
}

/* ───────────────────────── Files / knowledge ───────────────────────── */

export interface AttachmentDTO {
  id: string;
  name: string;
  mediaType: string;
  size: number;
  kind: "image" | "document" | "video" | "audio" | "other";
  extractedChars: number;
  indexedChunks: number;
  projectId: string | null;
  createdAt: string;
}

export interface ProjectDTO {
  id: string;
  name: string;
  instructions: string;
  createdAt: string;
  fileCount: number;
  conversationCount: number;
}

/* ───────────────────────── Usage / evals ───────────────────────── */

export interface UsageSummary {
  todayUsd: number;
  monthUsd: number;
  limits: { dailyUsd: number; monthlyUsd: number; perRequestUsd: number };
  byProvider: { providerId: string; calls: number; inputTokens: number; outputTokens: number; costUsd: number }[];
  byDay: { day: string; calls: number; costUsd: number }[];
  recent: { id: string; providerId: string; modelId: string; role: string; status: string; latencyMs: number; costUsd: number; estimated: boolean; createdAt: string }[];
}

export interface EvalDatasetInfo {
  id: string;
  name: string;
  description: string;
  dimension: string;
  size: number;
  grader: string;
}

export interface EvalRunDTO {
  id: string;
  datasetId: string;
  providerId: string;
  modelId: string;
  status: "running" | "completed" | "failed" | "cancelled";
  n: number;
  passed: number;
  score: number | null;
  meanLatencyMs: number | null;
  costUsd: number;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
}

export interface ToolInfo {
  name: string;
  title: string;
  description: string;
  risk: "read_only" | "compute" | "network_read" | "side_effect";
  requiresApproval: boolean;
  available: boolean;
  unavailableReason: string | null;
}

export interface LocalModelStatus {
  endpoint: string;
  reachable: boolean;
  models: { id: string; file: string; sizeBytes: number; loaded: boolean; license: string; sha256?: string }[];
  error: string | null;
}
