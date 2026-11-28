import type { ModeId, StrategyId } from "./modes.js";
import type { Citation, Usage } from "./messages.js";

/**
 * Unified streaming event protocol (Server-Sent Events). The UI renders state
 * only from these real events — no decorative "thinking" animations.
 */

export type StepRole =
  | "answer" // single-model answer (streamed to the user)
  | "draft"
  | "critic"
  | "reviser"
  | "member" // council member, independent analysis
  | "arbiter" // evidence arbitration / synthesis
  | "agent" // tool-loop driver
  | "art_director"
  | "image"
  | "verifier"
  | "classifier";

export interface PlanStep {
  id: string;
  role: StepRole;
  label: string;
  dependsOn: string[];
  providerId?: string;
  modelId?: string;
}

export interface TaskProfileSummary {
  taskTypes: string[];
  primaryType: string;
  complexity: number;
  language: string;
  needs: string[];
  sensitivity: "none" | "low" | "high";
  sensitiveSignals: string[];
}

export interface RoutingCandidate {
  providerId: string;
  modelId: string;
  displayName: string;
  score: number;
  eligible: boolean;
  /** Human-readable reasons: why it scored as it did, or why it was excluded. */
  reasons: string[];
}

export interface RunPlan {
  mode: ModeId;
  strategy: StrategyId;
  profile: TaskProfileSummary;
  steps: PlanStep[];
  reasons: string[];
  candidates: RoutingCandidate[];
  dataPolicy: {
    privacyMode: string;
    localOnly: boolean;
    allowedProviders: string[];
    memoryShared: boolean;
  };
  budget: {
    perRequestUsd: number;
    estimatedUsd: number;
    remainingDailyUsd: number | null;
  };
}

export interface ArtifactRef {
  id: string;
  kind: "image" | "file" | "report" | "video_frames" | "prompt_handoff" | "code";
  name: string;
  mediaType: string;
  url: string;
  meta?: Record<string, unknown>;
}

export interface VerificationResult {
  method: string;
  verdict: "pass" | "fail" | "inconclusive";
  summary: string;
  details?: Record<string, unknown>;
}

type Base = { requestId: string; ts: number };

export type StreamEvent = Base &
  (
    | { type: "request.started"; conversationId: string; userMessageId: string; mode: ModeId }
    | { type: "plan.created"; plan: RunPlan }
    | { type: "model.selected"; stepId: string; providerId: string; modelId: string; displayName: string; reason: string }
    | { type: "model.started"; stepId: string; providerId: string; modelId: string }
    | { type: "model.delta"; stepId: string; text: string }
    | {
        type: "model.completed";
        stepId: string;
        providerId: string;
        modelId: string;
        usage: Usage;
        latencyMs: number;
        finishReason: string;
        servedModel?: string;
        reasoning?: ReasoningProof;
        billingSource?: string;
      }
    | { type: "queue.waiting"; stepId: string; pool: string; position: number; detail: string }
    | { type: "model.refused"; stepId: string; providerId: string; modelId: string; category: string | null; explanation: string | null }
    | { type: "model.failed"; stepId: string; providerId: string; modelId: string; error: string; retryable: boolean; willFallback: boolean }
    | { type: "tool.started"; stepId: string; toolCallId: string; name: string; arguments: Record<string, unknown> }
    | { type: "tool.completed"; stepId: string; toolCallId: string; name: string; summary: string; durationMs: number }
    | { type: "tool.failed"; stepId: string; toolCallId: string; name: string; error: string }
    | { type: "task.started"; taskId: string; label: string }
    | { type: "task.updated"; taskId: string; detail: string }
    | { type: "task.completed"; taskId: string; status: "succeeded" | "failed" | "skipped" | "cancelled"; detail?: string }
    | { type: "verification.started"; stepId: string; method: string }
    | { type: "verification.completed"; stepId: string; result: VerificationResult }
    | { type: "memory.used"; memories: { id: string; type: string; preview: string }[] }
    | { type: "citations"; citations: Citation[] }
    | { type: "artifact.created"; artifact: ArtifactRef }
    | { type: "approval.required"; approvalId: string; kind: string; summary: string; details: Record<string, unknown> }
    | { type: "approval.resolved"; approvalId: string; decision: "approved" | "denied" | "expired" | "retry" }
    | { type: "budget.warning"; message: string; estimatedUsd: number; limitUsd: number }
    | { type: "localization.applied"; method: string; changedChars: number }
    | { type: "response.delta"; text: string }
    | { type: "request.cancelled"; reason: string; usageSoFar: Usage }
    | {
        type: "response.completed";
        assistantMessageId: string;
        usage: Usage;
        durationMs: number;
        modelsUsed: { providerId: string; modelId: string; role: StepRole }[];
      }
    | { type: "error"; code: string; message: string }
  );

export type StreamEventType = StreamEvent["type"];

/**
 * "Max-config proof": what SYNTHESIS asked for and what was actually submitted to the
 * provider, per call. `submitted` null means the model exposes no reasoning parameter.
 */
export interface ReasoningProof {
  requested: string;
  submitted: string | null;
  /** Parameter name as sent (e.g. reasoning.effort, output_config.effort, thinkingLevel). */
  parameter: string | null;
  /** documented: listed on the vendor's model page · verified: accepted by the API in this deployment · unconfirmed: attempted */
  basis: "documented" | "verified" | "unconfirmed" | "not_supported";
  note?: string;
}

/** Run metadata persisted on assistant messages and shown in "執行詳情". */
export interface RunRecord {
  requestId: string;
  plan: RunPlan;
  steps: {
    id: string;
    role: StepRole;
    label: string;
    providerId?: string;
    modelId?: string;
    status: "pending" | "running" | "succeeded" | "failed" | "skipped" | "cancelled";
    output?: string;
    usage?: Usage;
    latencyMs?: number;
    error?: string;
    servedModel?: string;
    reasoning?: ReasoningProof;
    billingSource?: string;
  }[];
  tools: { id: string; name: string; arguments: Record<string, unknown>; summary?: string; error?: string; durationMs?: number }[];
  verification: VerificationResult[];
  citations: Citation[];
  memoriesUsed: { id: string; type: string; preview: string }[];
  artifacts: ArtifactRef[];
  localization?: { method: string; changedChars: number };
  usage: Usage;
  durationMs: number;
  cancelled?: boolean;
}
