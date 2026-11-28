import type { ModeId, UserSettings } from "@synthesis/schemas";
import { PROVIDERS } from "../gateway/providers.js";

/**
 * Privacy Engine — runs entirely locally, before any routing decision.
 *
 * 1. Detects sensitive data (validated patterns, not just keywords).
 * 2. Derives the data policy for this request: which providers may receive data,
 *    whether multi-provider collaboration is allowed, whether memories may be shared.
 * 3. Redacts secrets/identifiers before anything is sent to an external provider
 *    (data minimisation). Local providers receive the original text.
 */

export interface SensitiveFinding {
  kind: "national_id" | "credit_card" | "secret" | "private_key" | "email" | "phone" | "health" | "financial" | "credential_word";
  label: string;
  severity: "high" | "low";
  redactable: boolean;
}

export interface DataPolicy {
  privacyMode: UserSettings["privacyMode"];
  localOnly: boolean;
  allowedProviders: string[];
  /** Multi-provider fan-out (Council) allowed? Disabled for high-sensitivity content. */
  allowFanOut: boolean;
  redactForExternal: boolean;
  shareMemoryExternally: boolean;
  sensitivity: "none" | "low" | "high";
  findings: SensitiveFinding[];
  notes: string[];
}

function twIdValid(id: string): boolean {
  const letters = "ABCDEFGHJKLMNPQRSTUVXYWZIO";
  const n = letters.indexOf(id[0]!) + 10;
  if (n < 10) return false;
  const digits = [Math.floor(n / 10), n % 10, ...id.slice(1).split("").map(Number)];
  const w = [1, 9, 8, 7, 6, 5, 4, 3, 2, 1, 1];
  return digits.reduce((s, d, i) => s + d * w[i]!, 0) % 10 === 0;
}

function luhn(num: string): boolean {
  const d = num.replace(/\D/g, "");
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let x = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) {
      x *= 2;
      if (x > 9) x -= 9;
    }
    sum += x;
  }
  return sum % 10 === 0;
}

const SECRET_PATTERNS: { re: RegExp; label: string }[] = [
  { re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}\b/g, label: "API 金鑰" },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, label: "AWS 存取金鑰" },
  { re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, label: "GitHub 權杖" },
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/g, label: "Google API 金鑰" },
  { re: /\bxox[abpr]-[A-Za-z0-9-]{10,}\b/g, label: "Slack 權杖" },
  { re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, label: "JWT" },
];
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
const TW_ID = /\b[A-Z][12]\d{8}\b/g;
const CARD = /\b(?:\d[ -]?){13,19}\b/g;
const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PHONE = /(?:\+886[- ]?9\d{2}[- ]?\d{3}[- ]?\d{3}|\b09\d{2}[- ]?\d{3}[- ]?\d{3}\b|\+\d{1,3}[- ]?\(?\d{2,4}\)?[- ]?\d{3,4}[- ]?\d{3,4})/g;
const HEALTH = /病歷|病历|診斷|诊断|處方|处方|用藥|用药|憂鬱症|抑郁症|焦慮症|癌症|HIV|愛滋|艾滋|懷孕|怀孕|medical record|diagnos|prescription|depression|therapy session/i;
const FINANCIAL = /銀行帳號|银行账号|帳戶餘額|账户余额|存款|薪資|薪资|月薪|年薪|信用卡帳單|報稅|报税|bank account|salary|tax return|routing number|IBAN/i;
const CREDENTIAL_WORD = /(?:password|passwd|密碼|密码)\s*[:=：]\s*\S+/i;

export function detectSensitive(text: string): SensitiveFinding[] {
  const f: SensitiveFinding[] = [];
  if (PRIVATE_KEY.test(text)) f.push({ kind: "private_key", label: "私鑰", severity: "high", redactable: true });
  PRIVATE_KEY.lastIndex = 0;
  for (const p of SECRET_PATTERNS) {
    if (p.re.test(text)) f.push({ kind: "secret", label: p.label, severity: "high", redactable: true });
    p.re.lastIndex = 0;
  }
  if ([...text.matchAll(TW_ID)].some((m) => twIdValid(m[0]))) f.push({ kind: "national_id", label: "身分證字號", severity: "high", redactable: true });
  if ([...text.matchAll(CARD)].some((m) => luhn(m[0]))) f.push({ kind: "credit_card", label: "信用卡號", severity: "high", redactable: true });
  if (CREDENTIAL_WORD.test(text)) f.push({ kind: "credential_word", label: "密碼", severity: "high", redactable: true });
  if (EMAIL.test(text)) f.push({ kind: "email", label: "電子郵件地址", severity: "low", redactable: false });
  EMAIL.lastIndex = 0;
  if (PHONE.test(text)) f.push({ kind: "phone", label: "電話號碼", severity: "low", redactable: false });
  PHONE.lastIndex = 0;
  if (HEALTH.test(text)) f.push({ kind: "health", label: "健康資訊", severity: "high", redactable: false });
  if (FINANCIAL.test(text)) f.push({ kind: "financial", label: "財務資訊", severity: "low", redactable: false });
  return f;
}

/** Replace secrets and identifiers with labelled placeholders (for external providers only). */
export function redact(text: string): { text: string; count: number } {
  let count = 0;
  let out = text.replace(PRIVATE_KEY, () => {
    count++;
    return "[已遮蔽：私鑰]";
  });
  for (const p of SECRET_PATTERNS) {
    out = out.replace(p.re, () => {
      count++;
      return `[已遮蔽：${p.label}]`;
    });
  }
  out = out.replace(TW_ID, (m) => (twIdValid(m) ? (count++, "[已遮蔽：身分證字號]") : m));
  out = out.replace(CARD, (m) => (luhn(m) ? (count++, "[已遮蔽：信用卡號]") : m));
  out = out.replace(/((?:password|passwd|密碼|密码)\s*[:=：]\s*)\S+/gi, (_m, pre: string) => {
    count++;
    return `${pre}[已遮蔽]`;
  });
  return { text: out, count };
}

export function buildPolicy(settings: UserSettings, mode: ModeId, text: string, extra: { projectIsolated?: boolean; temporary?: boolean } = {}): DataPolicy {
  const findings = detectSensitive(text);
  const sensitivity: DataPolicy["sensitivity"] = findings.some((f) => f.severity === "high") ? "high" : findings.length ? "low" : "none";
  const privacyMode = mode === "private" || mode === "offline" ? "private" : extra.temporary ? "temporary" : settings.privacyMode;
  const localOnly = privacyMode === "private";
  const all = PROVIDERS.map((p) => p.id);
  let allowed = settings.allowedProviders ?? all;
  if (privacyMode === "restricted" && settings.allowedProviders === null) allowed = PROVIDERS.filter((p) => p.local).map((p) => p.id);
  if (localOnly) allowed = PROVIDERS.filter((p) => p.local).map((p) => p.id);
  const notes: string[] = [];
  if (localOnly) notes.push(mode === "offline" ? "Ω Offline：只用本地模型與本地工具，不連任何外部網路。" : "私密模式：僅使用本地模型，不向外部服務傳送任何內容。");
  if (sensitivity === "high" && !localOnly) {
    notes.push(`偵測到敏感資料（${findings.filter((f) => f.severity === "high").map((f) => f.label).join("、")}）：限制為單一提供者，外送前遮蔽可遮蔽的項目，優先使用本地模型。`);
  }
  return {
    privacyMode,
    localOnly,
    allowedProviders: allowed,
    allowFanOut: sensitivity !== "high",
    redactForExternal: sensitivity === "high",
    shareMemoryExternally: settings.memoryToExternal && !localOnly,
    sensitivity,
    findings,
    notes,
  };
}
