import { chineseScript } from "../core/localization.js";
import { runPython, type SandboxOptions } from "../tools/sandbox.js";
import { extractPython } from "../core/verification.js";

/**
 * Programmatic graders — deterministic, no model-as-judge. Each returns pass/fail and
 * a human-readable reason that is stored with the result.
 */
export type Grader =
  | { type: "numeric"; answer: number; tolerance?: number }
  | { type: "choice"; answer: string }
  | { type: "contains_any"; any: string[]; caseSensitive?: boolean }
  | { type: "contains_all"; all: string[]; caseSensitive?: boolean }
  | { type: "regex"; pattern: string; flags?: string }
  | { type: "json_keys"; keys: string[] }
  | { type: "max_words"; max: number }
  | { type: "bullets"; count: number }
  | { type: "ends_with"; suffix: string }
  | { type: "traditional_chinese"; minChars: number }
  | { type: "python_tests"; tests: string }
  | { type: "all"; of: Grader[] };

export interface GradeResult {
  passed: boolean;
  reason: string;
}

function lastNumber(text: string): number | null {
  const cleaned = text.replace(/(\d),(?=\d{3}\b)/g, "$1").replace(/\\frac\{(-?\d+)\}\{(\d+)\}/g, (_m, a, b) => String(Number(a) / Number(b)));
  const lines = cleaned.trim().split("\n").filter((l) => l.trim());
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 3); i--) {
    const nums = lines[i]!.match(/-?\d+(?:\.\d+)?(?:\/\d+)?/g);
    if (nums?.length) {
      const n = nums[nums.length - 1]!;
      if (n.includes("/")) {
        const [a, b] = n.split("/").map(Number) as [number, number];
        return a / b;
      }
      return Number(n);
    }
  }
  return null;
}

export async function grade(g: Grader, output: string, sandbox: SandboxOptions): Promise<GradeResult> {
  const text = output.trim();
  switch (g.type) {
    case "numeric": {
      const n = lastNumber(text);
      const tol = g.tolerance ?? 1e-6;
      if (n === null) return { passed: false, reason: "找不到數值答案" };
      const ok = Math.abs(n - g.answer) <= tol * Math.max(1, Math.abs(g.answer));
      return { passed: ok, reason: `答案 ${n}，正解 ${g.answer}` };
    }
    case "choice": {
      const m = text.match(/(?:答案|answer|選|選項|option)?\s*[:：]?\s*\(?([A-D])\)?\s*[.。]?\s*$/im) ?? text.match(/\b([A-D])\b(?![\s\S]*\b[A-D]\b)/);
      const got = m?.[1]?.toUpperCase() ?? null;
      return { passed: got === g.answer, reason: `選擇 ${got ?? "無"}，正解 ${g.answer}` };
    }
    case "contains_any": {
      const t = g.caseSensitive ? text : text.toLowerCase();
      const hit = g.any.find((a) => t.includes(g.caseSensitive ? a : a.toLowerCase()));
      return { passed: !!hit, reason: hit ? `包含「${hit}」` : `未包含任何：${g.any.join(" / ")}` };
    }
    case "contains_all": {
      const t = g.caseSensitive ? text : text.toLowerCase();
      const missing = g.all.filter((a) => !t.includes(g.caseSensitive ? a : a.toLowerCase()));
      return { passed: !missing.length, reason: missing.length ? `缺少：${missing.join("、")}` : "全部包含" };
    }
    case "regex": {
      const ok = new RegExp(g.pattern, g.flags).test(text);
      return { passed: ok, reason: ok ? "符合格式" : `不符合 /${g.pattern}/` };
    }
    case "json_keys": {
      const raw = text.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1] ?? text;
      try {
        const j = JSON.parse(raw.trim()) as Record<string, unknown>;
        const missing = g.keys.filter((k) => !(k in j));
        return { passed: !missing.length, reason: missing.length ? `JSON 缺少鍵：${missing.join(", ")}` : "有效 JSON 且鍵完整" };
      } catch {
        return { passed: false, reason: "不是有效的 JSON" };
      }
    }
    case "max_words": {
      const words = text.split(/\s+/).filter(Boolean).length;
      return { passed: words <= g.max, reason: `${words} 個字（上限 ${g.max}）` };
    }
    case "bullets": {
      const n = text.split("\n").filter((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l)).length;
      return { passed: n === g.count, reason: `${n} 個項目（需要 ${g.count}）` };
    }
    case "ends_with": {
      const ok = text.replace(/[\s*_`]+$/g, "").endsWith(g.suffix);
      return { passed: ok, reason: ok ? "結尾正確" : `未以「${g.suffix}」結尾` };
    }
    case "traditional_chinese": {
      const han = [...text].filter((c) => /[㐀-鿿]/.test(c)).length;
      const s = chineseScript(text);
      const ok = han >= g.minChars && s.simplified === 0;
      return { passed: ok, reason: `${han} 個漢字；疑似簡體字 ${s.simplified} 個` };
    }
    case "python_tests": {
      const code = extractPython(text) ?? (/\bdef\s+\w+\(/.test(text) ? text : null);
      if (!code) return { passed: false, reason: "沒有找到 Python 程式碼" };
      const r = await runPython(`${code}\n\n# ---- hidden tests ----\n${g.tests}\nprint("ALL_TESTS_PASSED")`, sandbox);
      const ok = r.exitCode === 0 && r.stdout.includes("ALL_TESTS_PASSED");
      return { passed: ok, reason: ok ? "通過所有隱藏測試" : r.timedOut ? "逾時" : `測試失敗：${(r.stderr || r.stdout).trim().split("\n").at(-1)?.slice(0, 160) ?? ""}` };
    }
    case "all": {
      const results = await Promise.all(g.of.map((x) => grade(x, output, sandbox)));
      return { passed: results.every((r) => r.passed), reason: results.map((r) => r.reason).join("；") };
    }
  }
}
