import type { TaskProfileSummary } from "@synthesis/schemas";
import type { Dimension } from "../gateway/catalog.js";
import { detectLocale, type Locale } from "./localization.js";

/**
 * Intent Engine — deterministic task profiling.
 *
 * A rule-based classifier (bilingual zh/en patterns + attachment signals) that runs
 * locally in microseconds and never sends user content anywhere. It looks for what
 * the user is trying to achieve (not single keywords): several weak signals combine
 * into task types and a complexity estimate. Its output only steers routing; it never
 * changes what the user asked.
 */

export type TaskType =
  | "chat"
  | "translation"
  | "factual"
  | "math"
  | "coding"
  | "writing"
  | "analysis"
  | "long_document"
  | "image_understanding"
  | "image_generation"
  | "video_analysis"
  | "research"
  | "data_analysis"
  | "personal"
  | "current_info";

export interface AttachmentSignal {
  kind: "image" | "document" | "video" | "audio" | "other";
  mediaType: string;
  chars: number;
}

export interface TaskProfile extends TaskProfileSummary {
  taskTypes: TaskType[];
  primaryType: TaskType;
  locale: Locale;
  /** Weights over capability dimensions used by the router. */
  weights: Partial<Record<Dimension, number>>;
  rememberRequest: string | null;
  estimatedInputChars: number;
}

const P: Record<Exclude<TaskType, "chat" | "long_document" | "image_understanding" | "video_analysis">, RegExp[]> = {
  translation: [/翻譯|翻成|譯成|译成|翻译|translate|translation|英翻中|中翻英/i],
  factual: [/是什麼|是什么|是誰|是谁|什麼是|多少|哪裡|哪个|哪個|when did|who is|what is|where is|how many|定義|定义/i],
  math: [
    /\d\s*[-+*/×÷^]\s*\d/,
    /計算|计算|方程|方程式|積分|积分|微分|導數|导数|機率|概率|機率|證明|证明|求解|解題|幾何|几何|矩陣|矩阵|行列式|極限|极限|級數|级数/,
    /\b(solve|equation|integral|derivative|probability|prove|theorem|matrix|eigen|limit|calculate|compute)\b/i,
    /[∫∑√π≤≥≠∞]|\\frac|\\int|\\sum/,
  ],
  coding: [
    /```|\bfunction\b|\bdef \w+\(|\bclass \w+|=>|console\.log|import \w+ from|#include/,
    /程式|程序|代碼|代码|程式碼|除錯|调试|debug|bug|編譯|编译|報錯|报错|錯誤訊息|stack ?trace|exception|API|SQL|regex|正則|正则/i,
    /\b(python|javascript|typescript|java|rust|golang|c\+\+|react|node\.?js|docker|kubernetes|git)\b/i,
  ],
  writing: [/寫一篇|写一篇|文章|作文|essay|email|信件|書信|潤飾|润色|改寫|改写|rewrite|proofread|摘要|summari[sz]e|大綱|大纲|報告|报告|講稿|演講稿|文案/i],
  analysis: [/分析|比較|比较|評估|评估|優缺點|优缺点|為什麼|为什么|原因|影響|影响|觀點|观点|哲學|哲学|社會學|社会学|心理學|心理学|analy[sz]e|compare|evaluate|trade-?off|implication/i],
  image_generation: [
    /(畫|画|生成|產生|产生|製作|制作|設計|设计|繪製|绘制).{0,24}(圖|图|插畫|插画|海報|海报|logo|圖示|图标|頭像|头像|照片|圖片|图片|立繪|立绘)/i,
    /(畫|画)(一|個|个|張|张|幅)/,
    /\b(draw|illustrat|generate an? (image|picture|illustration)|make an? (image|poster|logo))/i,
  ],
  research: [/研究|文獻|文献|論文|论文|學術|学术|引用|來源|来源|查證|查证|deep research|literature|papers?|citations?|sources?|survey/i],
  data_analysis: [/資料分析|数据分析|統計|统计|迴歸|回归|圖表|图表|csv|excel|dataset|regression|plot|chart|平均值|標準差|标准差/i],
  personal: [/我的(文件|筆記|笔记|行程|待辦|待办|資料|资料)|待辦事項|整理我|my (notes|files|documents|schedule|todo)/i],
  current_info: [/最新|今天|今日|現在|现在|目前|即時|实时|新聞|新闻|股價|股价|天氣|天气|匯率|汇率|latest|today|current|right now|news|weather|exchange rate/i],
};

const REMEMBER = /^(?:請|请)?(?:幫我)?(?:記住|记住|記得|记得|記下|记下)[:：，, ]*(.+)$|^(?:please )?remember(?: that)?[:, ]+(.+)$/i;

const WEIGHTS: Record<TaskType, Partial<Record<Dimension, number>>> = {
  chat: { general: 0.6, instruction_following: 0.4 },
  translation: { general: 0.3, writing: 0.3, chinese: 0.3, instruction_following: 0.1 },
  factual: { general: 0.7, reasoning: 0.3 },
  math: { math: 0.55, reasoning: 0.35, general: 0.1 },
  coding: { coding: 0.6, reasoning: 0.25, instruction_following: 0.15 },
  writing: { writing: 0.6, instruction_following: 0.25, general: 0.15 },
  analysis: { reasoning: 0.5, writing: 0.25, general: 0.25 },
  long_document: { long_context: 0.6, reasoning: 0.2, writing: 0.2 },
  image_understanding: { vision: 0.7, reasoning: 0.3 },
  image_generation: { creativity: 0.6, instruction_following: 0.4 },
  video_analysis: { vision: 0.6, reasoning: 0.4 },
  research: { reasoning: 0.4, writing: 0.3, tool_use: 0.3 },
  data_analysis: { math: 0.3, coding: 0.3, reasoning: 0.2, tool_use: 0.2 },
  personal: { general: 0.5, long_context: 0.2, instruction_following: 0.3 },
  current_info: { tool_use: 0.5, general: 0.5 },
};

export function profileTask(text: string, attachments: AttachmentSignal[] = []): TaskProfile {
  const t = text.trim();
  const types = new Set<TaskType>();
  const hits: Partial<Record<TaskType, number>> = {};
  for (const [type, patterns] of Object.entries(P) as [TaskType, RegExp[]][]) {
    const n = patterns.filter((re) => re.test(t)).length;
    if (n) hits[type] = n;
  }
  // A single weak math hit inside an otherwise coding request is usually code (e.g. "a + 1").
  if (hits.math === 1 && (hits.coding ?? 0) >= 2 && !/計算|计算|solve|方程|積分/.test(t)) delete hits.math;
  for (const k of Object.keys(hits) as TaskType[]) types.add(k);

  const docChars = attachments.filter((a) => a.kind === "document").reduce((s, a) => s + a.chars, 0);
  if (attachments.some((a) => a.kind === "image")) types.add(hits.image_generation ? "image_generation" : "image_understanding");
  if (attachments.some((a) => a.kind === "video")) types.add("video_analysis");
  if (attachments.some((a) => /csv|spreadsheet|excel/.test(a.mediaType))) types.add("data_analysis");
  if (docChars > 20_000) types.add("long_document");
  if (types.size === 0) types.add("chat");

  // Priority order for the primary type: the most specific/demanding signal wins.
  const order: TaskType[] = [
    "video_analysis", "image_generation", "image_understanding", "long_document", "data_analysis", "math", "coding",
    "research", "translation", "current_info", "analysis", "writing", "personal", "factual", "chat",
  ];
  const primaryType = order.find((o) => types.has(o)) ?? "chat";

  // Complexity: length, number of asks, demanding verbs, structure.
  const chars = [...t].length;
  const asks = (t.match(/[?？]/g) ?? []).length + (t.match(/^\s*(\d+[.)、]|[-*•])\s+/gm) ?? []).length;
  const demanding = /證明|证明|推導|推导|設計.*架構|设计.*架构|完整|全面|深入|系統性|系统性|從.*角度|从.*角度|prove|derive|architecture|comprehensive|in-depth|step by step|逐步/i.test(t);
  let complexity = 0.15 + Math.min(0.3, chars / 1500) + Math.min(0.2, asks * 0.05) + (demanding ? 0.2 : 0) + Math.min(0.15, (types.size - 1) * 0.05);
  if (primaryType === "math" || primaryType === "coding") complexity += 0.1;
  if (/證明|证明|推導|推导|\bprove\b|\bderive\b|proof/i.test(t)) complexity += 0.1;
  if (primaryType === "chat" && chars < 40) complexity = Math.min(complexity, 0.15);
  complexity = Math.round(Math.min(1, complexity) * 100) / 100;

  const needs: string[] = [];
  if (types.has("image_understanding") || types.has("video_analysis")) needs.push("vision");
  if (types.has("image_generation")) needs.push("image_generation");
  if (types.has("math") || types.has("data_analysis")) needs.push("code_execution");
  if (types.has("research") || types.has("current_info")) needs.push("web");
  if (types.has("long_document")) needs.push("long_context");

  const weights: Partial<Record<Dimension, number>> = {};
  const all = [...types];
  for (const ty of all) {
    const w = WEIGHTS[ty];
    const share = ty === primaryType ? 0.6 : 0.4 / Math.max(1, all.length - 1);
    for (const [d, v] of Object.entries(w) as [Dimension, number][]) weights[d] = (weights[d] ?? 0) + v * (all.length === 1 ? 1 : share);
  }
  const locale = detectLocale(t);
  if (locale === "zh-TW" || locale === "zh-CN" || locale === "zh-HK") weights.chinese = (weights.chinese ?? 0) + 0.15;

  const rm = t.match(REMEMBER);
  const rememberRequest = rm ? (rm[1] ?? rm[2] ?? "").trim() || null : null;

  return {
    taskTypes: all,
    primaryType,
    complexity,
    language: locale,
    locale,
    needs,
    sensitivity: "none",
    sensitiveSignals: [],
    weights,
    rememberRequest,
    estimatedInputChars: chars + docChars,
  };
}
