import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * SSRF-hardened fetch for tool use: http(s) only, every hop's hostname is resolved
 * and rejected if it maps to a private, loopback, link-local, CGNAT, multicast or
 * cloud-metadata address; redirects are followed manually (max 3) and re-checked;
 * responses are size-capped and time-limited.
 */

function ipv4Private(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return (
    a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || a >= 224 || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19))
  );
}

export function isBlockedAddress(ip: string): boolean {
  if (isIP(ip) === 4) return ipv4Private(ip);
  const v6 = ip.toLowerCase();
  if (v6 === "::1" || v6 === "::") return true;
  if (v6.startsWith("::ffff:")) return ipv4Private(v6.slice(7));
  return v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe80") || v6.startsWith("ff");
}

export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("無效的網址");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("只允許 http/https");
  if (url.username || url.password) throw new Error("網址不得包含帳號密碼");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (/^(localhost|metadata\.google\.internal)$/i.test(host) || host.endsWith(".local") || host.endsWith(".internal")) throw new Error("禁止存取內部主機");
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true, verbatim: true });
  if (!addrs.length || addrs.some((a) => isBlockedAddress(a.address))) throw new Error("禁止存取私有或保留網段");
  return url;
}

export async function safeFetch(raw: string, opts: { maxBytes?: number; timeoutMs?: number; headers?: Record<string, string>; signal?: AbortSignal } = {}) {
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 15_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let url = await assertPublicUrl(raw);
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetch(url, {
      redirect: "manual",
      signal,
      headers: { "user-agent": "SYNTHESIS/0.1 (research assistant; +https://github.com/)", accept: "text/html,application/json,text/plain,*/*", ...opts.headers },
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = await assertPublicUrl(new URL(res.headers.get("location")!, url).toString());
      continue;
    }
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let truncated = false;
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > maxBytes) {
          truncated = true;
          await reader.cancel();
          break;
        }
        chunks.push(value);
      }
    }
    const bytes = Buffer.concat(chunks);
    return { status: res.status, url: url.toString(), contentType: res.headers.get("content-type") ?? "", body: bytes.toString("utf8"), bytes, truncated, headers: res.headers };
  }
  throw new Error("重新導向次數過多");
}

/** Very small HTML → text extraction (scripts/styles removed, block tags to newlines). */
export function htmlToText(html: string): { title: string; text: string } {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim();
  const text = html
    .replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
  return { title, text };
}
