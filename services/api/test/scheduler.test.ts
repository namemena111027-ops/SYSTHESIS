import { describe, expect, it } from "vitest";
import { FairScheduler } from "../src/gateway/scheduler.js";

describe("FairScheduler", () => {
  it("serves waiting users round-robin, preferring users with fewer running jobs", async () => {
    const s = new FairScheduler();
    s.configure("local", 1);
    const order: string[] = [];
    const r0 = await s.acquire("local", "alice");
    const waits = [
      s.acquire("local", "alice").then((r) => (order.push("alice-2"), r)),
      s.acquire("local", "alice").then((r) => (order.push("alice-3"), r)),
      s.acquire("local", "bob").then((r) => (order.push("bob-1"), r)),
    ];
    expect(s.statsFor("local")).toMatchObject({ active: 1, waiting: 3 });
    r0();
    (await waits[2]!)(); // bob is served first even though he queued last
    (await waits[0]!)();
    (await waits[1]!)();
    expect(order).toEqual(["bob-1", "alice-2", "alice-3"]);
    expect(s.statsFor("local")).toMatchObject({ active: 0, waiting: 0 });
  });

  it("reports live queue positions and leaves the queue on cancellation", async () => {
    const s = new FairScheduler();
    s.configure("p", 1);
    const r = await s.acquire("p", "a");
    const positions: number[] = [];
    const ac = new AbortController();
    const w1 = s.acquire("p", "b", { onPosition: (n) => positions.push(n) });
    const w2 = s.acquire("p", "c", { signal: ac.signal });
    ac.abort();
    await expect(w2).rejects.toThrow();
    expect(s.statsFor("p")?.waiting).toBe(1);
    r();
    (await w1)();
    expect(positions[0]).toBe(1);
  });
});
