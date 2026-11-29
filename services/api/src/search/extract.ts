import { htmlToText } from "../tools/net.js";

/** What the crawler keeps from a fetched page. Static HTML only (no JavaScript rendering). */
export interface ExtractedPage {
  title: string;
  description: string | null;
  text: string;
  lang: string | null;
  publishedAt: Date | null;
  canonical: string | null;
  noindex: boolean;
  nofollow: boolean;
  links: { url: string; anchor: string }[];
}

const attr = (tag: string, name: string) => tag.match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"))?.slice(2).find((x) => x !== undefined) ?? null;

function decode(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&nbsp;/g, " ");
}

export function detectLang(text: string): string | null {
  const sample = text.slice(0, 4000);
  const cjk = (sample.match(/[㐀-鿿]/g) ?? []).length;
  const kana = (sample.match(/[぀-ヿ]/g) ?? []).length;
  const hangul = (sample.match(/[가-힯]/g) ?? []).length;
  const latin = (sample.match(/[A-Za-z]/g) ?? []).length;
  if (kana > 20) return "ja";
  if (hangul > 20) return "ko";
  if (cjk > 20 && cjk * 2 > latin * 0.5) return "zh";
  if (latin > 50) return "en";
  return null;
}

export function extractHtml(html: string, baseUrl: string): ExtractedPage {
  const metas = [...html.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]);
  const meta = (key: string) => {
    for (const t of metas) {
      const n = (attr(t, "name") ?? attr(t, "property") ?? attr(t, "itemprop") ?? "").toLowerCase();
      if (n === key) return attr(t, "content");
    }
    return null;
  };
  const robotsMeta = `${meta("robots") ?? ""} ${meta("synthesisomegabot") ?? ""}`.toLowerCase();
  const canonicalTag = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((t) => (attr(t, "rel") ?? "").toLowerCase() === "canonical");
  const htmlLang = html.match(/<html\b[^>]*\blang\s*=\s*["']?([A-Za-z-]+)/i)?.[1]?.toLowerCase() ?? null;
  const published =
    meta("article:published_time") ?? meta("datepublished") ?? meta("date") ?? meta("dc.date") ?? html.match(/<time\b[^>]*datetime\s*=\s*["']([^"']+)["']/i)?.[1] ?? null;
  const pub = published ? new Date(published) : null;
  // Prefer the main content region when the page marks one.
  const main = html.match(/<main\b[\s\S]*?<\/main>/i)?.[0] ?? html.match(/<article\b[\s\S]*?<\/article>/i)?.[0] ?? html;
  const { title } = htmlToText(html);
  const text = decode(htmlToText(main).text).slice(0, 200_000);
  const links: { url: string; anchor: string }[] = [];
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attr(m[1]!, "href");
    if (!href || /^(javascript|mailto|tel|data):/i.test(href)) continue;
    if ((attr(m[1]!, "rel") ?? "").toLowerCase().includes("nofollow")) continue;
    try {
      const u = new URL(decode(href), baseUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") continue;
      u.hash = "";
      links.push({ url: u.toString(), anchor: decode(m[2]!.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 200) });
    } catch {
      /* invalid URL */
    }
    if (links.length >= 500) break;
  }
  let canonical: string | null = null;
  if (canonicalTag) {
    try {
      canonical = new URL(attr(canonicalTag, "href") ?? "", baseUrl).toString();
    } catch {
      canonical = null;
    }
  }
  return {
    title: decode(title) || baseUrl,
    description: meta("description") ?? meta("og:description"),
    text,
    lang: htmlLang ?? detectLang(text),
    publishedAt: pub && !Number.isNaN(pub.getTime()) ? pub : null,
    canonical,
    noindex: /\bnoindex\b|\bnone\b/.test(robotsMeta),
    nofollow: /\bnofollow\b|\bnone\b/.test(robotsMeta),
    links,
  };
}
