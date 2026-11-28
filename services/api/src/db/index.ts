import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface QueryResult<T> {
  rows: T[];
}

/**
 * Minimal database abstraction over PostgreSQL. Two drivers:
 *  - `pg` for a real PostgreSQL server (production; requires the pgvector extension)
 *  - PGlite (Postgres compiled to WASM, in-process) for zero-setup development and tests
 * Both speak the same SQL, so the application has a single code path.
 */
export interface Db {
  readonly driver: "pg" | "pglite";
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  /** Run a multi-statement script without parameters (migrations). */
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function openDb(opts: { databaseUrl: string | null; pgliteDir: string }): Promise<Db> {
  if (opts.databaseUrl) return openPg(opts.databaseUrl);
  return openPglite(opts.pgliteDir);
}

async function openPglite(dir: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { vector } = await import("@electric-sql/pglite-pgvector");
  const pg = await PGlite.create({ dataDir: dir === "memory://" ? undefined : dir, extensions: { vector } });
  const wrap = (q: { query: (s: string, p?: unknown[]) => Promise<{ rows: unknown[] }>; exec: (s: string) => Promise<unknown> }): Omit<Db, "transaction" | "close" | "driver"> => ({
    async query<T>(sql: string, params?: unknown[]) {
      const r = await q.query(sql, params as unknown[]);
      return { rows: r.rows as T[] };
    },
    async exec(sql: string) {
      await q.exec(sql);
    },
  });
  // PGlite is single-connection: serialise transactions so concurrent requests can't interleave.
  let chain: Promise<unknown> = Promise.resolve();
  const db: Db = {
    driver: "pglite",
    ...wrap(pg),
    async transaction<T>(fn: (tx: Db) => Promise<T>) {
      const run = chain.then(() =>
        pg.transaction(async (tx) => {
          const txDb: Db = { driver: "pglite", ...wrap(tx), transaction: (f) => f(txDb), close: async () => {} };
          return fn(txDb);
        }),
      );
      chain = run.catch(() => undefined);
      return run as Promise<T>;
    },
    async close() {
      await pg.close();
    },
  };
  return db;
}

async function openPg(url: string): Promise<Db> {
  const pgMod = await import("pg");
  const pool = new pgMod.default.Pool({ connectionString: url, max: Number(process.env.PG_POOL_MAX ?? 10) });
  const db: Db = {
    driver: "pg",
    async query<T>(sql: string, params?: unknown[]) {
      const r = await pool.query(sql, params as unknown[]);
      return { rows: r.rows as T[] };
    },
    async exec(sql: string) {
      await pool.query(sql);
    },
    async transaction<T>(fn: (tx: Db) => Promise<T>) {
      const client = await pool.connect();
      const txDb: Db = {
        driver: "pg",
        async query<U>(sql: string, params?: unknown[]) {
          const r = await client.query(sql, params as unknown[]);
          return { rows: r.rows as U[] };
        },
        async exec(sql: string) {
          await client.query(sql);
        },
        transaction: (f) => f(txDb),
        close: async () => {},
      };
      try {
        await client.query("BEGIN");
        const out = await fn(txDb);
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
  return db;
}

const here = path.dirname(fileURLToPath(import.meta.url));

export function migrationsDir(): string {
  // src/db → ../../migrations ; dist → ../migrations
  for (const candidate of [path.resolve(here, "../../migrations"), path.resolve(here, "../migrations"), path.resolve(here, "migrations")]) {
    try {
      readdirSync(candidate);
      return candidate;
    } catch {
      /* try next */
    }
  }
  throw new Error("migrations directory not found");
}

export async function migrate(db: Db, dir = migrationsDir()): Promise<string[]> {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const done = new Set((await db.query<{ name: string }>(`SELECT name FROM schema_migrations`)).rows.map((r) => r.name));
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const applied: string[] = [];
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = readFileSync(path.join(dir, f), "utf8");
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query(`INSERT INTO schema_migrations (name) VALUES ($1)`, [f]);
    });
    applied.push(f);
  }
  return applied;
}
