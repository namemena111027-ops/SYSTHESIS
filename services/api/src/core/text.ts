/**
 * Language-agnostic text utilities used by retrieval (BM25 over CJK bigrams + Latin
 * words) and by the intent engine.
 */

const CJK = /[㐀-鿿豈-﫿]/;
const KANA = /[぀-ヿ]/;
const HANGUL = /[가-힯]/;

const STOP = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "is", "are", "was", "were", "be", "for", "on", "it", "this", "that", "with", "as",
  "at", "by", "from", "i", "you", "me", "my", "we", "our", "your", "do", "does", "did", "can", "could", "please", "what", "how", "why",
]);
const CJK_STOP = new Set(["的", "了", "是", "我", "你", "他", "她", "在", "和", "與", "及", "嗎", "呢", "吧", "啊", "也", "就", "都", "而", "請", "幫"]);

/** Tokens with term frequencies. CJK runs become unigrams + bigrams; Latin text becomes lower-cased words. */
export function termFreq(text: string): Map<string, number> {
  const tf = new Map<string, number>();
  const add = (t: string) => tf.set(t, (tf.get(t) ?? 0) + 1);
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(/[a-z0-9][a-z0-9_\-.']*[a-z0-9]|[a-z0-9]/g)) {
    const w = m[0].replace(/^[.']+|[.']+$/g, "");
    if (w.length >= 2 && !STOP.has(w)) add(w);
  }
  const runs = lower.match(/[㐀-鿿豈-﫿぀-ヿ가-힯]+/g) ?? [];
  for (const run of runs) {
    const chars = [...run];
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i]!;
      if (!CJK_STOP.has(c)) add(c);
      if (i + 1 < chars.length) add(c + chars[i + 1]);
    }
  }
  return tf;
}

export function tokenSet(text: string, max = 400): string[] {
  return [...termFreq(text).entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([t]) => t);
}

/** Okapi BM25 over an in-memory candidate set. */
export function bm25(query: string, docs: { id: string; text: string }[], k1 = 1.2, b = 0.75): Map<string, number> {
  const q = [...termFreq(query).keys()];
  const tfs = docs.map((d) => ({ id: d.id, tf: termFreq(d.text), len: [...d.text].length }));
  const avg = tfs.reduce((s, d) => s + d.len, 0) / Math.max(1, tfs.length);
  const df = new Map<string, number>();
  for (const t of q) df.set(t, tfs.filter((d) => d.tf.has(t)).length);
  const N = tfs.length;
  const scores = new Map<string, number>();
  for (const d of tfs) {
    let s = 0;
    for (const t of q) {
      const f = d.tf.get(t);
      if (!f) continue;
      const n = df.get(t) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      s += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / Math.max(1, avg))));
    }
    scores.set(d.id, s);
  }
  return scores;
}

export function scriptProfile(text: string) {
  let cjk = 0,
    kana = 0,
    hangul = 0,
    latin = 0;
  for (const ch of text) {
    if (CJK.test(ch)) cjk++;
    else if (KANA.test(ch)) kana++;
    else if (HANGUL.test(ch)) hangul++;
    else if (/[a-zA-Z]/.test(ch)) latin++;
  }
  return { cjk, kana, hangul, latin, total: cjk + kana + hangul + latin };
}

/** Split into ~maxChars chunks on paragraph/sentence boundaries with a small overlap. */
export function chunkText(text: string, maxChars = 900, overlap = 120): string[] {
  const clean = text.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const paras = clean.split(/\n\n+/);
  const chunks: string[] = [];
  let cur = "";
  const pushCur = () => {
    if (cur.trim()) chunks.push(cur.trim());
    cur = cur.slice(Math.max(0, cur.length - overlap));
  };
  for (const p of paras) {
    if (p.length > maxChars) {
      for (const s of p.split(/(?<=[。！？.!?；;])\s*/)) {
        if ((cur + s).length > maxChars) pushCur();
        cur += s;
      }
      cur += "\n\n";
      continue;
    }
    if ((cur + p).length > maxChars) pushCur();
    cur += `${p}\n\n`;
  }
  if (cur.trim() && (!chunks.length || !chunks[chunks.length - 1]!.endsWith(cur.trim()))) chunks.push(cur.trim());
  return chunks;
}
