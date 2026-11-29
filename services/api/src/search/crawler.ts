import type { Db } from "../db/index.js";
import { newId, sleep } from "../lib/util.js";
import { safeFetch } from "../tools/net.js";
import { extractHtml, detectLang } from "./extract.js";
import type { SearchIndex } from "./index.js";
import { groupFor, isAllowed, robotsFromStatus, type Robots } from "./robots.js";

/**
 * Ω Search crawler: a polite, robots.txt-respecting fetcher for public pages.
 *
 * - Every fetch goes through the SSRF-safe fetcher (public addresses only, per-hop checks).
 * - robots.txt is fetched once per host (cached 24 h); Disallow rules, Crawl-delay and the
 *   RFC 9309 error semantics are honoured; pages with meta/X-Robots-Tag noindex are not
 *   indexed and nofollow links are not followed.
 * - At most one request per host per max(crawl-delay, 1 s); one crawl job runs at a time.
 * - Static HTML, plain text and PDF only: no JavaScript rendering, no logins, no paywalls,
 *   no CAPTCHA solving.
 */
export interface CrawlRequest {
  seeds: string[];
  maxPages: number;
  maxDepth: number;
  sameHost: boolean;
}

interface LogLine {
  t: string;
  url: string;
  status: "indexed" | "updated" | "duplicate" | "robots_disallowed" | "noindex" | "skipped" | "failed";
  detail?: string;
}

const ROBOTS_TTL_MS = 24 * 3600_000;

export class Crawler {
  private robotsCache = new Map<string, { at: number; robots: Robots }>();
  private lastFetch = new Map<string, number>();
  private queue: string[] = [];
  private running: string | null = null;
  private cancelled = new Set<string>();

  constructor(
    private db: Db,
    private index: SearchIndex,
    private opts: { userAgent: string; maxPagesPerJob: number; fetcher?: typeof safeFetch },
  ) {}

  /** Product token used for robots.txt group matching. */
  get token(): string {
    return this.opts.userAgent.split("/")[0]!.toLowerCase();
  }

  private get fetch() {
    return this.opts.fetcher ?? safeFetch;
  }

  async enqueue(userId: string, req: CrawlRequest): Promise<string> {
    const seeds = [...new Set(req.seeds.map((s) => s.trim()).filter(Boolean))].slice(0, 20);
    for (const s of seeds) {
      const u = new URL(s);
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`只接受 http/https 網址：${s}`);
    }
    const id = newId("crawl");
    await this.db.query(`INSERT INTO crawl_jobs (id, user_id, seeds, status, max_pages, max_depth, same_host) VALUES ($1,$2,$3,'queued',$4,$5,$6)`, [
      id,
      userId,
      JSON.stringify(seeds),
      Math.min(Math.max(1, req.maxPages), this.opts.maxPagesPerJob),
      Math.min(Math.max(0, req.maxDepth), 5),
      req.sameHost,
    ]);
    this.queue.push(id);
    void this.pump();
    return id;
  }

  cancel(id: string) {
    this.cancelled.add(id);
  }

  /** Run queued jobs one at a time (shared politeness budget across users). */
  private async pump() {
    if (this.running) return;
    const id = this.queue.shift();
    if (!id) return;
    this.running = id;
    try {
      await this.run(id);
    } catch (e) {
      await this.db.query(`UPDATE crawl_jobs SET status='failed', completed_at=now(), log = log || $2::jsonb WHERE id=$1`, [id, JSON.stringify([{ t: new Date().toISOString(), url: "", status: "failed", detail: (e as Error).message }])]);
    } finally {
      this.running = null;
      void this.pump();
    }
  }

  async robotsFor(origin: string): Promise<Robots> {
    const cached = this.robotsCache.get(origin);
    if (cached && Date.now() - cached.at < ROBOTS_TTL_MS) return cached.robots;
    let robots: Robots;
    let status = 0;
    let body = "";
    try {
      const r = await this.fetch(`${origin}/robots.txt`, { maxBytes: 500_000, timeoutMs: 10_000, headers: { "user-agent": this.opts.userAgent, accept: "text/plain,*/*" } });
      status = r.status;
      body = r.body;
      robots = robotsFromStatus(r.status, r.body);
    } catch {
      robots = { groups: [], sitemaps: [], fetchPolicy: "disallow_all" }; // unreachable → do not crawl
    }
    this.robotsCache.set(origin, { at: Date.now(), robots });
    const host = new URL(origin).hostname;
    const delay = Math.max(1000, Math.round((groupFor(robots, this.token).crawlDelaySec ?? 1) * 1000));
    await this.db.query(
      `INSERT INTO search_sites (host, robots_txt, robots_status, robots_fetched_at, crawl_delay_ms) VALUES ($1,$2,$3,now(),$4)
       ON CONFLICT (host) DO UPDATE SET robots_txt=$2, robots_status=$3, robots_fetched_at=now(), crawl_delay_ms=$4`,
      [host, body.slice(0, 100_000), status, Math.min(delay, 60_000)],
    );
    return robots;
  }

  private async polite(host: string, robots: Robots) {
    const delay = Math.min(60_000, Math.max(1000, Math.round((groupFor(robots, this.token).crawlDelaySec ?? 1) * 1000)));
    const wait = (this.lastFetch.get(host) ?? 0) + delay - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastFetch.set(host, Date.now());
  }

  private async sitemapUrls(robots: Robots, origin: string, limit: number): Promise<string[]> {
    const out: string[] = [];
    for (const sm of robots.sitemaps.slice(0, 3)) {
      try {
        if (new URL(sm).origin !== origin) continue;
        const r = await this.fetch(sm, { maxBytes: 5_000_000, timeoutMs: 15_000, headers: { "user-agent": this.opts.userAgent } });
        if (r.status !== 200) continue;
        for (const m of r.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
          if (out.length >= limit) break;
          if (!/\.xml(\.gz)?$/i.test(m[1]!)) out.push(m[1]!);
        }
      } catch {
        /* ignore sitemap errors */
      }
    }
    return out;
  }

  async run(id: string) {
    const job = (await this.db.query<{ seeds: string[]; max_pages: number; max_depth: number; same_host: boolean }>(`SELECT seeds, max_pages, max_depth, same_host FROM crawl_jobs WHERE id=$1`, [id])).rows[0];
    if (!job) return;
    await this.db.query(`UPDATE crawl_jobs SET status='running' WHERE id=$1`, [id]);
    const seeds = job.seeds.map((s) => new URL(s));
    const allowedHosts = new Set(seeds.map((s) => s.hostname));
    const frontier: { url: string; depth: number }[] = seeds.map((s) => ({ url: s.toString(), depth: 0 }));
    const seen = new Set(frontier.map((f) => f.url));
    const log: LogLine[] = [];
    let indexed = 0;
    let robotsSkipped = 0;
    let failed = 0;
    const flush = async (final?: string) => {
      await this.db.query(
        `UPDATE crawl_jobs SET pages_indexed=$2, pages_skipped_robots=$3, pages_failed=$4, log=$5 ${final ? ", status=$6, completed_at=now()" : ""} WHERE id=$1`,
        final ? [id, indexed, robotsSkipped, failed, JSON.stringify(log.slice(-300)), final] : [id, indexed, robotsSkipped, failed, JSON.stringify(log.slice(-300))],
      );
    };
    // Seed sitemaps (only for seeds pointing at a site root).
    for (const s of seeds) {
      if (s.pathname !== "/" && s.pathname !== "") continue;
      const robots = await this.robotsFor(s.origin);
      for (const u of await this.sitemapUrls(robots, s.origin, job.max_pages)) {
        if (!seen.has(u)) {
          seen.add(u);
          frontier.push({ url: u, depth: 1 });
        }
      }
    }
    while (frontier.length && indexed < job.max_pages) {
      if (this.cancelled.has(id)) {
        this.cancelled.delete(id);
        await flush("cancelled");
        return;
      }
      const { url, depth } = frontier.shift()!;
      const u = new URL(url);
      const add = (l: Omit<LogLine, "t">) => log.push({ t: new Date().toISOString(), ...l });
      try {
        const robots = await this.robotsFor(u.origin);
        if (!isAllowed(robots, this.token, url)) {
          robotsSkipped++;
          add({ url, status: "robots_disallowed" });
          continue;
        }
        await this.polite(u.hostname, robots);
        const r = await this.fetch(url, { maxBytes: 4_000_000, timeoutMs: 20_000, headers: { "user-agent": this.opts.userAgent, accept: "text/html,application/xhtml+xml,application/pdf,text/plain;q=0.8" } });
        if (r.status !== 200) {
          failed++;
          add({ url, status: "failed", detail: `HTTP ${r.status}` });
          continue;
        }
        const xRobots = (r.headers?.get?.("x-robots-tag") ?? "").toLowerCase();
        const ct = r.contentType.toLowerCase();
        let page: { title: string; description: string | null; text: string; lang: string | null; publishedAt: Date | null; canonical: string | null; noindex: boolean; nofollow: boolean; links: { url: string; anchor: string }[] };
        let filetype = "html";
        if (ct.includes("pdf")) {
          filetype = "pdf";
          const { extractText, getDocumentProxy } = await import("unpdf");
          const pdf = await getDocumentProxy(new Uint8Array(r.bytes));
          const { text } = await extractText(pdf, { mergePages: true });
          const t = Array.isArray(text) ? text.join("\n") : text;
          page = { title: decodeURIComponent(u.pathname.split("/").pop() || url), description: null, text: t, lang: detectLang(t), publishedAt: null, canonical: null, noindex: false, nofollow: true, links: [] };
        } else if (ct.includes("text/plain")) {
          filetype = "txt";
          page = { title: decodeURIComponent(u.pathname.split("/").pop() || url), description: null, text: r.body, lang: detectLang(r.body), publishedAt: null, canonical: null, noindex: false, nofollow: true, links: [] };
        } else if (ct.includes("html")) {
          page = extractHtml(r.body, r.url);
        } else {
          add({ url, status: "skipped", detail: `unsupported content-type ${ct || "unknown"}` });
          continue;
        }
        if (xRobots.includes("noindex") || xRobots.includes("none")) page.noindex = true;
        if (xRobots.includes("nofollow") || xRobots.includes("none")) page.nofollow = true;
        const finalUrl = page.canonical && new URL(page.canonical).hostname === u.hostname ? page.canonical : r.url;
        if (page.noindex) add({ url, status: "noindex" });
        else if (page.text.trim().length < 80) add({ url, status: "skipped", detail: "too little text (JavaScript-rendered pages are not supported)" });
        else {
          const res = await this.index.upsert({ url: finalUrl, title: page.title, description: page.description, text: page.text, lang: page.lang, filetype, publishedAt: page.publishedAt, canonical: page.canonical, source: "crawler", links: page.links });
          if (res.status === "duplicate") add({ url, status: "duplicate", detail: res.duplicateOf });
          else {
            indexed++;
            add({ url: finalUrl, status: res.status });
          }
        }
        if (!page.nofollow && depth < job.max_depth) {
          for (const l of page.links) {
            const lu = new URL(l.url);
            if (job.same_host && !allowedHosts.has(lu.hostname)) continue;
            if (/\.(png|jpe?g|gif|webp|svg|ico|css|js|zip|gz|tar|mp4|mp3|woff2?)$/i.test(lu.pathname)) continue;
            if (!seen.has(l.url) && seen.size < job.max_pages * 20) {
              seen.add(l.url);
              frontier.push({ url: l.url, depth: depth + 1 });
            }
          }
        }
      } catch (e) {
        failed++;
        add({ url, status: "failed", detail: (e as Error).message.slice(0, 200) });
      }
      if (log.length % 5 === 0) await flush();
    }
    await this.index.refreshInlinks();
    await flush("completed");
  }
}
