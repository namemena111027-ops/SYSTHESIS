import type { ProviderErrorKind } from "./types.js";

/**
 * Circuit breaker per (user, provider). Consecutive infrastructure failures open the
 * circuit; while open, the router excludes the provider instead of burning requests
 * (and money) on a failing upstream. After a cool-down one trial request is let
 * through (half-open); success closes the circuit.
 *
 * Auth/quota errors do not trip the breaker — they are configuration problems that
 * the provider status page reports directly.
 */
export class CircuitBreaker {
  private state = new Map<string, { failures: number; openedAt: number | null; trialInFlight: boolean }>();
  constructor(
    private threshold = 3,
    private coolDownMs = 30_000,
    private now: () => number = Date.now,
  ) {}

  private key(userId: string, providerId: string) {
    return `${userId}:${providerId}`;
  }

  status(userId: string, providerId: string): "closed" | "open" | "half_open" {
    const s = this.state.get(this.key(userId, providerId));
    if (!s || s.openedAt === null) return "closed";
    return this.now() - s.openedAt >= this.coolDownMs ? "half_open" : "open";
  }

  /** Whether a request may be sent now. Reserves the single half-open trial slot. */
  allow(userId: string, providerId: string): boolean {
    const st = this.status(userId, providerId);
    if (st === "closed") return true;
    if (st === "open") return false;
    const s = this.state.get(this.key(userId, providerId))!;
    if (s.trialInFlight) return false;
    s.trialInFlight = true;
    return true;
  }

  success(userId: string, providerId: string) {
    this.state.delete(this.key(userId, providerId));
  }

  failure(userId: string, providerId: string, kind: ProviderErrorKind) {
    if (!["server", "network", "timeout", "rate_limit"].includes(kind)) {
      // configuration / request problems: release any half-open trial but don't count
      const s = this.state.get(this.key(userId, providerId));
      if (s) s.trialInFlight = false;
      return;
    }
    const k = this.key(userId, providerId);
    const s = this.state.get(k) ?? { failures: 0, openedAt: null, trialInFlight: false };
    s.failures += 1;
    s.trialInFlight = false;
    if (s.failures >= this.threshold || s.openedAt !== null) s.openedAt = this.now();
    this.state.set(k, s);
  }
}
