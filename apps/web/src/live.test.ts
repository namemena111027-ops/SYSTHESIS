import { describe, expect, it } from "vitest";
import type { StreamEvent } from "@synthesis/schemas";
import { applyEvent, emptyLive } from "./live";
import { fmt, niceTicks } from "./components/Charts";

const ev = (e: Record<string, unknown>) => ({ requestId: "r1", ts: 0, ...e }) as StreamEvent;

describe("live run reducer", () => {
  it("derives UI state only from server events", () => {
    let s = emptyLive();
    s = applyEvent(s, ev({ type: "plan.created", plan: { mode: "council", strategy: "parallel_ensemble", steps: [{ id: "member_1", role: "member", label: "A", dependsOn: [] }, { id: "arbiter", role: "arbiter", label: "仲裁", dependsOn: ["member_1"] }], reasons: [], candidates: [], profile: {}, dataPolicy: {}, budget: {} } }));
    expect(s.steps.map((x) => x.status)).toEqual(["pending", "pending"]);
    s = applyEvent(s, ev({ type: "model.started", stepId: "member_1", providerId: "local", modelId: "m" }));
    s = applyEvent(s, ev({ type: "model.delta", stepId: "member_1", text: "6912" }));
    s = applyEvent(s, ev({ type: "model.completed", stepId: "member_1", providerId: "local", modelId: "m", usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001, estimated: true }, latencyMs: 100, finishReason: "stop" }));
    s = applyEvent(s, ev({ type: "response.delta", text: "20736" }));
    s = applyEvent(s, ev({ type: "model.failed", stepId: "arbiter", providerId: "x", modelId: "y", error: "boom", retryable: false, willFallback: true }));
    expect(s.steps[0]).toMatchObject({ status: "succeeded", output: "6912" });
    expect(s.steps[1]!.status).toBe("running");
    expect(s.notices[0]).toContain("備援");
    expect(s.text).toBe("20736");
    expect(s.usage.outputTokens).toBe(5);
    s = applyEvent(s, ev({ type: "request.cancelled", reason: "x", usageSoFar: s.usage }));
    expect(s.status).toBe("cancelled");
  });
});

describe("chart scales", () => {
  it("produces clean, covering tick values", () => {
    expect(niceTicks(0, 97)).toEqual([0, 20, 40, 60, 80, 100]);
    const t = niceTicks(-3.2, 7.9);
    expect(t[0]).toBeLessThanOrEqual(-3.2);
    expect(t.at(-1)).toBeGreaterThanOrEqual(7.9);
    expect(niceTicks(5, 5).length).toBeGreaterThan(1);
  });
  it("formats compactly only from 10,000 up", () => {
    expect(fmt(1284)).toBe("1,284");
    expect(fmt(12900)).toBe("12.9K");
    expect(fmt(4_200_000, "")).toBe("4.2M");
    expect(fmt(0.5, "%")).toBe("0.5%");
  });
});
