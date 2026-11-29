/**
 * Ω Search query language.
 *
 *   "exact phrase"      phrase must appear
 *   -term  -"phrase"    exclude
 *   site:example.com    host or any subdomain (repeatable; -site: excludes)
 *   filetype:pdf        html | pdf | txt
 *   intitle:word        word must appear in the title
 *   inurl:word          text must appear in the URL
 *   after:2025-01-01    published (or fetched, when unknown) on/after date
 *   before:2025-12-31
 *   lang:zh | lang:en   document language prefix
 *   a OR b              either term (terms are otherwise all preferred, ranked by coverage)
 */
export interface ParsedQuery {
  terms: string[];
  phrases: string[];
  excludeTerms: string[];
  excludePhrases: string[];
  sites: string[];
  excludeSites: string[];
  filetype: string | null;
  intitle: string[];
  inurl: string[];
  after: Date | null;
  before: Date | null;
  lang: string | null;
  /** Free text used for ranking (terms + phrases). */
  text: string;
  operators: string[];
}

const OPS = new Set(["site", "filetype", "intitle", "inurl", "after", "before", "lang", "ext"]);

export function parseQuery(q: string): ParsedQuery {
  const out: ParsedQuery = {
    terms: [],
    phrases: [],
    excludeTerms: [],
    excludePhrases: [],
    sites: [],
    excludeSites: [],
    filetype: null,
    intitle: [],
    inurl: [],
    after: null,
    before: null,
    lang: null,
    text: "",
    operators: [],
  };
  const tokenRe = /(-?)(?:([a-z]+):("[^"]*"|\S+)|"([^"]*)"|(\S+))/gi;
  for (const m of q.matchAll(tokenRe)) {
    const neg = m[1] === "-";
    const op = m[2]?.toLowerCase();
    if (op && OPS.has(op)) {
      const v = m[3]!.replace(/^"|"$/g, "").trim();
      if (!v) continue;
      out.operators.push(neg ? `-${op}` : op);
      switch (op) {
        case "site":
          (neg ? out.excludeSites : out.sites).push(v.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""));
          break;
        case "filetype":
        case "ext":
          out.filetype = v.toLowerCase().replace(/^\./, "");
          break;
        case "intitle":
          out.intitle.push(v);
          break;
        case "inurl":
          out.inurl.push(v);
          break;
        case "after":
        case "before": {
          const d = new Date(v.length === 4 ? `${v}-01-01` : v);
          if (!Number.isNaN(d.getTime())) out[op] = d;
          break;
        }
        case "lang":
          out.lang = v.toLowerCase();
          break;
      }
      continue;
    }
    if (m[4] !== undefined) {
      const p = m[4].trim();
      if (p) (neg ? out.excludePhrases : out.phrases).push(p);
      continue;
    }
    // `word:something` that is not an operator is an ordinary term.
    const word = (m[5] ?? `${m[2]}:${m[3]}`).trim();
    if (!word || word === "OR" || word === "|") continue;
    (neg ? out.excludeTerms : out.terms).push(word);
  }
  if (/\sOR\s/.test(q)) out.operators.push("OR");
  if (out.phrases.length) out.operators.push("phrase");
  if (out.excludeTerms.length || out.excludePhrases.length) out.operators.push("exclude");
  out.text = [...out.terms, ...out.phrases, ...out.intitle].join(" ");
  return out;
}
