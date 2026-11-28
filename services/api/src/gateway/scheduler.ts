/**
 * Fair resource scheduler (Ω brief: "no platform message quotas — fair-queue resource
 * scheduling instead").
 *
 * Shared, capacity-bound resources (the local inference server, each sponsored provider
 * pool) have a fixed number of concurrent slots. Waiting requests are served round-robin
 * across users and FIFO within a user, so one heavy user cannot starve others, and no one
 * is ever told "you've used up your messages". Waiters see their real queue position.
 * Cancelling a request removes it from the queue immediately.
 */

interface Waiter {
  userId: string;
  grant: () => void;
  onPosition?: (position: number) => void;
}

class Pool {
  active = 0;
  /** Running jobs per user: the next slot goes to the waiting user with the fewest. */
  activeByUser = new Map<string, number>();
  /** Last time each user was granted a slot (least-recently-served wins ties). */
  lastServed = new Map<string, number>();
  private tick = 0;
  served(userId: string) {
    this.lastServed.set(userId, ++this.tick);
  }
  private queues = new Map<string, Waiter[]>();
  /** Round-robin order of users with waiters. */
  private order: string[] = [];
  private cursor = 0;
  constructor(public capacity: number) {}

  get waiting(): number {
    let n = 0;
    for (const q of this.queues.values()) n += q.length;
    return n;
  }

  enqueue(w: Waiter) {
    if (!this.queues.has(w.userId)) {
      this.queues.set(w.userId, []);
      this.order.push(w.userId);
    }
    this.queues.get(w.userId)!.push(w);
    this.notifyPositions();
  }

  remove(w: Waiter): boolean {
    const q = this.queues.get(w.userId);
    const i = q?.indexOf(w) ?? -1;
    if (!q || i < 0) return false;
    q.splice(i, 1);
    if (!q.length) this.dropUser(w.userId);
    this.notifyPositions();
    return true;
  }

  private dropUser(userId: string) {
    this.queues.delete(userId);
    const i = this.order.indexOf(userId);
    if (i >= 0) {
      this.order.splice(i, 1);
      if (i < this.cursor) this.cursor--;
    }
    if (this.cursor >= this.order.length) this.cursor = 0;
  }

  /** Next waiter: the waiting user with the fewest running jobs, then the least recently served. */
  next(): Waiter | undefined {
    if (!this.order.length) return undefined;
    const key = (u: string) => [this.activeByUser.get(u) ?? 0, this.lastServed.get(u) ?? 0] as const;
    let best = this.cursor % this.order.length;
    for (let k = 0; k < this.order.length; k++) {
      const i = (this.cursor + k) % this.order.length;
      const [a1, s1] = key(this.order[i]!);
      const [a2, s2] = key(this.order[best]!);
      if (a1 < a2 || (a1 === a2 && s1 < s2)) best = i;
    }
    this.cursor = best;
    const userId = this.order[best]!;
    const q = this.queues.get(userId)!;
    const w = q.shift()!;
    if (!q.length) this.dropUser(userId);
    else this.cursor = (this.cursor + 1) % this.order.length;
    return w;
  }

  /** Simulate the round-robin to compute each waiter's 1-based position. */
  positions(): Map<Waiter, number> {
    const copy = new Map([...this.queues].map(([u, q]) => [u, [...q]]));
    const order = [...this.order];
    let cursor = this.cursor;
    const pos = new Map<Waiter, number>();
    let p = 1;
    while (order.length) {
      cursor %= order.length;
      const u = order[cursor]!;
      const q = copy.get(u)!;
      pos.set(q.shift()!, p++);
      if (!q.length) order.splice(cursor, 1);
      else cursor++;
    }
    return pos;
  }

  notifyPositions() {
    for (const [w, p] of this.positions()) w.onPosition?.(p);
  }
}

export interface PoolStats {
  pool: string;
  capacity: number;
  active: number;
  waiting: number;
}

export class FairScheduler {
  private pools = new Map<string, Pool>();

  configure(pool: string, capacity: number) {
    const p = this.pools.get(pool);
    if (p) p.capacity = capacity;
    else this.pools.set(pool, new Pool(capacity));
  }

  stats(): PoolStats[] {
    return [...this.pools].map(([pool, p]) => ({ pool, capacity: p.capacity, active: p.active, waiting: p.waiting }));
  }

  statsFor(pool: string): PoolStats | null {
    const p = this.pools.get(pool);
    return p ? { pool, capacity: p.capacity, active: p.active, waiting: p.waiting } : null;
  }

  /**
   * Wait for a slot. Resolves to a release function (call exactly once). Rejects with an
   * AbortError if the signal fires while queued.
   */
  async acquire(pool: string, userId: string, opts: { signal?: AbortSignal; onPosition?: (position: number) => void } = {}): Promise<() => void> {
    const p = this.pools.get(pool);
    if (!p) return () => undefined; // unmanaged pool: no limit
    const inc = (u: string) => {
      p.served(u);
      p.active++;
      p.activeByUser.set(u, (p.activeByUser.get(u) ?? 0) + 1);
    };
    const release = (u: string) => () => {
      p.active--;
      const left = (p.activeByUser.get(u) ?? 1) - 1;
      if (left > 0) p.activeByUser.set(u, left);
      else p.activeByUser.delete(u);
      const n = p.next();
      if (n) {
        inc(n.userId);
        n.grant();
        p.notifyPositions();
      }
    };
    if (p.active < p.capacity && p.waiting === 0) {
      inc(userId);
      return once(release(userId));
    }
    if (opts.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return new Promise<() => void>((resolve, reject) => {
      const w: Waiter = {
        userId,
        onPosition: opts.onPosition,
        grant: () => {
          opts.signal?.removeEventListener("abort", onAbort);
          resolve(once(release(userId)));
        },
      };
      const onAbort = () => {
        if (p.remove(w)) reject(new DOMException("aborted", "AbortError"));
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      p.enqueue(w);
    });
  }
}

function once(fn: () => void): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    fn();
  };
}
