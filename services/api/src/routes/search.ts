import type { FastifyInstance } from "fastify";
import path from "node:path";
import { z } from "zod";
import type { App } from "../app.js";
import { requireUser } from "../server.js";
import { HttpError } from "../lib/util.js";
import { evaluateSearch } from "../search/evaluate.js";

/** Ω Search HTTP API: query, index statistics, crawl jobs and relevance evaluation. */
export function searchRoutes(f: FastifyInstance, app: App) {
  f.get("/api/search", async (req) => {
    requireUser(req);
    const q = z
      .object({
        q: z.string().trim().min(1).max(500),
        view: z.enum(["classic", "compare", "primary"]).default("classic"),
        mode: z.enum(["hybrid", "bm25", "vector"]).default("hybrid"),
        page: z.coerce.number().int().min(1).max(50).default(1),
        // The public labelled evaluation corpus can be queried for inspection.
        collection: z.enum(["web", "eval:fixture"]).default("web"),
      })
      .parse(req.query);
    return app.search.search(q.q, { view: q.view, mode: q.mode, limit: 10, offset: (q.page - 1) * 10, collection: q.collection, record: q.collection === "web" });
  });

  f.get("/api/search/stats", async (req) => {
    requireUser(req);
    return app.search.stats("web");
  });

  f.post("/api/search/crawl", async (req) => {
    const u = requireUser(req);
    const b = z
      .object({
        seeds: z.array(z.string().trim().url().max(500)).min(1).max(20),
        maxPages: z.number().int().min(1).max(1000).default(30),
        maxDepth: z.number().int().min(0).max(5).default(1),
        sameHost: z.boolean().default(true),
      })
      .parse(req.body);
    // One active job per user keeps the shared crawler fair.
    const active = await app.db.query<{ n: string }>(`SELECT count(*) AS n FROM crawl_jobs WHERE user_id=$1 AND status IN ('queued','running')`, [u.id]);
    if (Number(active.rows[0]!.n) > 0) throw new HttpError(429, "你已有一個進行中的爬取工作；完成或取消後才能再建立（共享爬蟲以公平排程，不是付費限制）");
    const id = await app.crawler.enqueue(u.id, b);
    await app.auth.audit(u.id, "search.crawl", id, { seeds: b.seeds, maxPages: b.maxPages }, req.ip);
    return { id };
  });

  f.get("/api/search/crawl", async (req) => {
    const u = requireUser(req);
    const r = await app.db.query(
      `SELECT id, seeds, status, max_pages AS "maxPages", max_depth AS "maxDepth", pages_indexed AS "pagesIndexed", pages_skipped_robots AS "pagesSkippedRobots", pages_failed AS "pagesFailed", created_at AS "createdAt", completed_at AS "completedAt"
       FROM crawl_jobs WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20`,
      [u.id],
    );
    return r.rows;
  });

  f.get("/api/search/crawl/:id", async (req) => {
    const u = requireUser(req);
    const r = await app.db.query(`SELECT * FROM crawl_jobs WHERE id=$1 AND user_id=$2`, [(req.params as { id: string }).id, u.id]);
    if (!r.rows[0]) throw new HttpError(404, "找不到爬取工作");
    return r.rows[0];
  });

  f.post("/api/search/crawl/:id/cancel", async (req) => {
    const u = requireUser(req);
    const { id } = req.params as { id: string };
    const r = await app.db.query(`SELECT id FROM crawl_jobs WHERE id=$1 AND user_id=$2 AND status IN ('queued','running')`, [id, u.id]);
    if (!r.rows[0]) throw new HttpError(404, "沒有可取消的工作");
    app.crawler.cancel(id);
    await app.db.query(`UPDATE crawl_jobs SET status='cancelled', completed_at=now() WHERE id=$1 AND status='queued'`, [id]);
    return { ok: true };
  });

  f.post("/api/search/evaluate", async (req) => {
    const u = requireUser(req);
    return evaluateSearch(app.db, app.search, path.join(app.config.evalDatasetsDir, "..", "search"), u.id);
  });

  f.get("/api/search/evaluations", async (req) => {
    requireUser(req);
    const r = await app.db.query(`SELECT id, corpus, queries, documents, results, created_at AS "createdAt" FROM search_evaluations ORDER BY created_at DESC LIMIT 5`);
    return r.rows;
  });
}
