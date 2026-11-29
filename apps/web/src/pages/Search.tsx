import { useEffect, useRef, useState } from "react";
import { api, navigate, streamChat } from "../api";
import { Icon } from "../icons";
import { Markdown } from "../components/Markdown";
import { RunDetails } from "../components/RunDetails";
import { applyEvent, emptyLive, type LiveRun } from "../live";
import { toast, useData } from "../state";

interface Result {
  id: string;
  url: string;
  title: string;
  host: string;
  snippet: string;
  highlights: [number, number][];
  filetype: string;
  lang: string | null;
  publishedAt: string | null;
  fetchedAt: string;
  source: string;
  score: number;
  components: { bm25: number | null; bm25Rank: number | null; vectorSim: number | null; vectorRank: number | null; titleMatch: number };
}
interface SearchResponse {
  query: string;
  view: string;
  mode: string;
  total: number;
  results: Result[];
  latencyMs: number;
  index: { documents: number };
  notes: string[];
  parsed: { operators: string[] };
}
interface Stats {
  documents: number;
  hosts: number;
  tokens: number;
  withEmbeddings: number;
  newestFetch: string | null;
  languages: { lang: string; documents: number }[];
  topHosts: { host: string; documents: number }[];
  queryLatencyMs: { p50: number | null; p95: number | null; queries: number };
}
interface Job {
  id: string;
  seeds: string[];
  status: string;
  maxPages: number;
  pagesIndexed: number;
  pagesSkippedRobots: number;
  pagesFailed: number;
  createdAt: string;
}
interface Evaluation {
  id: string;
  corpus: string;
  queries: number;
  documents: number;
  results: { mode: string; ndcg10: number; mrr10: number; recall10: number; p5: number; meanLatencyMs: number }[];
  createdAt: string;
}

type View = "classic" | "answer" | "compare" | "primary";
const VIEWS: [View, string][] = [
  ["classic", "經典搜尋"],
  ["answer", "AI 回答"],
  ["compare", "比較來源"],
  ["primary", "一手來源"],
];

function Highlighted({ text, ranges }: { text: string; ranges: [number, number][] }) {
  const out: React.ReactNode[] = [];
  let pos = 0;
  ranges.forEach(([a, b], i) => {
    if (a > pos) out.push(text.slice(pos, a));
    out.push(<mark key={i}>{text.slice(a, b)}</mark>);
    pos = b;
  });
  out.push(text.slice(pos));
  return <>{out}</>;
}

const date = (s: string | null) => (s ? s.slice(0, 10) : null);

export function Search() {
  const initial = new URLSearchParams(location.search);
  const [q, setQ] = useState(initial.get("q") ?? "");
  const [view, setView] = useState<View>((initial.get("view") as View) ?? "classic");
  const [res, setRes] = useState<SearchResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState<LiveRun | null>(null);
  const abort = useRef<AbortController | null>(null);
  const { data: stats, reload: reloadStats } = useData<Stats>("/api/search/stats");

  const run = async (query = q, v = view) => {
    if (!query.trim()) return;
    history.replaceState(null, "", `/search?q=${encodeURIComponent(query)}&view=${v}`);
    abort.current?.abort();
    setLive(null);
    setBusy(true);
    try {
      if (v === "answer") {
        const conv = await api<{ id: string }>("/api/conversations", { body: { mode: "research", temporary: true } });
        const ac = new AbortController();
        abort.current = ac;
        let state = emptyLive();
        setLive(state);
        setRes(null);
        for await (const ev of streamChat(conv.id, { content: query, mode: "adaptive", grounding: "omega_search" }, ac.signal)) {
          state = applyEvent(state, ev);
          setLive(state);
        }
      } else {
        setRes(await api<SearchResponse>(`/api/search?q=${encodeURIComponent(query)}&view=${v}`));
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (q) void run();
    return () => abort.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="page">
      <div className="page-inner" style={{ maxWidth: 860 }}>
        <h1>Ω Search</h1>
        <p className="lede">SYNTHESIS Ω 自己的網頁索引：遵守 robots.txt 的爬蟲、BM25 + 語意向量混合排序、進階搜尋語法。目前索引規模很小（見下方統計），不具備 Google 等級的覆蓋率。</p>
        <form
          className="search-bar"
          onSubmit={(e) => {
            e.preventDefault();
            void run();
          }}
        >
          <Icon.search size={18} />
          <input className="input" aria-label="搜尋" placeholder={'搜尋索引，例如：python list comprehension site:docs.python.org'} value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn primary sm" disabled={busy || !q.trim()}>{busy ? "搜尋中…" : "搜尋"}</button>
        </form>
        <div className="tabs" role="tablist" style={{ marginTop: 12 }}>
          {VIEWS.map(([k, l]) => (
            <button key={k} role="tab" aria-selected={view === k} onClick={() => { setView(k); if (q.trim()) void run(q, k); }}>{l}</button>
          ))}
          <button role="tab" aria-selected={false} onClick={async () => {
            if (!q.trim()) return;
            const conv = await api<{ id: string }>("/api/conversations", { body: { mode: "research" } });
            sessionStorage.setItem(`autosend:${conv.id}`, q);
            navigate(`/c/${conv.id}`);
          }}>深度研究 →</button>
        </div>

        {res && view !== "answer" && (
          <div className="search-results" aria-live="polite">
            <div className="tiny muted">
              {res.total.toLocaleString()} 筆結果 · {res.latencyMs} ms · 索引 {res.index.documents.toLocaleString()} 頁 · 排序 {res.mode === "hybrid" ? "BM25 + 向量（RRF）" : res.mode}
              {res.parsed.operators.length > 0 && ` · 語法：${[...new Set(res.parsed.operators)].join("、")}`}
            </div>
            {res.notes.map((n, i) => <div key={i} className="notice small"><Icon.info size={16} />{n}</div>)}
            {res.results.map((r) => (
              <article className="result" key={r.id}>
                <div className="tiny muted ellipsis">{r.host} › {decodeURIComponent(new URL(r.url).pathname)}</div>
                <a className="result-title" href={r.url} target="_blank" rel="noopener noreferrer">{r.title}</a>
                <p className="small" style={{ margin: "2px 0 4px" }}><Highlighted text={r.snippet} ranges={r.highlights} /></p>
                <div className="row wrap tiny muted" style={{ gap: 10 }}>
                  {r.filetype !== "html" && <span className="chip">{r.filetype.toUpperCase()}</span>}
                  {r.lang && <span>語言 {r.lang}</span>}
                  {date(r.publishedAt) && <span>發布 {date(r.publishedAt)}</span>}
                  <span>擷取 {date(r.fetchedAt)}</span>
                  <span title="排序依據（相關性，不代表內容正確）" className="mono">
                    BM25 {r.components.bm25 ?? "—"}{r.components.bm25Rank ? `（#${r.components.bm25Rank}）` : ""} · 向量 {r.components.vectorSim ?? "—"}{r.components.vectorRank ? `（#${r.components.vectorRank}）` : ""}
                  </span>
                </div>
              </article>
            ))}
            {!res.results.length && <div className="empty small">索引中沒有符合的網頁。Ω Search 只包含已爬取的網站；可以在下方加入網站。</div>}
          </div>
        )}

        {live && view === "answer" && (
          <div className="card" style={{ marginTop: 12, display: "grid", gap: 8 }}>
            <div className="small muted">AI 回答只根據 Ω Search 索引中的網頁，並標示引用；沒有符合的網頁時會直接說明。</div>
            {live.text ? <Markdown text={live.text} streaming={live.status === "running"} /> : live.status === "running" ? <div className="row small"><span className="spinner" />檢索與撰寫中</div> : null}
            {live.error && <div className="notice danger small"><Icon.alert size={16} />{live.error}</div>}
            {live.plan && <RunDetails run={live} live={live.status === "running"} />}
          </div>
        )}

        <h2>索引狀態</h2>
        {stats && (
          <div className="stat-tiles">
            <div className="tile"><div className="l">已索引網頁</div><div className="v">{stats.documents.toLocaleString()}</div><div className="nt">{stats.hosts} 個網域 · 向量 {stats.withEmbeddings}</div></div>
            <div className="tile"><div className="l">詞元總數</div><div className="v">{stats.tokens.toLocaleString()}</div><div className="nt">語言：{stats.languages.map((l) => `${l.lang} ${l.documents}`).join("、") || "—"}</div></div>
            <div className="tile"><div className="l">查詢延遲（7 天）</div><div className="v">{stats.queryLatencyMs.p50 !== null ? `${Math.round(stats.queryLatencyMs.p50)} ms` : "—"}</div><div className="nt">p95 {stats.queryLatencyMs.p95 !== null ? `${Math.round(stats.queryLatencyMs.p95)} ms` : "—"} · {stats.queryLatencyMs.queries} 次</div></div>
          </div>
        )}
        <CrawlPanel onDone={reloadStats} />
        <EvalPanel />
        <details className="card" style={{ marginTop: 12 }}>
          <summary className="small"><strong>搜尋語法</strong></summary>
          <ul className="small" style={{ margin: "8px 0 0", paddingLeft: "1.2em" }}>
            <li><code>"精確詞組"</code>、<code>-排除詞</code>、<code>-"排除詞組"</code></li>
            <li><code>site:example.com</code>（含子網域）、<code>-site:</code>、<code>filetype:pdf</code>、<code>intitle:</code>、<code>inurl:</code></li>
            <li><code>after:2025-01-01</code>、<code>before:2025-12-31</code>（依發布日期，未知時依擷取日期）、<code>lang:zh</code></li>
          </ul>
        </details>
      </div>
    </div>
  );
}

function CrawlPanel({ onDone }: { onDone: () => void }) {
  const { data: jobs, reload } = useData<Job[]>("/api/search/crawl");
  const [seeds, setSeeds] = useState("");
  const [pages, setPages] = useState(30);
  const [busy, setBusy] = useState(false);
  const running = jobs?.some((j) => j.status === "running" || j.status === "queued");
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      reload();
      onDone();
    }, 4000);
    return () => clearInterval(t);
  }, [running, reload, onDone]);
  return (
    <div className="card" style={{ marginTop: 12, display: "grid", gap: 8 }}>
      <div className="genui-title">加入網站到索引</div>
      <div className="small muted">爬蟲以 <span className="mono">SynthesisOmegaBot</span> 身分運作：遵守 robots.txt 與 Crawl-delay、每個網域每秒最多一次請求、不登入、不繞過付費牆或驗證、不執行 JavaScript。</div>
      <textarea className="input mono" rows={2} placeholder={"https://docs.python.org/3/tutorial/\nhttps://go.dev/doc/"} value={seeds} onChange={(e) => setSeeds(e.target.value)} />
      <div className="row wrap">
        <label className="small row">頁數上限 <input className="input num" type="number" min={1} max={200} style={{ width: 90 }} value={pages} onChange={(e) => setPages(Number(e.target.value))} /></label>
        <button className="btn sm primary" disabled={busy || running || !seeds.trim()} onClick={async () => {
          setBusy(true);
          try {
            await api("/api/search/crawl", { body: { seeds: seeds.split(/\s+/).filter(Boolean), maxPages: pages, maxDepth: 1, sameHost: true } });
            setSeeds("");
            reload();
          } catch (e) {
            toast((e as Error).message, "error");
          } finally {
            setBusy(false);
          }
        }}>開始爬取</button>
      </div>
      {!!jobs?.length && (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>起點</th><th>狀態</th><th className="r">已索引</th><th className="r">robots 排除</th><th className="r">失敗</th><th /></tr></thead>
            <tbody>
              {jobs.slice(0, 5).map((j) => (
                <tr key={j.id}>
                  <td className="mono tiny ellipsis" style={{ maxWidth: 260 }}>{j.seeds.join(" ")}</td>
                  <td>{j.status === "running" ? <span className="row"><span className="spinner" />進行中</span> : j.status}</td>
                  <td className="r">{j.pagesIndexed}/{j.maxPages}</td>
                  <td className="r">{j.pagesSkippedRobots}</td>
                  <td className="r">{j.pagesFailed}</td>
                  <td>{(j.status === "running" || j.status === "queued") && <button className="btn sm" onClick={async () => { await api(`/api/search/crawl/${j.id}/cancel`, { body: {} }); reload(); }}>取消</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function EvalPanel() {
  const { data, reload } = useData<Evaluation[]>("/api/search/evaluations");
  const [busy, setBusy] = useState(false);
  const latest = data?.[0];
  return (
    <div className="card" style={{ marginTop: 12, display: "grid", gap: 8 }}>
      <div className="row wrap">
        <div className="genui-title">排序品質評測</div>
        <span className="spacer" />
        <button className="btn sm" disabled={busy} onClick={async () => {
          setBusy(true);
          try {
            await api("/api/search/evaluate", { body: {} });
            reload();
          } finally {
            setBusy(false);
          }
        }}>{busy ? "評測中…" : "重新評測"}</button>
      </div>
      <div className="small muted">在人工標註的固定語料上比較三種排序（{latest ? `${latest.documents} 篇文件、${latest.queries} 個查詢，中英混合` : "evaluations/search"}）。語料很小，只能作為回歸檢查與消融比較，不代表網頁規模的搜尋品質。</div>
      {latest && (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>排序方式</th><th className="r">NDCG@10</th><th className="r">MRR@10</th><th className="r">Recall@10</th><th className="r">P@5</th><th className="r">平均延遲</th></tr></thead>
            <tbody>
              {latest.results.map((m) => (
                <tr key={m.mode}>
                  <td>{m.mode === "hybrid" ? "混合（BM25 + 向量，RRF）" : m.mode === "bm25" ? "BM25（詞彙）" : "向量（語意）"}</td>
                  <td className="r num">{m.ndcg10.toFixed(3)}</td>
                  <td className="r num">{m.mrr10.toFixed(3)}</td>
                  <td className="r num">{m.recall10.toFixed(3)}</td>
                  <td className="r num">{m.p5.toFixed(3)}</td>
                  <td className="r num">{m.meanLatencyMs} ms</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {latest && <div className="tiny muted">評測時間 {new Date(latest.createdAt).toLocaleString()}。P@5 的上限受每題相關文件數（1–2 篇）限制。</div>}
    </div>
  );
}
