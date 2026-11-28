import { UserSettings } from "@synthesis/schemas";
import type { Db } from "../db/index.js";

function deepMerge<T>(base: T, patch: unknown): T {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return (patch === undefined ? base : patch) as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    const cur = out[k];
    out[k] = cur && typeof cur === "object" && !Array.isArray(cur) && v && typeof v === "object" && !Array.isArray(v) ? deepMerge(cur, v) : v;
  }
  return out as T;
}

export class SettingsStore {
  constructor(private db: Db) {}

  async get(userId: string): Promise<UserSettings> {
    const r = await this.db.query<{ settings: unknown }>(`SELECT settings FROM user_settings WHERE user_id=$1`, [userId]);
    const parsed = UserSettings.safeParse(r.rows[0]?.settings ?? {});
    return parsed.success ? parsed.data : UserSettings.parse({});
  }

  async patch(userId: string, patch: unknown): Promise<UserSettings> {
    const next = UserSettings.parse(deepMerge(await this.get(userId), patch));
    await this.db.query(
      `INSERT INTO user_settings (user_id, settings) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET settings=$2, updated_at=now()`,
      [userId, JSON.stringify(next)],
    );
    return next;
  }

  /** Spend billed to the user (their own keys). Local and sponsored usage never counts. */
  async spend(userId: string): Promise<{ todayUsd: number; monthUsd: number }> {
    const r = await this.db.query<{ today: number | null; month: number | null }>(
      `SELECT sum(cost_usd) FILTER (WHERE created_at >= date_trunc('day', now())) AS today,
              sum(cost_usd) FILTER (WHERE created_at >= date_trunc('month', now())) AS month
       FROM model_invocations WHERE user_id=$1 AND (billing_source = 'user_key' OR billing_source IS NULL AND provider_id <> 'local')`,
      [userId],
    );
    return { todayUsd: Number(r.rows[0]?.today ?? 0), monthUsd: Number(r.rows[0]?.month ?? 0) };
  }
}
