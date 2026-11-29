/**
 * robots.txt (RFC 9309) for the Ω Search crawler.
 *
 * - Groups are selected by the most specific user-agent match on our product token;
 *   all groups naming the same agent are merged; otherwise the "*" group applies.
 * - Rules match the URL path (+query) with `*` wildcards and a `$` end anchor; the
 *   longest matching rule wins and Allow wins a tie.
 * - 4xx (except 429) when fetching robots.txt → no restrictions; 5xx, 429 or a network
 *   error → treat the whole site as disallowed (RFC 9309 §2.3.1.3–4).
 */
export interface RobotsRule {
  allow: boolean;
  pattern: string;
}
export interface RobotsGroup {
  agents: string[];
  rules: RobotsRule[];
  crawlDelaySec?: number;
}
export interface Robots {
  groups: RobotsGroup[];
  sitemaps: string[];
  /** Whole-site policy derived from the fetch status (overrides rules). */
  fetchPolicy: "parsed" | "allow_all" | "disallow_all";
}

export function parseRobots(text: string): Robots {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === "sitemap") {
      if (/^https?:\/\//i.test(value)) sitemaps.push(value);
      continue;
    }
    if (!current) continue;
    if (key === "allow" || key === "disallow") {
      // An empty Disallow means "allow everything" — represented by no rule.
      if (value) current.rules.push({ allow: key === "allow", pattern: value });
    } else if (key === "crawl-delay") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelaySec = n;
    }
  }
  return { groups, sitemaps, fetchPolicy: "parsed" };
}

export function robotsFromStatus(status: number, body: string): Robots {
  if (status >= 200 && status < 300) return parseRobots(body);
  if (status === 429 || status >= 500) return { groups: [], sitemaps: [], fetchPolicy: "disallow_all" };
  return { groups: [], sitemaps: [], fetchPolicy: "allow_all" };
}

/** Rules that apply to our crawler (product token, e.g. "synthesisomegabot"). */
export function groupFor(robots: Robots, productToken: string): { rules: RobotsRule[]; crawlDelaySec?: number } {
  const token = productToken.toLowerCase();
  const specific = robots.groups.filter((g) => g.agents.some((a) => a !== "*" && token.includes(a)));
  const chosen = specific.length ? specific : robots.groups.filter((g) => g.agents.includes("*"));
  return {
    rules: chosen.flatMap((g) => g.rules),
    crawlDelaySec: chosen.map((g) => g.crawlDelaySec).find((d) => d !== undefined),
  };
}

function patternToRegex(pattern: string): RegExp {
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}

/** Normalise percent-encoding so /a%2fb and /a%2Fb compare equal (unreserved chars decoded). */
function normalisePath(p: string): string {
  return p.replace(/%([0-9a-fA-F]{2})/g, (m, h: string) => {
    const c = String.fromCharCode(parseInt(h, 16));
    return /[A-Za-z0-9\-._~]/.test(c) ? c : `%${h.toUpperCase()}`;
  });
}

export function isAllowed(robots: Robots, productToken: string, url: string): boolean {
  if (robots.fetchPolicy === "allow_all") return true;
  if (robots.fetchPolicy === "disallow_all") return false;
  const u = new URL(url);
  const path = normalisePath(u.pathname + u.search);
  if (path === "/robots.txt") return true;
  const { rules } = groupFor(robots, productToken);
  let best: RobotsRule | null = null;
  for (const r of rules) {
    if (!patternToRegex(normalisePath(r.pattern)).test(path)) continue;
    if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow && !best.allow)) best = r;
  }
  return best ? best.allow : true;
}
