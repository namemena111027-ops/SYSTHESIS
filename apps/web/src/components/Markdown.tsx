import { memo, useMemo, type MouseEvent } from "react";
import { Marked, type Tokens } from "marked";
import DOMPurify from "dompurify";
import katex from "katex";
import "katex/dist/katex.min.css";
import { UI_FENCE_LANG } from "@synthesis/schemas";
import { GenUIBlock } from "./GenUI";

/* Markdown → sanitised HTML. Maths is rendered with KaTeX (trust: false). Only
   same-origin images (our own artifacts/files) are shown; external images become
   links (no tracking pixels / IP leaks). Links open in a new tab with noopener. */

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const md = new Marked({ gfm: true, breaks: false });
md.use({
  renderer: {
    code(token: Tokens.Code) {
      const lang = (token.lang ?? "").split(/\s/)[0] ?? "";
      return `<div class="code-block"><div class="code-head"><span>${escape(lang || "text")}</span><button class="icon-btn sm copy-code" type="button" aria-label="複製程式碼" title="複製">⧉</button></div><pre><code>${escape(token.text)}</code></pre></div>`;
    },
    link(token: Tokens.Link) {
      const href = token.href ?? "";
      const safe = /^(https?:|mailto:|\/)/i.test(href) ? href : "#";
      return `<a href="${escape(safe)}" target="_blank" rel="noopener noreferrer nofollow">${this.parser.parseInline(token.tokens)}</a>`;
    },
    image(token: Tokens.Image) {
      const href = token.href ?? "";
      if (/^\/api\/(artifacts|files)\//.test(href)) return `<img src="${escape(href)}" alt="${escape(token.text)}" loading="lazy" data-zoom="1">`;
      return `<a href="${escape(href)}" target="_blank" rel="noopener noreferrer nofollow">🖼 ${escape(token.text || "外部圖片（未自動載入）")}</a>`;
    },
  },
});

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "IMG" && !/^\/api\/(artifacts|files)\//.test(node.getAttribute("src") ?? "")) node.remove();
});

const MATH_BLOCK = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g;
const MATH_INLINE = /(?<![\\$\w])\$(?!\s)([^$\n]{1,400}?)(?<!\s)\$(?![\w$])|\\\((.+?)\\\)/g;

function renderMarkdown(src: string): string {
  // Protect code spans/blocks from math processing.
  const stash: string[] = [];
  let s = src.replace(/```[\s\S]*?(```|$)|`[^`\n]+`/g, (m) => {
    stash.push(m);
    return `\u0000C${stash.length - 1}\u0000`;
  });
  const maths: string[] = [];
  const put = (html: string) => {
    maths.push(html);
    return `\u0000M${maths.length - 1}\u0000`;
  };
  // Models sometimes over-escape commands ("\\boxed"); "\\" directly before a letter is never an intended line break.
  const tex = (t: string) => t.replace(/\\\\(?=[a-zA-Z])/g, "\\");
  s = s.replace(MATH_BLOCK, (_m, a, b) => put(katex.renderToString(tex(String(a ?? b).trim()), { displayMode: true, throwOnError: false, trust: false, strict: "ignore" })));
  s = s.replace(MATH_INLINE, (_m, a, b) => put(katex.renderToString(tex(String(a ?? b)), { displayMode: false, throwOnError: false, trust: false, strict: "ignore" })));
  s = s.replace(/\u0000C(\d+)\u0000/g, (_m, i) => stash[Number(i)]!);
  let html = md.parse(s, { async: false }) as string;
  html = html.replace(/\u0000M(\d+)\u0000/g, (_m, i) => maths[Number(i)]!);
  return DOMPurify.sanitize(html, { ADD_ATTR: ["target", "data-zoom"], FORBID_TAGS: ["style", "form", "input", "iframe"] });
}

type Segment = { kind: "md"; text: string } | { kind: "ui"; body: string; closed: boolean };

/** Split out ```synthesis-ui fences so they render as React components. */
export function splitSegments(src: string): Segment[] {
  const out: Segment[] = [];
  const re = new RegExp("```" + UI_FENCE_LANG + "[^\\n]*\\n([\\s\\S]*?)(```|$)", "g");
  let last = 0;
  for (const m of src.matchAll(re)) {
    if (m.index! > last) out.push({ kind: "md", text: src.slice(last, m.index) });
    out.push({ kind: "ui", body: m[1]!.trim(), closed: m[2] === "```" });
    last = m.index! + m[0].length;
  }
  if (last < src.length) out.push({ kind: "md", text: src.slice(last) });
  return out;
}

const MdChunk = memo(function MdChunk({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
});

export function Markdown({ text, streaming, onImage }: { text: string; streaming?: boolean; onImage?: (src: string) => void }) {
  const segments = useMemo(() => splitSegments(text), [text]);
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    const btn = t.closest(".copy-code");
    if (btn) {
      const code = btn.closest(".code-block")?.querySelector("code")?.textContent ?? "";
      void navigator.clipboard.writeText(code);
      btn.textContent = "✓";
      setTimeout(() => (btn.textContent = "⧉"), 1200);
    }
    if (t.tagName === "IMG" && t.getAttribute("data-zoom")) onImage?.(t.getAttribute("src")!);
  };
  return (
    <div className={`md${streaming ? " caret-host" : ""}`} onClick={onClick}>
      {segments.map((s, i) => (s.kind === "md" ? <MdChunk key={i} text={s.text} /> : <GenUIBlock key={i} body={s.body} streaming={streaming && !s.closed} />))}
      {streaming && <span className="caret" aria-hidden="true" />}
    </div>
  );
}
