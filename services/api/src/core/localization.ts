import * as OpenCC from "opencc-js";
import type { UserSettings } from "@synthesis/schemas";
import { scriptProfile } from "./text.js";

/**
 * Language Localization Engine.
 *
 * Primary mechanism: the system prompt tells the model which locale to write in,
 * including regional vocabulary (Taiwan vs Hong Kong vs Mainland usage).
 * Safety net: small models often drift into Simplified Chinese even when asked for
 * Traditional. For zh-TW / zh-HK users, streamed output is passed through OpenCC with
 * phrase-level regional conversion (e.g. 软件→軟體, 内存→記憶體), and the number of
 * converted characters is reported in the run record — it is never silent.
 */

export type Locale = "zh-TW" | "zh-HK" | "zh-CN" | "en" | "ja" | "ko" | "other";

const s2t = OpenCC.Converter({ from: "cn", to: "tw" });
const t2s = OpenCC.Converter({ from: "tw", to: "cn" });
const toTW = OpenCC.Converter({ from: "cn", to: "twp" });
const toHK = OpenCC.Converter({ from: "cn", to: "hk" });

function diffCount(a: string, b: string): number {
  const A = [...a];
  const B = [...b];
  if (A.length !== B.length) return Math.abs(A.length - B.length) + 1;
  let n = 0;
  for (let i = 0; i < A.length; i++) if (A[i] !== B[i]) n++;
  return n;
}

/** Count of characters that look Simplified-only vs Traditional-only. */
export function chineseScript(text: string): { simplified: number; traditional: number } {
  const han = [...text].filter((c) => /[㐀-鿿]/.test(c)).join("");
  if (!han) return { simplified: 0, traditional: 0 };
  return { simplified: diffCount(han, s2t(han)), traditional: diffCount(han, t2s(han)) };
}

export function detectLocale(text: string): Locale {
  const p = scriptProfile(text);
  if (p.total === 0) return "other";
  if (p.kana > 0 && p.kana >= p.cjk * 0.1) return "ja";
  if (p.hangul > p.cjk && p.hangul > 0) return "ko";
  if (p.cjk >= Math.max(2, p.latin * 0.15)) {
    const s = chineseScript(text);
    return s.simplified > s.traditional ? "zh-CN" : "zh-TW";
  }
  return p.latin > 0 ? "en" : "other";
}

export function resolveLocale(pref: UserSettings["language"], userText: string): Locale {
  if (pref !== "auto") return pref;
  return detectLocale(userText);
}

export function localeInstruction(locale: Locale): string {
  switch (locale) {
    case "zh-TW":
      return "以臺灣繁體中文回覆，使用臺灣慣用詞彙（例如：軟體、資料庫、網路、記憶體、影片、程式），不要使用簡體字或中國大陸用語。日期使用西元年；必要時可註明民國年。";
    case "zh-HK":
      return "以香港繁體中文回覆，使用香港慣用詞彙與標點，不要使用簡體字。";
    case "zh-CN":
      return "使用简体中文回复，采用中国大陆常用词汇。";
    case "ja":
      return "日本語で回答してください。";
    case "ko":
      return "한국어로 답변하세요.";
    case "en":
      return "Reply in English.";
    default:
      return "Reply in the same language the user writes in.";
  }
}

/**
 * Streaming converter: buffers deltas and converts at natural boundaries so that
 * multi-character phrases (e.g. 数据库) are not split across chunks.
 */
export class StreamingLocalizer {
  private buf = "";
  changedChars = 0;
  private convert: ((s: string) => string) | null;
  constructor(locale: Locale, enabled: boolean) {
    this.convert = !enabled ? null : locale === "zh-TW" ? toTW : locale === "zh-HK" ? toHK : null;
  }
  get active() {
    return this.convert !== null;
  }
  push(delta: string): string {
    if (!this.convert) return delta;
    this.buf += delta;
    // flush up to the last boundary, keep a short tail for phrase integrity
    const m = this.buf.match(/^[\s\S]*[\n。！？，、；：.!?,;:)\]）」』\s]/);
    if (!m && this.buf.length < 24) return "";
    const cut = m ? m[0].length : this.buf.length - 4;
    const head = this.buf.slice(0, cut);
    this.buf = this.buf.slice(cut);
    return this.apply(head);
  }
  flush(): string {
    if (!this.convert) return "";
    const out = this.apply(this.buf);
    this.buf = "";
    return out;
  }
  private apply(s: string): string {
    if (!s || !this.convert) return s;
    const out = this.convert(s);
    this.changedChars += diffCount(s, out);
    return out;
  }
}

/** One-shot conversion for non-streamed text (e.g. drafts reused as final answers). */
export function localizeText(text: string, locale: Locale, enabled: boolean): { text: string; changed: number } {
  const l = new StreamingLocalizer(locale, enabled);
  const out = l.push(text) + l.flush();
  return { text: out, changed: l.changedChars };
}
