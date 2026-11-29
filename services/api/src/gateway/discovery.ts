import type { Db } from "../db/index.js";
import { newId } from "../lib/util.js";
import type { BillingSource } from "@synthesis/schemas";
import { CATALOG } from "./catalog.js";
import type { ModelGateway } from "./gateway.js";
import { PROVIDERS } from "./providers.js";

/**
 * Model Discovery Service (Ω brief §6).
 *
 * Lists each reachable provider's models through its official list endpoint (a free call)
 * and diffs the result against the registry:
 *   - added:   an ID the registry has never seen → stored as a *candidate* (origin
 *              "discovered"). Routing ignores candidates until the Evaluation Lab has
 *              measured them; a newer name alone is never assumed to be better.
 *   - missing: a catalogued model the provider no longer lists for this key (deprecated,
 *              renamed, or not enabled on the account) — reported, never silently routed to.
 * Capabilities of candidates stay unknown until official documentation is read and
 * evaluations run; nothing is inferred from the name.
 */
export interface DiscoveryOutcome {
  providerId: string;
  ok: boolean;
  listed: number;
  added: string[];
  missing: string[];
  error?: string;
}

export class ModelDiscovery {
  private timer: NodeJS.Timeout | null = null;
  constructor(
    private db: Db,
    private gateway: ModelGateway,
  ) {}

  async checkProvider(userId: string, providerId: string): Promise<DiscoveryOutcome> {
    const access = await this.gateway.access(userId, providerId);
    const billing: BillingSource | null = access.billing ?? (access.status === "authorization_required" ? "user_key" : null);
    if (!billing) return { providerId, ok: false, listed: 0, added: [], missing: [], error: access.detail };
    try {
      const client = await this.gateway.clientFor(userId, providerId, billing);
      const models = await client.listModels(AbortSignal.timeout(15_000));
      const listed = new Set(models.map((m) => m.id));
      const known = new Set([
        ...CATALOG.filter((c) => c.providerId === providerId).map((c) => c.modelId),
        ...(await this.db.query<{ model_id: string }>(`SELECT model_id FROM model_registry WHERE provider_id=$1`, [providerId])).rows.map((r) => r.model_id),
      ]);
      const added = models.filter((m) => !known.has(m.id)).map((m) => m.id);
      const missing = CATALOG.filter((c) => c.providerId === providerId && c.kind === "chat" && !listed.has(c.modelId)).map((c) => c.modelId);
      await this.gateway.registry.upsertDiscovered(providerId, models.filter((m) => added.includes(m.id)));
      for (const id of added) await this.event(providerId, id, "added", { via: billing });
      // Record "missing" only when it changes, to keep the log meaningful.
      for (const id of missing) {
        const last = await this.db.query<{ kind: string }>(`SELECT kind FROM model_discovery_events WHERE provider_id=$1 AND model_id=$2 ORDER BY detected_at DESC LIMIT 1`, [providerId, id]);
        if (last.rows[0]?.kind !== "missing") await this.event(providerId, id, "missing", { via: billing });
      }
      for (const id of listed) {
        const last = await this.db.query<{ kind: string }>(`SELECT kind FROM model_discovery_events WHERE provider_id=$1 AND model_id=$2 ORDER BY detected_at DESC LIMIT 1`, [providerId, id]);
        if (last.rows[0]?.kind === "missing") await this.event(providerId, id, "reappeared", { via: billing });
      }
      return { providerId, ok: true, listed: models.length, added, missing };
    } catch (e) {
      return { providerId, ok: false, listed: 0, added: [], missing: [], error: (e as Error).message.slice(0, 300) };
    }
  }

  async runForUser(userId: string): Promise<DiscoveryOutcome[]> {
    const out: DiscoveryOutcome[] = [];
    for (const p of PROVIDERS) {
      if (p.kind === "native_apple" || p.kind === "handoff") continue;
      out.push(await this.checkProvider(userId, p.id));
    }
    return out;
  }

  async recent(limit = 50) {
    const r = await this.db.query<{ id: string; provider_id: string; model_id: string; kind: string; detail: unknown; detected_at: Date }>(
      `SELECT * FROM model_discovery_events ORDER BY detected_at DESC LIMIT $1`,
      [limit],
    );
    return r.rows.map((x) => ({ id: x.id, providerId: x.provider_id, modelId: x.model_id, kind: x.kind, detail: x.detail, detectedAt: x.detected_at.toISOString() }));
  }

  /**
   * Periodic discovery: every interval, list models for each account that has stored
   * credentials (model listing is free on every supported vendor) plus the local endpoint.
   */
  start(everyMs = 24 * 3600_000) {
    if (this.timer) return;
    const tick = async () => {
      const users = await this.db.query<{ user_id: string }>(`SELECT DISTINCT user_id FROM credentials UNION SELECT id FROM (SELECT id FROM users ORDER BY created_at LIMIT 1) u`);
      for (const u of users.rows) await this.runForUser(u.user_id).catch(() => undefined);
    };
    this.timer = setInterval(() => void tick().catch(() => undefined), everyMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async event(providerId: string, modelId: string, kind: string, detail: Record<string, unknown>) {
    await this.db.query(`INSERT INTO model_discovery_events (id, provider_id, model_id, kind, detail) VALUES ($1,$2,$3,$4,$5)`, [newId("disc"), providerId, modelId, kind, JSON.stringify(detail)]);
  }
}
