import type { VerificationResult } from "@synthesis/schemas";
import { evaluateExpression } from "../tools/registry.js";
import { runPython, type SandboxOptions } from "../tools/sandbox.js";

/**
 * Verification Engine. Model agreement is not proof, so numeric claims are checked
 * with tools whose results do not depend on a language model:
 *
 *  1. Deterministic arithmetic: explicit expressions in the question (e.g. "17×23",
 *     "(3+4)^2/7") are evaluated with a high-precision math engine and the answer is
 *     checked for the computed value.
 *  2. Independent program check: a model writes a short Python script that recomputes
 *     the result; the script is executed in the sandbox and its printed verdict is used.
 *     The *computation* is real; a failing or unparsable script yields "inconclusive".
 */

const OPS = /[-+*/^×÷·]/;

function normalizeExpr(s: string): string {
  return s
    .replace(/[×·]/g, "*")
    .replace(/÷/g, "/")
    .replace(/[（]/g, "(")
    .replace(/[）]/g, ")")
    .replace(/，/g, ",")
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Extract explicit arithmetic expressions such as "17 * 23" or "(12.5+7)^2 / 3". */
export function extractExpressions(question: string): string[] {
  const candidates = question.match(/[(（]?\s*-?\d[\d,.]*(?:\s*[-+*/^×÷·]\s*[(（]?\s*-?\d[\d,.]*\s*[)）]?)+\s*[)）]?/g) ?? [];
  const out: string[] = [];
  for (const c of candidates) {
    const e = normalizeExpr(c);
    if (!OPS.test(e) || /^\d{4}-\d{1,2}(-\d{1,2})?$/.test(e)) continue; // skip dates like 2026-11-28
    if (/^\d+\/\d+$/.test(e) && question.includes(`${e}/`)) continue;
    const opens = (e.match(/\(/g) ?? []).length;
    const closes = (e.match(/\)/g) ?? []).length;
    const balanced = opens === closes ? e : opens > closes ? e + ")".repeat(opens - closes) : e.replace(/\)+$/, "");
    out.push(balanced);
  }
  return [...new Set(out)].slice(0, 5);
}

function numericForms(value: string): string[] {
  const n = Number(value);
  if (!Number.isFinite(n)) return [value];
  const forms = new Set<string>([value, String(n)]);
  if (Number.isInteger(n)) forms.add(n.toLocaleString("en-US"));
  else for (const d of [1, 2, 3, 4, 6]) forms.add(n.toFixed(d).replace(/0+$/, "").replace(/\.$/, ""));
  return [...forms];
}

export function arithmeticCheck(question: string, answer: string): VerificationResult | null {
  const exprs = extractExpressions(question);
  if (!exprs.length) return null;
  const results: { expr: string; value: string; found: boolean }[] = [];
  const normalizedAnswer = answer.replace(/(\d),(?=\d{3}\b)/g, "$1");
  for (const expr of exprs) {
    let value: string;
    try {
      value = evaluateExpression(expr);
    } catch {
      continue;
    }
    const found = numericForms(value).some((f) => normalizedAnswer.includes(f) || answer.includes(f));
    results.push({ expr, value, found });
  }
  if (!results.length) return null;
  const allFound = results.every((r) => r.found);
  return {
    method: "deterministic_arithmetic",
    verdict: allFound ? "pass" : "fail",
    summary: results.map((r) => `${r.expr} = ${r.value}${r.found ? " ✓ 答案一致" : " ✗ 答案中未出現此結果"}`).join("；"),
    details: { checks: results },
  };
}

export function extractPython(text: string): string | null {
  const m = text.match(/```(?:python|py)?\s*\n([\s\S]*?)```/i);
  return m ? m[1]!.trim() : null;
}

export async function programCheck(
  question: string,
  answer: string,
  writeCode: (prompt: string) => Promise<string>,
  sandbox: SandboxOptions,
  signal?: AbortSignal,
): Promise<VerificationResult> {
  const prompt = `Problem:\n${question}\n\nProposed final answer:\n${answer.slice(0, 6000)}\n\nWrite the verification script now.`;
  let code: string | null = null;
  try {
    code = extractPython(await writeCode(prompt));
  } catch (e) {
    return { method: "sandbox_program", verdict: "inconclusive", summary: `無法產生驗證程式：${(e as Error).message}` };
  }
  if (!code) return { method: "sandbox_program", verdict: "inconclusive", summary: "驗證模型沒有產生可執行的程式碼" };
  const r = await runPython(code, sandbox, [], signal);
  const last = r.stdout.trim().split("\n").at(-1) ?? "";
  let parsed: { verdict?: string; computed?: unknown } | null = null;
  try {
    parsed = JSON.parse(last);
  } catch {
    parsed = null;
  }
  if (r.exitCode !== 0 || !parsed || (parsed.verdict !== "pass" && parsed.verdict !== "fail")) {
    return {
      method: "sandbox_program",
      verdict: "inconclusive",
      summary: r.timedOut ? "驗證程式逾時" : `驗證程式未產生有效結論（exit ${r.exitCode}）`,
      details: { code, stdout: r.stdout.slice(0, 2000), stderr: r.stderr.slice(0, 2000) },
    };
  }
  return {
    method: "sandbox_program",
    verdict: parsed.verdict,
    summary: `沙盒程式獨立計算：${typeof parsed.computed === "string" ? parsed.computed : JSON.stringify(parsed.computed)} → ${parsed.verdict === "pass" ? "與答案一致" : "與答案不一致"}`,
    details: { code, stdout: r.stdout.slice(0, 2000), networkIsolated: r.networkIsolated },
  };
}
