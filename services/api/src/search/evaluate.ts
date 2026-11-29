import { readFileSync } from "node:fs";
import path from "node:path";
import type { Db } from "../db/index.js";
import { newId } from "../lib/util.js";
import type { RankMode, SearchIndex } from "./index.js";

/**
 * Relevance evaluation of Ω Search on a labelled fixture corpus
 * (evaluations/search/{corpus,queries}.jsonl, graded qrels 0–3).
 * Metrics: NDCG@10 (gain 2^rel−1), MRR@10 and Recall@10 / P@5 counting rel ≥ 2 as relevant.
 * The corpus is small and hand-labelled: results are a regression check and an ablation
 * between ranking modes, not evidence of web-scale search quality.
 */
export interface QueryResult {
  id: string;
  query: string;
  ranked: string[];
  ndcg10: number;
  rr10: number;
  recall10: number;
  p5: number;
}
export interface ModeResult {
  mode: RankMode;
  ndcg10: number;
  mrr10: number;
  recall10: number;
  p5: number;
  meanLatencyMs: number;
  queries: QueryResult[];
}

const COLLECTION = "eval:fixture";

function dcg(gains: number[]): number {
  return gains.reduce((s, g, i) => s + (2 ** g - 1) / Math.log2(i + 2), 0);
}

export function metricsFor(ranked: string[], qrels: Record<string, number>) {
  const gains = ranked.slice(0, 10).map((id) => qrels[id] ?? 0);
  const ideal = Object.values(qrels).sort((a, b) => b - a).slice(0, 10);
  const relevant = Object.entries(qrels).filter(([, g]) => g >= 2).map(([id]) => id);
  const firstRel = ranked.slice(0, 10).findIndex((id) => (qrels[id] ?? 0) >= 2);
  return {
    ndcg10: ideal.length ? dcg(gains) / dcg(ideal) : 0,
    rr10: firstRel >= 0 ? 1 / (firstRel + 1) : 0,
    recall10: relevant.length ? relevant.filter((id) => ranked.slice(0, 10).includes(id)).length / relevant.length : 0,
    p5: ranked.slice(0, 5).filter((id) => (qrels[id] ?? 0) >= 2).length / 5,
  };
}

export async function evaluateSearch(db: Db, index: SearchIndex, dir: string, userId: string | null) {
  const corpus = readFileSync(path.join(dir, "corpus.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { id: string; url: string; title: string; lang: string; text: string });
  const queries = readFileSync(path.join(dir, "queries.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { id: string; query: string; qrels: Record<string, number> });
  await db.query(`DELETE FROM search_documents WHERE collection=$1`, [COLLECTION]);
  const urlToId = new Map<string, string>();
  for (const d of corpus) {
    await index.upsert({ url: d.url, title: d.title, text: d.text, lang: d.lang, source: "fixture", collection: COLLECTION });
    urlToId.set(d.url, d.id);
  }
  const modes: ModeResult[] = [];
  for (const mode of ["bm25", "vector", "hybrid"] as RankMode[]) {
    const qs: QueryResult[] = [];
    let latency = 0;
    for (const q of queries) {
      const r = await index.search(q.query, { collection: COLLECTION, mode, limit: 10, record: false });
      latency += r.latencyMs;
      const ranked = r.results.map((x) => urlToId.get(x.url) ?? x.url);
      qs.push({ id: q.id, query: q.query, ranked, ...metricsFor(ranked, q.qrels) });
    }
    const mean = (k: "ndcg10" | "rr10" | "recall10" | "p5") => Math.round((qs.reduce((s, x) => s + x[k], 0) / qs.length) * 1000) / 1000;
    modes.push({ mode, ndcg10: mean("ndcg10"), mrr10: mean("rr10"), recall10: mean("recall10"), p5: mean("p5"), meanLatencyMs: Math.round(latency / qs.length), queries: qs });
  }
  const id = newId("seval");
  await db.query(`INSERT INTO search_evaluations (id, user_id, corpus, queries, documents, results) VALUES ($1,$2,$3,$4,$5,$6)`, [id, userId, "evaluations/search (fixture v1)", queries.length, corpus.length, JSON.stringify(modes)]);
  return { id, corpus: "evaluations/search (fixture v1)", documents: corpus.length, queries: queries.length, modes };
}
