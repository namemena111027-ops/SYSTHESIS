import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp, type App } from "../src/app.js";
import { isAllowed, parseRobots, robotsFromStatus, groupFor } from "../src/search/robots.js";
import { parseQuery } from "../src/search/query.js";
import { extractHtml } from "../src/search/extract.js";
import { Crawler } from "../src/search/crawler.js";
import { evaluateSearch, metricsFor } from "../src/search/evaluate.js";

let app: App;
beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.SYNTHESIS_DATA_DIR = mkdtempSync(path.join(tmpdir(), "synthesis-search-"));
  app = await createApp(loadConfig({ pgliteDir: "memory://", webDist: null }));
});
afterAll(async () => {
  await app.db.close();
});

describe("robots.txt (RFC 9309)", () => {
  const robots = parseRobots(`
User-agent: *
Disallow: /private/
Allow: /private/public-page
Disallow: /*.pdf$

User-agent: SynthesisOmegaBot
User-agent: OtherBot
Disallow: /no-omega/
Crawl-delay: 3

Sitemap: https://example.com/sitemap.xml`);
  it("uses the most specific group and its crawl-delay", () => {
    expect(isAllowed(robots, "synthesisomegabot", "https://example.com/no-omega/x")).toBe(false);
    // Our specific group replaces "*": /private/ is not disallowed for us.
    expect(isAllowed(robots, "synthesisomegabot", "https://example.com/private/x")).toBe(true);
    expect(groupFor(robots, "synthesisomegabot").crawlDelaySec).toBe(3);
    expect(robots.sitemaps).toEqual(["https://example.com/sitemap.xml"]);
  });
  it("applies longest-match with Allow winning ties, wildcards and $ anchors", () => {
    expect(isAllowed(robots, "somebot", "https://example.com/private/x")).toBe(false);
    expect(isAllowed(robots, "somebot", "https://example.com/private/public-page")).toBe(true);
    expect(isAllowed(robots, "somebot", "https://example.com/a/b.pdf")).toBe(false);
    expect(isAllowed(robots, "somebot", "https://example.com/a/b.pdf?x=1")).toBe(true);
  });
  it("follows RFC error semantics for robots.txt fetch status", () => {
    expect(isAllowed(robotsFromStatus(404, ""), "x", "https://e.com/anything")).toBe(true);
    expect(isAllowed(robotsFromStatus(503, ""), "x", "https://e.com/anything")).toBe(false);
    expect(isAllowed(robotsFromStatus(429, ""), "x", "https://e.com/anything")).toBe(false);
  });
});

describe("query operators", () => {
  it("parses phrases, exclusions and field operators", () => {
    const q = parseQuery(`"slow start" tcp -udp -"head of line" site:example.com -site:spam.com filetype:pdf intitle:congestion inurl:net after:2024-01-01 lang:en`);
    expect(q.phrases).toEqual(["slow start"]);
    expect(q.terms).toEqual(["tcp"]);
    expect(q.excludeTerms).toEqual(["udp"]);
    expect(q.excludePhrases).toEqual(["head of line"]);
    expect(q.sites).toEqual(["example.com"]);
    expect(q.excludeSites).toEqual(["spam.com"]);
    expect(q.filetype).toBe("pdf");
    expect(q.intitle).toEqual(["congestion"]);
    expect(q.inurl).toEqual(["net"]);
    expect(q.after?.toISOString().slice(0, 10)).toBe("2024-01-01");
    expect(q.lang).toBe("en");
  });
});

describe("HTML extraction", () => {
  it("reads title, description, lang, canonical, robots meta, dates and links", () => {
    const p = extractHtml(
      `<html lang="zh-TW"><head><title>標題 &amp; 測試</title><meta name="description" content="摘要"><meta name="robots" content="noindex, nofollow">
       <link rel="canonical" href="/canonical"><meta property="article:published_time" content="2025-05-01T00:00:00Z"></head>
       <body><nav>menu</nav><main><p>主要內容</p><a href="/a#frag">A</a><a rel="nofollow" href="/b">B</a><a href="javascript:x()">J</a></main></body></html>`,
      "https://example.com/page",
    );
    expect(p.title).toBe("標題 & 測試");
    expect(p.description).toBe("摘要");
    expect(p.lang).toBe("zh-tw");
    expect(p.canonical).toBe("https://example.com/canonical");
    expect(p.noindex && p.nofollow).toBe(true);
    expect(p.publishedAt?.toISOString().slice(0, 10)).toBe("2025-05-01");
    expect(p.text).toContain("主要內容");
    expect(p.text).not.toContain("menu");
    expect(p.links.map((l) => l.url)).toEqual(["https://example.com/a"]);
  });
});

describe("ranking on the labelled fixture", () => {
  it("BM25 ranks keyword-trap queries correctly and metrics are computed", async () => {
    const r = await evaluateSearch(app.db, app.search, path.resolve(__dirname, "../../../evaluations/search"), null);
    const bm25 = r.modes.find((m) => m.mode === "bm25")!;
    expect(r.documents).toBe(32);
    const snake = bm25.queries.find((q) => q.query === "Python snake habitat")!;
    expect(snake.ranked[0]).toBe("python-snake-en");
    const java = bm25.queries.find((q) => q.query.startsWith("Java programming"))!;
    expect(java.ranked[0]).toBe("java-lang-en");
    const phrase = bm25.queries.find((q) => q.query.includes('"slow start"'))!;
    expect(phrase.ranked).not.toContain("udp-en");
    expect(bm25.ndcg10).toBeGreaterThan(0.5);
    expect(metricsFor(["a", "b"], { b: 3 })).toMatchObject({ rr10: 0.5, recall10: 1 });
  });

  it("applies site:/intitle: filters and returns highlighted snippets", async () => {
    const res = await app.search.search("黑洞 intitle:黑洞", { collection: "eval:fixture", mode: "bm25" });
    expect(res.results[0]?.url).toBe("https://fixture.example/zh/physics/heidong");
    expect(res.results[0]!.highlights.length).toBeGreaterThan(0);
    const none = await app.search.search("黑洞 site:other.example", { collection: "eval:fixture", mode: "bm25" });
    expect(none.total).toBe(0);
  });
});

describe("crawler", () => {
  it("respects robots.txt, noindex, nofollow and dedupes, at most one request per host per second", async () => {
    const pages: Record<string, { status: number; type: string; body: string }> = {
      "https://site.test/robots.txt": { status: 200, type: "text/plain", body: "User-agent: *\nDisallow: /secret\n" },
      "https://site.test/": { status: 200, type: "text/html", body: `<title>Home</title><main>${"Welcome to the test site about volcanoes and geology. ".repeat(4)}<a href="/a">a</a><a href="/secret/x">s</a><a href="/hidden">h</a><a href="/copy">c</a><a href="https://other.test/x">o</a></main>` },
      "https://site.test/a": { status: 200, type: "text/html", body: `<title>Page A</title><main>${"Basalt and andesite lava flows form different volcano shapes. ".repeat(4)}</main>` },
      "https://site.test/hidden": { status: 200, type: "text/html", body: `<title>Hidden</title><meta name="robots" content="noindex"><main>${"This page asks not to be indexed at all, please. ".repeat(4)}</main>` },
      "https://site.test/copy": { status: 200, type: "text/html", body: `<title>Copy</title><main>${"Basalt and andesite lava flows form different volcano shapes. ".repeat(4)}</main>` },
    };
    const fetched: { url: string; at: number }[] = [];
    const fetcher = (async (url: string) => {
      fetched.push({ url, at: Date.now() });
      const p = pages[url] ?? { status: 404, type: "text/html", body: "" };
      return { status: p.status, url, contentType: p.type, body: p.body, bytes: Buffer.from(p.body), truncated: false, headers: new Headers() };
    }) as never;
    const crawler = new Crawler(app.db, app.search, { userAgent: "SynthesisOmegaBot/0.1", maxPagesPerJob: 20, fetcher });
    const user = await app.db.query<{ id: string }>(`INSERT INTO users (id, email, password_hash, display_name) VALUES ('u_crawl','c@example.com','x','C') RETURNING id`);
    const id = await crawler.enqueue(user.rows[0]!.id, { seeds: ["https://site.test/"], maxPages: 10, maxDepth: 2, sameHost: true });
    for (let i = 0; i < 100; i++) {
      const s = (await app.db.query<{ status: string }>(`SELECT status FROM crawl_jobs WHERE id=$1`, [id])).rows[0]!.status;
      if (s !== "queued" && s !== "running") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const job = (await app.db.query<{ status: string; pages_indexed: number; pages_skipped_robots: number; log: { url: string; status: string }[] }>(`SELECT * FROM crawl_jobs WHERE id=$1`, [id])).rows[0]!;
    expect(job.status).toBe("completed");
    expect(fetched.map((f) => f.url)).not.toContain("https://site.test/secret/x");
    expect(fetched.map((f) => f.url)).not.toContain("https://other.test/x");
    expect(job.pages_skipped_robots).toBe(1);
    const statuses = Object.fromEntries(job.log.map((l) => [l.url, l.status]));
    expect(statuses["https://site.test/hidden"]).toBe("noindex");
    expect(statuses["https://site.test/copy"]).toBe("duplicate");
    expect(job.pages_indexed).toBe(2);
    const pageFetches = fetched.filter((f) => !f.url.endsWith("robots.txt"));
    for (let i = 1; i < pageFetches.length; i++) expect(pageFetches[i]!.at - pageFetches[i - 1]!.at).toBeGreaterThanOrEqual(990);
    const res = await app.search.search("andesite lava", { mode: "bm25" });
    expect(res.results[0]?.url).toBe("https://site.test/a");
  }, 30_000);
});
