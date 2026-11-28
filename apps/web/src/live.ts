import type { RunRecord, StreamEvent, Usage } from "@synthesis/schemas";

export interface LiveRun extends RunRecord {
  text: string;
  status: "running" | "complete" | "cancelled" | "error";
  error: string | null;
  approvals: { id: string; kind: string; summary: string; details: Record<string, unknown>; decision?: string }[];
  notices: string[];
  activeTasks: Record<string, { label: string; status: string; detail?: string }>;
  /** Current queue position per step (fair scheduler), removed once the model starts streaming. */
  queue: Record<string, string>;
  userMessageId?: string;
  assistantMessageId?: string;
}

const ZERO: Usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, costUsd: 0, estimated: true };

export function emptyLive(requestId = ""): LiveRun {
  return {
    requestId,
    plan: null as unknown as RunRecord["plan"],
    steps: [],
    tools: [],
    verification: [],
    citations: [],
    memoriesUsed: [],
    artifacts: [],
    usage: { ...ZERO },
    durationMs: 0,
    text: "",
    status: "running",
    error: null,
    approvals: [],
    notices: [],
    activeTasks: {},
    queue: {},
  };
}

const add = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cachedInputTokens: (a.cachedInputTokens ?? 0) + (b.cachedInputTokens ?? 0),
  costUsd: a.costUsd + b.costUsd,
  estimated: true,
});

/** Pure reducer: the UI state is derived only from real server events. */
export function applyEvent(s: LiveRun, e: StreamEvent): LiveRun {
  const n: LiveRun = { ...s, requestId: e.requestId || s.requestId };
  const step = (id: string) => n.steps.find((x) => x.id === id);
  switch (e.type) {
    case "request.started":
      n.userMessageId = e.userMessageId;
      break;
    case "plan.created":
      n.plan = e.plan;
      n.steps = e.plan.steps.map((x) => ({ id: x.id, role: x.role, label: x.label, providerId: x.providerId, modelId: x.modelId, status: "pending" as const }));
      break;
    case "model.selected": {
      n.steps = n.steps.map((x) => (x.id === e.stepId ? { ...x, providerId: e.providerId, modelId: e.modelId } : x));
      break;
    }
    case "model.started":
      n.steps = n.steps.some((x) => x.id === e.stepId)
        ? n.steps.map((x) => (x.id === e.stepId ? { ...x, status: "running", providerId: e.providerId, modelId: e.modelId, error: undefined, output: x.role === "agent" ? x.output : undefined } : x))
        : [...n.steps, { id: e.stepId, role: "answer", label: e.stepId, providerId: e.providerId, modelId: e.modelId, status: "running" }];
      break;
    case "model.delta":
      n.steps = n.steps.map((x) => (x.id === e.stepId ? { ...x, output: (x.output ?? "") + e.text } : x));
      if (n.queue[e.stepId]) n.queue = Object.fromEntries(Object.entries(n.queue).filter(([k]) => k !== e.stepId));
      break;
    case "model.completed":
      n.steps = n.steps.map((x) =>
        x.id === e.stepId ? { ...x, status: "succeeded", usage: e.usage, latencyMs: e.latencyMs, servedModel: e.servedModel, reasoning: e.reasoning, billingSource: e.billingSource } : x,
      );
      n.usage = add(n.usage, e.usage);
      if (n.queue[e.stepId]) n.queue = Object.fromEntries(Object.entries(n.queue).filter(([k]) => k !== e.stepId));
      break;
    case "queue.waiting":
      n.queue = { ...n.queue, [e.stepId]: e.detail };
      break;
    case "model.refused":
      n.notices = [...n.notices, `${e.modelId} 拒絕回應${e.category ? `（${e.category}）` : ""}：SYNTHESIS 不會把它轉送給其他模型。`];
      break;
    case "model.failed":
      n.steps = n.steps.map((x) => (x.id === e.stepId ? { ...x, status: e.willFallback ? "running" : "failed", error: e.error } : x));
      if (e.willFallback) n.notices = [...n.notices, `${e.modelId} 失敗，改用備援模型：${e.error.slice(0, 120)}`];
      break;
    case "tool.started":
      n.tools = [...n.tools, { id: e.toolCallId, name: e.name, arguments: e.arguments }];
      break;
    case "tool.completed":
      n.tools = n.tools.map((t) => (t.id === e.toolCallId ? { ...t, summary: e.summary, durationMs: e.durationMs } : t));
      break;
    case "tool.failed":
      n.tools = n.tools.map((t) => (t.id === e.toolCallId ? { ...t, error: e.error } : t));
      break;
    case "task.started":
      n.activeTasks = { ...n.activeTasks, [e.taskId]: { label: e.label, status: "running" } };
      break;
    case "task.updated":
      n.notices = [...n.notices, e.detail];
      break;
    case "task.completed": {
      const t = n.activeTasks[e.taskId];
      if (t) n.activeTasks = { ...n.activeTasks, [e.taskId]: { ...t, status: e.status, detail: e.detail } };
      const st = step(e.taskId);
      if (st && st.status !== "succeeded" && st.status !== "failed") n.steps = n.steps.map((x) => (x.id === e.taskId ? { ...x, status: e.status === "skipped" ? "skipped" : e.status } : x));
      break;
    }
    case "verification.completed":
      n.verification = [...n.verification, e.result];
      break;
    case "citations":
      n.citations = [...n.citations, ...e.citations.filter((c) => !n.citations.some((x) => x.id === c.id))];
      break;
    case "memory.used":
      n.memoriesUsed = e.memories;
      break;
    case "artifact.created":
      n.artifacts = [...n.artifacts, e.artifact];
      break;
    case "approval.required":
      n.approvals = [...n.approvals, { id: e.approvalId, kind: e.kind, summary: e.summary, details: e.details }];
      break;
    case "approval.resolved":
      n.approvals = n.approvals.map((a) => (a.id === e.approvalId ? { ...a, decision: e.decision } : a));
      break;
    case "budget.warning":
      n.notices = [...n.notices, `${e.message}（預估 $${e.estimatedUsd.toFixed(4)}，上限 $${e.limitUsd.toFixed(4)}）`];
      break;
    case "localization.applied":
      n.localization = { method: e.method, changedChars: (n.localization?.changedChars ?? 0) + e.changedChars };
      break;
    case "response.delta":
      n.text = s.text + e.text;
      if (Object.keys(n.queue).length) n.queue = {};
      break;
    case "request.cancelled":
      n.status = "cancelled";
      n.cancelled = true;
      break;
    case "response.completed":
      n.status = "complete";
      n.usage = e.usage;
      n.durationMs = e.durationMs;
      n.assistantMessageId = e.assistantMessageId;
      break;
    case "error":
      n.status = "error";
      n.error = e.message;
      break;
  }
  return n;
}
