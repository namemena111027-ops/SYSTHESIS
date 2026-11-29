import { all, create } from "mathjs";
import type { Citation } from "@synthesis/schemas";
import type { ToolSpec } from "../gateway/types.js";
import type { Config } from "../config.js";
import type { CredentialVault } from "../gateway/vault.js";
import { truncate } from "../lib/util.js";
import { runPython, sandboxAvailability } from "./sandbox.js";
import { htmlToText, safeFetch } from "./net.js";
import path from "node:path";

export type ToolRisk = "read_only" | "compute" | "network_read" | "side_effect";

export interface ToolContext {
  userId: string;
  requestId: string;
  config: Config;
  vault: CredentialVault;
  localOnly: boolean;
  signal?: AbortSignal;
  inputFiles: { name: string; path: string }[];
  searchKnowledge?: (query: string, k: number) => Promise<{ label: string; text: string; citation: Citation }[]>;
  searchMemory?: (query: string, k: number) => Promise<{ id: string; type: string; content: string }[]>;
  /** Ω Search over the platform's own index (local database; no external request). */
  searchIndex?: (query: string, k: number) => Promise<{ title: string; url: string; snippet: string; host: string; publishedAt: string | null; fetchedAt: string }[]>;
}

export interface ToolArtifact {
  name: string;
  mediaType: string;
  path: string;
}

export interface ToolResult {
  content: string;
  summary: string;
  isError?: boolean;
  citations?: Citation[];
  artifacts?: ToolArtifact[];
}

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  parameters: Record<string, unknown>;
  risk: ToolRisk;
  requiresApproval: boolean;
  available(ctx: Pick<ToolContext, "localOnly" | "vault" | "userId" | "searchKnowledge" | "searchIndex"> & { config?: Config }): Promise<{ ok: boolean; reason?: string }>;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

/* ───────────── restricted math evaluator (no import/createUnit/evaluate from inside expressions) ───────────── */
export const math = create(all!, { number: "BigNumber", precision: 64 });
const safeEvaluate = math.evaluate.bind(math);
math.import(
  {
    import: () => {
      throw new Error("disabled");
    },
    createUnit: () => {
      throw new Error("disabled");
    },
    evaluate: () => {
      throw new Error("disabled");
    },
    parse: () => {
      throw new Error("disabled");
    },
  },
  { override: true },
);
export function evaluateExpression(expr: string): string {
  const r = safeEvaluate(expr);
  return math.format(r, { precision: 15 });
}

const UNTRUSTED = (source: string, body: string) => `<untrusted_content source="${source}">\n${body}\n</untrusted_content>`;
const networkAvailable = async (ctx: { localOnly: boolean }) =>
  ctx.localOnly ? { ok: false, reason: "私密模式下停用網路工具" } : { ok: true };
const always = async () => ({ ok: true });
const now = () => new Date().toISOString();

function str(args: Record<string, unknown>, key: string, max = 2000): string {
  const v = args[key];
  if (typeof v !== "string" || !v.trim()) throw new Error(`缺少參數 ${key}`);
  return v.slice(0, max);
}

export const TOOLS: ToolDefinition[] = [
  {
    name: "calculator",
    title: "計算機",
    description: "Evaluate a mathematical expression exactly (high precision). Supports arithmetic, powers, sqrt, trig, log, factorial, combinations, matrices and units, e.g. '17*23', 'sqrt(2)^10', 'combinations(52,5)', '5 km to mile'.",
    parameters: { type: "object", properties: { expression: { type: "string", description: "The expression to evaluate" } }, required: ["expression"] },
    risk: "compute",
    requiresApproval: false,
    available: always,
    async run(args) {
      const expr = str(args, "expression", 500);
      const out = evaluateExpression(expr);
      return { content: `${expr} = ${out}`, summary: `${truncate(expr, 60)} = ${truncate(out, 60)}` };
    },
  },
  {
    name: "run_python",
    title: "Python 沙盒",
    description:
      "Run a Python 3 script in an isolated sandbox with no network access. numpy, sympy, pandas and matplotlib are available. Files attached in this conversation are in the working directory. Print results to stdout. Save charts with plt.savefig('name.png'). Max ~15s CPU.",
    parameters: { type: "object", properties: { code: { type: "string", description: "Complete Python source" } }, required: ["code"] },
    risk: "compute",
    requiresApproval: false,
    available: async (ctx) => (ctx.config ? sandboxAvailability(ctx.config.sandbox) : { ok: true }),
    async run(args, ctx) {
      const code = str(args, "code", 50_000);
      const r = await runPython(code, { ...ctx.config.sandbox, rootDir: path.join(ctx.config.dataDir, "sandbox") }, ctx.inputFiles, ctx.signal);
      const status = r.timedOut ? "timed out" : `exit ${r.exitCode}`;
      const content = [`[sandbox: ${status}, ${r.durationMs} ms, network ${r.networkIsolated ? "disabled" : "not isolated"}]`, r.stdout && `stdout:\n${r.stdout}`, r.stderr && `stderr:\n${r.stderr}`, r.files.length ? `files: ${r.files.map((f) => f.name).join(", ")}` : ""]
        .filter(Boolean)
        .join("\n");
      return {
        content,
        summary: `${status}${r.stdout ? ` · ${truncate(r.stdout.trim().split("\n").at(-1) ?? "", 80)}` : ""}`,
        isError: r.exitCode !== 0 || r.timedOut,
        artifacts: r.files.map((f) => ({ name: f.name, path: f.path, mediaType: /\.png$/i.test(f.name) ? "image/png" : /\.svg$/i.test(f.name) ? "image/svg+xml" : /\.csv$/i.test(f.name) ? "text/csv" : "application/octet-stream" })),
      };
    },
  },
  {
    name: "current_time",
    title: "目前時間",
    description: "Get the current date and time, optionally in an IANA time zone such as 'Asia/Taipei'.",
    parameters: { type: "object", properties: { timezone: { type: "string" } } },
    risk: "read_only",
    requiresApproval: false,
    available: always,
    async run(args) {
      const tz = typeof args.timezone === "string" && args.timezone ? args.timezone : "UTC";
      const s = new Intl.DateTimeFormat("zh-TW", { timeZone: tz, dateStyle: "full", timeStyle: "long" }).format(new Date());
      return { content: `${s} (${tz}); ISO ${now()}`, summary: s };
    },
  },
  {
    name: "web_fetch",
    title: "讀取網頁",
    description: "Fetch a public web page (http/https) and return its readable text. Use for URLs the user gave or URLs returned by a search tool.",
    parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    risk: "network_read",
    requiresApproval: false,
    available: networkAvailable,
    async run(args, ctx) {
      const r = await safeFetch(str(args, "url"), { signal: ctx.signal });
      const isHtml = /html/.test(r.contentType);
      const { title, text } = isHtml ? htmlToText(r.body) : { title: r.url, text: r.body };
      const body = truncate(text, 12_000);
      return {
        content: `HTTP ${r.status} ${r.url}${r.truncated ? " (truncated)" : ""}\n${UNTRUSTED(r.url, `# ${title}\n${body}`)}`,
        summary: `${r.status} · ${truncate(title || r.url, 70)}`,
        isError: r.status >= 400,
        citations: r.status < 400 ? [{ id: r.url, title: title || r.url, url: r.url, sourceType: "web", retrievedAt: now(), snippet: truncate(text, 200) }] : [],
      };
    },
  },
  {
    name: "wikipedia_search",
    title: "維基百科搜尋",
    description: "Search Wikipedia (official API) and return matching articles with short excerpts. lang: 'zh' or 'en' (default zh).",
    parameters: { type: "object", properties: { query: { type: "string" }, lang: { type: "string", enum: ["zh", "en", "ja"] } }, required: ["query"] },
    risk: "network_read",
    requiresApproval: false,
    available: networkAvailable,
    async run(args, ctx) {
      const q = str(args, "query", 200);
      const lang = args.lang === "en" || args.lang === "ja" ? args.lang : "zh";
      const r = await safeFetch(`https://${lang}.wikipedia.org/w/rest.php/v1/search/page?q=${encodeURIComponent(q)}&limit=5`, { signal: ctx.signal });
      if (r.status !== 200) return { content: `Wikipedia API returned HTTP ${r.status}`, summary: `HTTP ${r.status}`, isError: true };
      const data = JSON.parse(r.body) as { pages: { key: string; title: string; excerpt: string; description?: string }[] };
      const items = data.pages.map((p) => ({
        title: p.title,
        url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(p.key)}`,
        excerpt: htmlToText(p.excerpt).text,
        description: p.description ?? "",
      }));
      return {
        content: UNTRUSTED("wikipedia", items.map((i, n) => `${n + 1}. ${i.title} — ${i.description}\n${i.excerpt}\n${i.url}`).join("\n\n") || "no results"),
        summary: `${items.length} 筆結果`,
        citations: items.map((i) => ({ id: i.url, title: `${i.title}（維基百科）`, url: i.url, snippet: i.excerpt, sourceType: "web" as const, retrievedAt: now() })),
      };
    },
  },
  {
    name: "arxiv_search",
    title: "arXiv 論文搜尋",
    description: "Search arXiv (official API) for research papers. Returns titles, authors, dates, abstracts and links.",
    parameters: { type: "object", properties: { query: { type: "string" }, max_results: { type: "number" } }, required: ["query"] },
    risk: "network_read",
    requiresApproval: false,
    available: networkAvailable,
    async run(args, ctx) {
      const q = str(args, "query", 300);
      const n = Math.min(8, Math.max(1, Number(args.max_results) || 5));
      const r = await safeFetch(`https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(q)}&start=0&max_results=${n}&sortBy=relevance`, { signal: ctx.signal, timeoutMs: 20_000 });
      const entries = [...r.body.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((m) => {
        const e = m[1]!;
        const tag = (t: string) => (e.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`))?.[1] ?? "").replace(/\s+/g, " ").trim();
        return {
          title: tag("title"),
          summary: tag("summary"),
          published: tag("published").slice(0, 10),
          url: tag("id"),
          authors: [...e.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((a) => a[1]!.trim()).slice(0, 6),
        };
      });
      return {
        content: UNTRUSTED("arxiv", entries.map((e, i) => `${i + 1}. ${e.title} (${e.published}) — ${e.authors.join(", ")}\n${truncate(e.summary, 900)}\n${e.url}`).join("\n\n") || "no results"),
        summary: `${entries.length} 篇論文`,
        citations: entries.map((e) => ({ id: e.url, title: `${e.title} (${e.authors[0] ?? "?"} et al., ${e.published.slice(0, 4)})`, url: e.url, snippet: truncate(e.summary, 240), sourceType: "academic" as const, retrievedAt: now() })),
      };
    },
  },
  {
    name: "crossref_search",
    title: "Crossref 文獻搜尋",
    description: "Search the Crossref scholarly metadata API (journal articles, books) by keywords. Returns titles, authors, venues, years and DOIs.",
    parameters: { type: "object", properties: { query: { type: "string" }, rows: { type: "number" } }, required: ["query"] },
    risk: "network_read",
    requiresApproval: false,
    available: networkAvailable,
    async run(args, ctx) {
      const q = str(args, "query", 300);
      const rows = Math.min(10, Math.max(1, Number(args.rows) || 5));
      const r = await safeFetch(`https://api.crossref.org/works?query=${encodeURIComponent(q)}&rows=${rows}&select=DOI,title,author,container-title,issued,type`, { signal: ctx.signal, timeoutMs: 20_000 });
      const items = (JSON.parse(r.body) as { message: { items: any[] } }).message.items.map((it) => ({
        title: (it.title?.[0] ?? "(untitled)") as string,
        doi: it.DOI as string,
        venue: (it["container-title"]?.[0] ?? "") as string,
        year: it.issued?.["date-parts"]?.[0]?.[0] as number | undefined,
        authors: ((it.author ?? []) as { family?: string; given?: string }[]).slice(0, 4).map((a) => [a.given, a.family].filter(Boolean).join(" ")),
      }));
      return {
        content: UNTRUSTED("crossref", items.map((i, n) => `${n + 1}. ${i.title} — ${i.authors.join(", ")} (${i.year ?? "n.d."}) ${i.venue}\nhttps://doi.org/${i.doi}`).join("\n\n") || "no results"),
        summary: `${items.length} 筆文獻`,
        citations: items.map((i) => ({ id: i.doi, title: `${i.title} (${i.year ?? "n.d."})`, url: `https://doi.org/${i.doi}`, snippet: i.venue, sourceType: "academic" as const, retrievedAt: now() })),
      };
    },
  },
  {
    name: "get_weather",
    title: "即時天氣",
    description: "Current weather and 3-day forecast for a place name (Open-Meteo official API).",
    parameters: { type: "object", properties: { location: { type: "string" } }, required: ["location"] },
    risk: "network_read",
    requiresApproval: false,
    available: networkAvailable,
    async run(args, ctx) {
      const loc = str(args, "location", 100);
      const g = await safeFetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(loc)}&count=1&language=zh&format=json`, { signal: ctx.signal });
      const place = (JSON.parse(g.body) as { results?: { name: string; latitude: number; longitude: number; country?: string; timezone?: string }[] }).results?.[0];
      if (!place) return { content: `找不到地點：${loc}`, summary: "找不到地點", isError: true };
      const f = await safeFetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code&forecast_days=3&timezone=${encodeURIComponent(place.timezone ?? "auto")}`,
        { signal: ctx.signal },
      );
      const w = JSON.parse(f.body);
      return {
        content: `Open-Meteo data for ${place.name}, ${place.country ?? ""} (lat ${place.latitude}, lon ${place.longitude}), retrieved ${now()}:\n${JSON.stringify({ current: w.current, current_units: w.current_units, daily: w.daily, daily_units: w.daily_units })}\n(weather_code follows WMO codes)`,
        summary: `${place.name} ${w.current?.temperature_2m ?? "?"}${w.current_units?.temperature_2m ?? ""}`,
        citations: [{ id: "open-meteo", title: `Open-Meteo 天氣資料：${place.name}`, url: "https://open-meteo.com/", sourceType: "tool", retrievedAt: now() }],
      };
    },
  },
  {
    name: "exchange_rate",
    title: "匯率",
    description: "Latest currency exchange rates from a public API (open.er-api.com). Provide a base ISO currency code and optional target codes.",
    parameters: { type: "object", properties: { base: { type: "string" }, symbols: { type: "array", items: { type: "string" } } }, required: ["base"] },
    risk: "network_read",
    requiresApproval: false,
    available: networkAvailable,
    async run(args, ctx) {
      const base = str(args, "base", 3).toUpperCase();
      const r = await safeFetch(`https://open.er-api.com/v6/latest/${encodeURIComponent(base)}`, { signal: ctx.signal });
      const d = JSON.parse(r.body) as { result: string; rates: Record<string, number>; time_last_update_utc: string };
      if (d.result !== "success") return { content: `匯率 API 錯誤：${r.body.slice(0, 200)}`, summary: "API 錯誤", isError: true };
      const syms = Array.isArray(args.symbols) && args.symbols.length ? (args.symbols as string[]).map((s) => s.toUpperCase()) : ["USD", "TWD", "JPY", "EUR", "CNY", "HKD"];
      const rates = Object.fromEntries(syms.filter((s) => d.rates[s] !== undefined).map((s) => [s, d.rates[s]]));
      return {
        content: `Rates for 1 ${base} (source open.er-api.com, last update ${d.time_last_update_utc}): ${JSON.stringify(rates)}`,
        summary: Object.entries(rates).slice(0, 3).map(([k, v]) => `${k} ${v}`).join(" · "),
        citations: [{ id: "er-api", title: `ExchangeRate-API（更新於 ${d.time_last_update_utc}）`, url: "https://www.exchangerate-api.com/", sourceType: "tool", retrievedAt: now() }],
      };
    },
  },
  {
    name: "web_search",
    title: "網路搜尋（Brave Search API）",
    description: "General web search via the official Brave Search API. Returns titles, URLs and snippets; follow up with web_fetch to read pages.",
    parameters: { type: "object", properties: { query: { type: "string" }, count: { type: "number" } }, required: ["query"] },
    risk: "network_read",
    requiresApproval: false,
    async available(ctx) {
      if (ctx.localOnly) return { ok: false, reason: "私密模式下停用網路工具" };
      const meta = await ctx.vault.meta(ctx.userId, "brave_search");
      return meta?.has_secret ? { ok: true } : { ok: false, reason: "需要 Brave Search API 金鑰（設定 → 工具）" };
    },
    async run(args, ctx) {
      const q = str(args, "query", 300);
      const cred = await ctx.vault.get(ctx.userId, "brave_search");
      if (!cred?.secret) return { content: "web_search 尚未設定 API 金鑰", summary: "需要授權", isError: true };
      const n = Math.min(10, Math.max(1, Number(args.count) || 6));
      const r = await safeFetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${n}`, {
        signal: ctx.signal,
        headers: { accept: "application/json", "x-subscription-token": cred.secret },
      });
      if (r.status !== 200) return { content: `Brave Search HTTP ${r.status}`, summary: `HTTP ${r.status}`, isError: true };
      const results = ((JSON.parse(r.body) as { web?: { results?: { title: string; url: string; description: string }[] } }).web?.results ?? []).map((x) => ({
        title: x.title,
        url: x.url,
        snippet: htmlToText(x.description).text,
      }));
      return {
        content: UNTRUSTED("brave-search", results.map((x, i) => `${i + 1}. ${x.title}\n${x.url}\n${x.snippet}`).join("\n\n") || "no results"),
        summary: `${results.length} 筆結果`,
        citations: results.map((x) => ({ id: x.url, title: x.title, url: x.url, snippet: x.snippet, sourceType: "web" as const, retrievedAt: now() })),
      };
    },
  },
  {
    name: "knowledge_search",
    title: "知識庫搜尋",
    description: "Search the user's uploaded files and project knowledge base. Returns relevant passages with their location.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    risk: "read_only",
    requiresApproval: false,
    available: async (ctx) => (ctx.searchKnowledge ? { ok: true } : { ok: false, reason: "此對話沒有可搜尋的檔案" }),
    async run(args, ctx) {
      const hits = (await ctx.searchKnowledge?.(str(args, "query", 500), 6)) ?? [];
      return {
        content: hits.length ? hits.map((h) => UNTRUSTED(h.label, h.text)).join("\n\n") : "no matching passages",
        summary: `${hits.length} 段相關內容`,
        citations: hits.map((h) => h.citation),
      };
    },
  },
  {
    name: "omega_search",
    title: "Ω Search 索引搜尋",
    description:
      "Search SYNTHESIS Ω Search's own crawled web index (BM25 + semantic hybrid ranking). Supports operators: \"phrase\", -exclude, site:, filetype:, intitle:, inurl:, after:, before:, lang:. Returns titles, URLs, snippets and fetch dates. The index is small and only contains pages that were crawled; say so when nothing relevant is found.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    risk: "read_only",
    requiresApproval: false,
    available: async (ctx) => (ctx.searchIndex ? { ok: true } : { ok: false, reason: "Ω Search 索引未啟用" }),
    async run(args, ctx) {
      const hits = (await ctx.searchIndex?.(str(args, "query", 500), 8)) ?? [];
      return {
        content: hits.length
          ? hits.map((h, i) => UNTRUSTED(`omega-search ${i + 1}`, `${h.title}\n${h.url}\n(fetched ${h.fetchedAt.slice(0, 10)}${h.publishedAt ? `, published ${h.publishedAt.slice(0, 10)}` : ""})\n${h.snippet}`)).join("\n\n")
          : "no indexed pages matched (the Ω Search index only contains crawled pages)",
        summary: `${hits.length} 筆索引結果`,
        citations: hits.map((h) => ({ id: h.url, title: `${h.title}（${h.host}）`, url: h.url, snippet: h.snippet, sourceType: "web" as const, retrievedAt: h.fetchedAt })),
      };
    },
  },
  {
    name: "memory_search",
    title: "記憶搜尋",
    description: "Search SYNTHESIS long-term memory about the user (preferences, facts they asked to remember).",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    risk: "read_only",
    requiresApproval: false,
    available: always,
    async run(args, ctx) {
      const hits = (await ctx.searchMemory?.(str(args, "query", 500), 6)) ?? [];
      return { content: hits.length ? hits.map((h) => `- [${h.type}] ${h.content}`).join("\n") : "no matching memories", summary: `${hits.length} 筆記憶` };
    },
  },
];

export function getTool(name: string) {
  return TOOLS.find((t) => t.name === name);
}

export function toSpec(t: ToolDefinition): ToolSpec {
  return { name: t.name, description: t.description, parameters: t.parameters };
}

/** Default tool sets per mode (further filtered by availability and privacy). */
export const MODE_TOOLS: Record<string, string[]> = {
  research: ["omega_search", "web_search", "wikipedia_search", "arxiv_search", "crossref_search", "web_fetch", "knowledge_search", "calculator", "current_time"],
  engineer: ["run_python", "calculator", "web_fetch", "knowledge_search", "current_time"],
  agent: ["run_python", "calculator", "omega_search", "web_search", "web_fetch", "wikipedia_search", "get_weather", "exchange_rate", "knowledge_search", "memory_search", "current_time"],
  current_info: ["get_weather", "exchange_rate", "omega_search", "web_search", "web_fetch", "wikipedia_search", "current_time", "calculator"],
};
