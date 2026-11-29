import type { Db } from "../db/index.js";
import { newId, sha256Hex } from "../lib/util.js";
import { termFreq } from "../core/text.js";
import { toPgVector, type Embedder } from "../memory/embeddings.js";
import { parseQuery, type ParsedQuery } from "./query.js";

/**
 * Ω Search index and ranking.
 *
 * Retrieval: lexical candidates (GIN overlap on tokens) ∪ dense candidates (pgvector
 * cosine on multilingual-e5-small). Ranking: BM25 over stored term frequencies with a
 * title-field bonus, fused with the dense rank by Reciprocal Rank Fusion (k=60). Every
 * result carries its score components, so the ranking is explainable. Position in the
 * list is relevance to the query — never evidence that a page is true.
 */
export type RankMode = "hybrid" | "bm25" | "vector";
export type SearchView = "classic" | "compare" | "primary";

export interface IndexInput {
  url: string;
  title: string;
  description?: string | null;
  text: string;
  lang?: string | null;
  filetype?: string;
  publishedAt?: Date | null;
  canonical?: string | null;
  source?: "crawler" | "fixture" | "submitted";
  collection?: string;
  links?: { url: string; anchor: string }[];
}

export interface SearchResult {
  id: string;
  url: string;
  title: string;
  host: string;
  snippet: string;
  /** [start, end) character ranges in `snippet` that match query terms. */
  highlights: [number, number][];
  filetype: string;
  lang: string | null;
  publishedAt: string | null;
  fetchedAt: string;
  source: string;
  score: number;
  components: { bm25: number | null; bm25Rank: number | null; vectorSim: number | null; vectorRank: number | null; titleMatch: number };
}

export interface SearchResponse {
  query: string;
  parsed: ParsedQuery;
  view: SearchView;
  mode: RankMode;
  total: number;
  results: SearchResult[];
  latencyMs: number;
  index: { documents: number; collection: string };
  notes: string[];
}

const K1 = 1.2;
const B = 0.75;
const RRF_K = 60;

/** Hosts treated as primary/official sources (heuristic, disclosed in the UI). */
const PRIMARY_HOST = /(^|\.)(gov|edu|mil|int)(\.[a-z]{2})?$|(^|\.)ac\.[a-z]{2}$|(^|\.)(gov|edu|org)\.tw$|^(arxiv\.org|doi\.org|www\.rfc-editor\.org|datatracker\.ietf\.org|www\.w3\.org|docs\.python\.org|developer\.mozilla\.org|go\.dev|www\.who\.int)$/i;

function documentTerms(title: string, description: string, text: string): Map<string, number> {
  // Title terms are counted three times (field weighting); body capped for indexing cost.
  const tf = termFreq(`${title}\n${title}\n${title}\n${description}\n${text.slice(0, 60_000)}`);
  return tf;
}

export class SearchIndex {
  constructor(
    private db: Db,
    private embedder: Embedder,
  ) {}

  async upsert(doc: IndexInput): Promise<{ id: string; status: "indexed" | "updated" | "duplicate"; duplicateOf?: string }> {
    const u = new URL(doc.url);
    const collection = doc.collection ?? "web";
    const description = doc.description?.trim() ?? "";
    const normalised = doc.text.replace(/\s+/g, " ").trim();
    const hash = sha256Hex(normalised);
    const dup = await this.db.query<{ id: string; url: string }>(`SELECT id, url FROM search_documents WHERE content_hash=$1 AND collection=$2 AND url<>$3 LIMIT 1`, [hash, collection, doc.url]);
    if (dup.rows[0] && normalised.length > 200) return { id: dup.rows[0].id, status: "duplicate", duplicateOf: dup.rows[0].url };
    const tf = documentTerms(doc.title, description, doc.text);
    const top = [...tf.entries()].sort((a, b) => b[1] - a[1]).slice(0, 800);
    const termFreqs = Object.fromEntries(top);
    const tokens = top.map(([t]) => t);
    const titleTokens = [...termFreq(doc.title).keys()];
    const tokenCount = [...tf.values()].reduce((a, b) => a + b, 0);
    const vec = (await this.embedder.embed([`${doc.title}\n${description}\n${normalised.slice(0, 1500)}`], "passage"))?.[0];
    const existing = await this.db.query<{ id: string }>(`SELECT id FROM search_documents WHERE url=$1`, [doc.url]);
    const id = existing.rows[0]?.id ?? newId("sdoc");
    await this.db.query(
      `INSERT INTO search_documents (id, url, host, path, title, description, content, lang, filetype, published_at, content_hash, tokens, title_tokens, token_count, embedding, source, collection, term_freqs, canonical_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       ON CONFLICT (url) DO UPDATE SET title=$5, description=$6, content=$7, lang=$8, filetype=$9, published_at=$10, content_hash=$11, tokens=$12,
         title_tokens=$13, token_count=$14, embedding=$15, source=$16, collection=$17, term_freqs=$18, canonical_url=$19, fetched_at=now()`,
      [
        id,
        doc.url,
        u.hostname.toLowerCase(),
        u.pathname + u.search,
        doc.title.slice(0, 500),
        description.slice(0, 1000) || null,
        doc.text.slice(0, 200_000),
        doc.lang ?? null,
        doc.filetype ?? "html",
        doc.publishedAt ?? null,
        hash,
        tokens,
        titleTokens,
        tokenCount,
        vec ? toPgVector(vec) : null,
        doc.source ?? "crawler",
        collection,
        JSON.stringify(termFreqs),
        doc.canonical ?? null,
      ],
    );
    if (doc.links?.length) {
      await this.db.query(`DELETE FROM search_links WHERE from_id=$1`, [id]);
      const seen = new Set<string>();
      for (const l of doc.links.slice(0, 300)) {
        if (seen.has(l.url) || l.url === doc.url) continue;
        seen.add(l.url);
        await this.db.query(`INSERT INTO search_links (from_id, to_url, anchor) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [id, l.url, l.anchor || null]);
      }
    }
    return { id, status: existing.rows[0] ? "updated" : "indexed" };
  }

  /** Recompute inlink counts (link-analysis signal shown per result). */
  async refreshInlinks(collection = "web") {
    await this.db.query(
      `UPDATE search_documents d SET inlinks = COALESCE((SELECT count(DISTINCT l.from_id) FROM search_links l JOIN search_documents s ON s.id=l.from_id WHERE l.to_url=d.url AND s.host<>d.host), 0) WHERE d.collection=$1`,
      [collection],
    );
  }

  async stats(collection = "web") {
    const r = await this.db.query<{ n: string; hosts: string; tokens: string | null; newest: Date | null; oldest: Date | null; with_vec: string }>(
      `SELECT count(*) AS n, count(DISTINCT host) AS hosts, sum(token_count) AS tokens, max(fetched_at) AS newest, min(fetched_at) AS oldest, count(embedding) AS with_vec
       FROM search_documents WHERE collection=$1`,
      [collection],
    );
    const byLang = await this.db.query<{ lang: string | null; n: string }>(`SELECT lang, count(*) AS n FROM search_documents WHERE collection=$1 GROUP BY lang ORDER BY 2 DESC`, [collection]);
    const byHost = await this.db.query<{ host: string; n: string }>(`SELECT host, count(*) AS n FROM search_documents WHERE collection=$1 GROUP BY host ORDER BY 2 DESC LIMIT 20`, [collection]);
    const lat = await this.db.query<{ p50: number | null; p95: number | null; n: string }>(
      `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) AS p50, percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95, count(*) AS n FROM search_metrics WHERE created_at > now() - interval '7 days'`,
    );
    const row = r.rows[0]!;
    return {
      collection,
      documents: Number(row.n),
      hosts: Number(row.hosts),
      tokens: Number(row.tokens ?? 0),
      withEmbeddings: Number(row.with_vec),
      newestFetch: row.newest?.toISOString() ?? null,
      oldestFetch: row.oldest?.toISOString() ?? null,
      languages: byLang.rows.map((x) => ({ lang: x.lang ?? "unknown", documents: Number(x.n) })),
      topHosts: byHost.rows.map((x) => ({ host: x.host, documents: Number(x.n) })),
      queryLatencyMs: { p50: lat.rows[0]?.p50 ?? null, p95: lat.rows[0]?.p95 ?? null, queries: Number(lat.rows[0]?.n ?? 0) },
    };
  }

  async search(q: string, opts: { collection?: string; view?: SearchView; mode?: RankMode; limit?: number; offset?: number; record?: boolean } = {}): Promise<SearchResponse> {
    const t0 = Date.now();
    const collection = opts.collection ?? "web";
    const view = opts.view ?? "classic";
    const mode = opts.mode ?? "hybrid";
    const limit = Math.min(50, opts.limit ?? 10);
    const offset = Math.max(0, opts.offset ?? 0);
    const parsed = parseQuery(q);
    const notes: string[] = [];

    // ── operator filters (SQL) ──
    const where: string[] = ["collection = $1", "noindex = false"];
    const params: unknown[] = [collection];
    const p = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    if (parsed.sites.length) where.push(`(${parsed.sites.map((s) => `(host = ${p(s)} OR host LIKE ${p(`%.${s}`)})`).join(" OR ")})`);
    for (const s of parsed.excludeSites) where.push(`NOT (host = ${p(s)} OR host LIKE ${p(`%.${s}`)})`);
    if (parsed.filetype) where.push(`filetype = ${p(parsed.filetype === "htm" ? "html" : parsed.filetype)}`);
    for (const t of parsed.intitle) where.push(`title ILIKE ${p(`%${t}%`)}`);
    for (const t of parsed.inurl) where.push(`url ILIKE ${p(`%${t}%`)}`);
    for (const ph of parsed.phrases) where.push(`(content ILIKE ${p(`%${ph}%`)} OR title ILIKE ${p(`%${ph}%`)})`);
    for (const ph of parsed.excludePhrases) where.push(`NOT (content ILIKE ${p(`%${ph}%`)} OR title ILIKE ${p(`%${ph}%`)})`);
    for (const t of parsed.excludeTerms) where.push(`NOT (content ILIKE ${p(`%${t}%`)} OR title ILIKE ${p(`%${t}%`)})`);
    if (parsed.after) where.push(`COALESCE(published_at, fetched_at) >= ${p(parsed.after)}`);
    if (parsed.before) where.push(`COALESCE(published_at, fetched_at) <= ${p(parsed.before)}`);
    if (parsed.lang) where.push(`lang LIKE ${p(`${parsed.lang}%`)}`);
    if (view === "primary") notes.push("一手來源：只保留政府、學術、標準組織與官方文件網域（依網域規則判斷，不代表內容正確）。");
    const filter = where.join(" AND ");
    const base = [...params];
    const withParam = (v: unknown): [unknown[], string] => [[...base, v], `$${base.length + 1}`];

    const qTerms = [...termFreq(parsed.text).keys()];
    type Row = { id: string; url: string; title: string; host: string; content: string; description: string | null; filetype: string; lang: string | null; published_at: Date | null; fetched_at: Date; source: string; term_freqs: Record<string, number>; token_count: number; title_tokens: string[]; inlinks: number };
    const cols = `id, url, title, host, content, description, filetype, lang, published_at, fetched_at, source, term_freqs, token_count, title_tokens, inlinks`;
    const candidates = new Map<string, Row>();

    // ── lexical candidates + BM25 ──
    const bm25 = new Map<string, number>();
    if (mode !== "vector" && qTerms.length) {
      const [lp, ref] = withParam(qTerms);
      const lex = await this.db.query<Row>(`SELECT ${cols} FROM search_documents WHERE ${filter} AND tokens && ${ref}::text[] LIMIT 1000`, lp);
      for (const r of lex.rows) candidates.set(r.id, r);
      const stats = await this.db.query<{ n: string; avg: number | null }>(`SELECT count(*) AS n, avg(token_count) AS avg FROM search_documents WHERE collection=$1`, [collection]);
      const N = Number(stats.rows[0]!.n);
      const avgdl = Number(stats.rows[0]!.avg ?? 1);
      const df = new Map<string, number>();
      for (const t of qTerms) {
        const d = await this.db.query<{ c: string }>(`SELECT count(*) AS c FROM search_documents WHERE collection=$1 AND tokens @> ARRAY[$2]::text[]`, [collection, t]);
        df.set(t, Number(d.rows[0]!.c));
      }
      for (const r of lex.rows) {
        let s = 0;
        for (const t of qTerms) {
          const f = r.term_freqs[t];
          if (!f) continue;
          const n = df.get(t) ?? 0;
          const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
          s += idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * r.token_count) / Math.max(1, avgdl))));
        }
        bm25.set(r.id, s);
      }
    }

    // ── dense candidates ──
    const vecSim = new Map<string, number>();
    if (mode !== "bm25" && parsed.text.trim()) {
      const qv = (await this.embedder.embed([parsed.text], "query"))?.[0];
      if (qv) {
        const [dp, ref] = withParam(toPgVector(qv));
        const dense = await this.db.query<Row & { sim: number }>(
          `SELECT ${cols}, 1 - (embedding <=> ${ref}::vector) AS sim FROM search_documents WHERE ${filter} AND embedding IS NOT NULL ORDER BY embedding <=> ${ref}::vector LIMIT 100`,
          dp,
        );
        for (const r of dense.rows) {
          candidates.set(r.id, candidates.get(r.id) ?? r);
          vecSim.set(r.id, Number(r.sim));
        }
      } else if (mode === "vector") notes.push("語意向量模型尚未載入，無法進行向量檢索。");
      else notes.push("語意向量模型尚未載入：本次只使用 BM25 詞彙排序。");
    }

    // Operator-only queries (e.g. "site:example.com") list matching documents by recency.
    if (!parsed.text.trim()) {
      const all = await this.db.query<Row>(`SELECT ${cols} FROM search_documents WHERE ${filter} ORDER BY COALESCE(published_at, fetched_at) DESC LIMIT 200`, base);
      for (const r of all.rows) candidates.set(r.id, r);
    }

    // ── fusion ──
    const rankOf = (m: Map<string, number>) => new Map([...m.entries()].sort((a, b) => b[1] - a[1]).map(([id], i) => [id, i + 1]));
    const bmRank = rankOf(bm25);
    const vRank = rankOf(vecSim);
    const scored = [...candidates.values()]
      .filter((r) => view !== "primary" || PRIMARY_HOST.test(r.host))
      .map((r) => {
        const titleMatch = qTerms.length ? qTerms.filter((t) => r.title_tokens.includes(t)).length / qTerms.length : 0;
        const br = bmRank.get(r.id) ?? null;
        const vr = vRank.get(r.id) ?? null;
        let score: number;
        if (!parsed.text.trim()) score = 0;
        else if (mode === "bm25") score = bm25.get(r.id) ?? 0;
        else if (mode === "vector") score = vecSim.get(r.id) ?? 0;
        // Titles are already weighted inside BM25 (3× field weight); an extra title bonus here
        // double-counted them and outweighed rank gaps (found by the fixture evaluation).
        else score = (br ? 1 / (RRF_K + br) : 0) + (vr ? 1 / (RRF_K + vr) : 0);
        return { r, score, titleMatch, br, vr };
      })
      .filter((x) => !parsed.text.trim() || x.score > 0)
      .sort((a, b) => b.score - a.score);

    // Compare Sources: at most two results per host so different sources surface.
    let ordered = scored;
    if (view === "compare") {
      const perHost = new Map<string, number>();
      ordered = scored.filter((x) => {
        const n = perHost.get(x.r.host) ?? 0;
        perHost.set(x.r.host, n + 1);
        return n < 2;
      });
      notes.push("比較來源：每個網域最多兩筆，以呈現不同來源的說法。");
    }

    const page = ordered.slice(offset, offset + limit);
    const results: SearchResult[] = page.map(({ r, score, titleMatch, br, vr }) => {
      const { snippet, highlights } = makeSnippet(r.content || r.description || "", parsed, qTerms);
      return {
        id: r.id,
        url: r.url,
        title: r.title,
        host: r.host,
        snippet,
        highlights,
        filetype: r.filetype,
        lang: r.lang,
        publishedAt: r.published_at?.toISOString() ?? null,
        fetchedAt: r.fetched_at.toISOString(),
        source: r.source,
        score: Math.round(score * 1e6) / 1e6,
        components: { bm25: bm25.has(r.id) ? Math.round(bm25.get(r.id)! * 1000) / 1000 : null, bm25Rank: br, vectorSim: vecSim.has(r.id) ? Math.round(vecSim.get(r.id)! * 1000) / 1000 : null, vectorRank: vr, titleMatch: Math.round(titleMatch * 100) / 100 },
      };
    });
    const latencyMs = Date.now() - t0;
    const docs = await this.db.query<{ n: string }>(`SELECT count(*) AS n FROM search_documents WHERE collection=$1`, [collection]);
    if (opts.record !== false) {
      await this.db.query(`INSERT INTO search_metrics (id, mode, results, latency_ms, operators) VALUES ($1,$2,$3,$4,$5)`, [newId("sq"), `${view}:${mode}`, ordered.length, latencyMs, parsed.operators]);
    }
    return { query: q, parsed, view, mode, total: ordered.length, results, latencyMs, index: { documents: Number(docs.rows[0]!.n), collection }, notes };
  }
}

/** Snippet around the densest window of query matches, with highlight ranges (no HTML). */
export function makeSnippet(text: string, parsed: ParsedQuery, qTerms: string[], width = 220): { snippet: string; highlights: [number, number][] } {
  const clean = text.replace(/\s+/g, " ").trim();
  const needles = [...parsed.phrases, ...parsed.terms, ...qTerms.filter((t) => [...t].length >= 2)].map((n) => n.toLowerCase()).filter(Boolean);
  const lower = clean.toLowerCase();
  const hits: number[] = [];
  for (const n of needles) {
    let i = lower.indexOf(n);
    while (i >= 0 && hits.length < 400) {
      hits.push(i);
      i = lower.indexOf(n, i + n.length);
    }
  }
  let start = 0;
  if (hits.length) {
    hits.sort((a, b) => a - b);
    let best = 0;
    for (let i = 0, j = 0; i < hits.length; i++) {
      while (hits[i]! - hits[j]! > width) j++;
      if (i - j + 1 > best) {
        best = i - j + 1;
        start = Math.max(0, hits[j]! - 40);
      }
    }
  }
  const snippet = (start > 0 ? "…" : "") + clean.slice(start, start + width) + (start + width < clean.length ? "…" : "");
  const sl = snippet.toLowerCase();
  const ranges: [number, number][] = [];
  for (const n of needles) {
    let i = sl.indexOf(n);
    while (i >= 0) {
      ranges.push([i, i + n.length]);
      i = sl.indexOf(n, i + n.length);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return { snippet, highlights: merged };
}
