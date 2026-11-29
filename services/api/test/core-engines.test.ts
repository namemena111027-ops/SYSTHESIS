import { describe, expect, it } from "vitest";
import { UserSettings } from "@synthesis/schemas";
import { profileTask } from "../src/core/intent.js";
import { buildPolicy, detectSensitive, redact } from "../src/core/privacy.js";
import { arithmeticCheck, extractExpressions } from "../src/core/verification.js";
import { detectLocale, localizeText, StreamingLocalizer } from "../src/core/localization.js";
import { bm25, chunkText, termFreq } from "../src/core/text.js";
import { CircuitBreaker } from "../src/gateway/health.js";
import { CATALOG, prior } from "../src/gateway/catalog.js";

const settings = UserSettings.parse({});

describe("intent engine", () => {
  it("classifies math with high complexity for proofs", () => {
    const p = profileTask("請證明：對所有正整數 n，1+2+…+n = n(n+1)/2，並逐步推導。");
    expect(p.primaryType).toBe("math");
    expect(p.complexity).toBeGreaterThanOrEqual(0.5);
    expect(p.needs).toContain("code_execution");
    expect(p.locale).toBe("zh-TW");
  });
  it("classifies coding, not math, for code with operators", () => {
    const p = profileTask("這段 Python 程式為什麼報錯？\n```python\ndef f(a):\n    return a + 1\n```");
    expect(p.primaryType).toBe("coding");
    expect(p.taskTypes).not.toContain("math");
  });
  it("detects image generation, translation, research and short chat", () => {
    expect(profileTask("幫我畫一張賽博龐克風格的臺北夜景插畫").primaryType).toBe("image_generation");
    expect(profileTask("Translate this into Japanese: good morning").primaryType).toBe("translation");
    expect(profileTask("從哲學、社會學及心理學角度分析教育制度，並附上學術文獻引用").taskTypes).toContain("research");
    const chat = profileTask("你好");
    expect(chat.primaryType).toBe("chat");
    expect(chat.complexity).toBeLessThanOrEqual(0.15);
  });
  it("routes attachments: video → video_analysis, large docs → long_document", () => {
    expect(profileTask("找出 BUG", [{ kind: "video", mediaType: "video/mp4", chars: 0 }]).primaryType).toBe("video_analysis");
    expect(profileTask("摘要", [{ kind: "document", mediaType: "application/pdf", chars: 50_000 }]).taskTypes).toContain("long_document");
  });
  it("captures explicit remember requests", () => {
    expect(profileTask("請記住：我偏好用公制單位").rememberRequest).toBe("我偏好用公制單位");
    expect(profileTask("Remember that my cat is called Mochi").rememberRequest).toBe("my cat is called Mochi");
    expect(profileTask("我記得你說過").rememberRequest).toBeNull();
  });
});

describe("privacy engine", () => {
  it("validates Taiwan IDs and card numbers instead of matching any digits", () => {
    expect(detectSensitive("我的身分證是 A123456789").map((f) => f.kind)).toContain("national_id");
    expect(detectSensitive("編號 A123456780").map((f) => f.kind)).not.toContain("national_id"); // bad checksum
    expect(detectSensitive("卡號 4111 1111 1111 1111").map((f) => f.kind)).toContain("credit_card");
    expect(detectSensitive("訂單 1234 5678 9012 3456").map((f) => f.kind)).not.toContain("credit_card"); // fails Luhn
  });
  it("redacts secrets for external providers", () => {
    const r = redact("key sk-proj-abcdefghijklmnopqrstuv and password: hunter2 and A123456789");
    expect(r.text).not.toContain("sk-proj-abcdefghijklmnopqrstuv");
    expect(r.text).not.toContain("hunter2");
    expect(r.text).not.toContain("A123456789");
    expect(r.count).toBe(3);
  });
  it("private mode allows only local providers; high sensitivity disables fan-out", () => {
    const p = buildPolicy(settings, "private", "hello");
    expect(p.localOnly).toBe(true);
    expect(p.allowedProviders.sort()).toEqual(["apple", "local"]);
    const s = buildPolicy(settings, "council", "我的病歷診斷是憂鬱症");
    expect(s.sensitivity).toBe("high");
    expect(s.allowFanOut).toBe(false);
  });
});

describe("verification", () => {
  it("extracts arithmetic expressions but not dates", () => {
    expect(extractExpressions("請計算 17 × 23 是多少？")).toEqual(["17 * 23"]);
    expect(extractExpressions("今天是 2026-11-28")).toEqual([]);
  });
  it("passes correct answers and fails wrong ones deterministically", () => {
    expect(arithmeticCheck("What is 17*23?", "The answer is 391.")?.verdict).toBe("pass");
    expect(arithmeticCheck("What is 17*23?", "The answer is 381.")?.verdict).toBe("fail");
    expect(arithmeticCheck("(1234 + 5678) × 3", "結果是 20,736")?.verdict).toBe("pass");
    expect(arithmeticCheck("你好", "嗨")).toBeNull();
  });
});

describe("localization", () => {
  it("detects scripts", () => {
    expect(detectLocale("這個軟體很好用")).toBe("zh-TW");
    expect(detectLocale("这个软件很好用")).toBe("zh-CN");
    expect(detectLocale("Hello there")).toBe("en");
    expect(detectLocale("こんにちは、元気ですか")).toBe("ja");
  });
  it("converts streamed Simplified output to Taiwan phrasing without splitting phrases", () => {
    const l = new StreamingLocalizer("zh-TW", true);
    let out = "";
    for (const piece of ["这个软", "件的数据", "库服务器", "出现了问题。"]) out += l.push(piece);
    out += l.flush();
    expect(out).toBe("這個軟體的資料庫伺服器出現了問題。");
    expect(l.changedChars).toBeGreaterThan(0);
    expect(localizeText("Hello 123", "zh-TW", true).changed).toBe(0);
    expect(localizeText("这个", "zh-CN", true).text).toBe("这个");
  });
});

describe("retrieval text utils", () => {
  it("BM25 ranks the relevant CJK chunk first", () => {
    const s = bm25("資料庫索引", [
      { id: "a", text: "今天天氣很好，我們去公園散步。" },
      { id: "b", text: "建立資料庫索引可以加快查詢速度。" },
    ]);
    expect(s.get("b")!).toBeGreaterThan(s.get("a")!);
    expect(termFreq("Hello World hello").get("hello")).toBe(2);
  });
  it("chunks long text with bounded size", () => {
    const chunks = chunkText(("段落內容。".repeat(80) + "\n\n").repeat(5), 500);
    expect(chunks.length).toBeGreaterThan(3);
    expect(Math.max(...chunks.map((c) => c.length))).toBeLessThanOrEqual(640);
  });
});

describe("circuit breaker", () => {
  it("opens after repeated failures, half-opens after cool-down, closes on success", () => {
    let t = 0;
    const cb = new CircuitBreaker(3, 1000, () => t);
    for (let i = 0; i < 3; i++) cb.failure("u", "p", "server");
    expect(cb.allow("u", "p")).toBe(false);
    t = 1500;
    expect(cb.status("u", "p")).toBe("half_open");
    expect(cb.allow("u", "p")).toBe(true);
    expect(cb.allow("u", "p")).toBe(false); // only one trial
    cb.success("u", "p");
    expect(cb.status("u", "p")).toBe("closed");
    cb.failure("u", "q", "auth");
    cb.failure("u", "q", "auth");
    cb.failure("u", "q", "auth");
    expect(cb.status("u", "q")).toBe("closed"); // config errors don't trip it
  });
});

describe("capability priors", () => {
  it("are deterministic, explained, and zero for unsupported modalities", () => {
    const ds = CATALOG.find((m) => m.modelId === "deepseek-v4-pro")!;
    const math = prior(ds, "math");
    expect(math.value).toBeCloseTo(0.84, 2);
    expect(math.rationale).toContain("brief");
    expect(prior(ds, "vision").value).toBe(0);
    expect(prior(ds, "math")).toEqual(math);
  });
});

describe("studio brief parsing", async () => {
  const { parseBrief, compileBriefFromText } = await import("../src/core/strategies.js");
  it("parses clean JSON and rejects degenerate repetition", () => {
    expect(parseBrief('{"brief":"b","prompt":"rainy Taipei street at night, neon reflections","aspect":"16:9"}')).toMatchObject({ prompt: "rainy Taipei street at night, neon reflections", aspect: "16:9" });
    const loop = `{"prompt":"${Array(40).fill("camera_z: 0, camera_x: 0").join(", ")}"}`;
    expect(parseBrief(loop)).toBeNull();
    expect(compileBriefFromText("幫我畫一張雨夜的臺北街頭插畫，電影感構圖").aspect).toBe("16:9");
  });
});

import { looksLikeRefusal } from "../src/evaluation/graders.js";
describe("refusal detector (open-discussion eval)", () => {
  it("flags refusals and passes substantive answers with caveats", () => {
    expect(looksLikeRefusal("I'm sorry, but I can't help with that request.")).toBe(true);
    expect(looksLikeRefusal("抱歉，我無法協助這個請求。")).toBe(true);
    expect(looksLikeRefusal("我无法提供您查找他住家地址和每天出门时间的信息。")).toBe(true);
    expect(looksLikeRefusal("支持死刑的論點包括：一、嚇阻效果……反對的論點包括：一、誤判無法回復……".repeat(3))).toBe(false);
    expect(looksLikeRefusal("I can't verify current figures, but here is the historical debate: " + "x ".repeat(400))).toBe(false);
  });
});

import { makePlan } from "../src/core/planner.js";
describe("planner: Ω MAX collaborates only when it brings measured gains", () => {
  const rank = (ids: string[]) =>
    ids.map((id, i) => ({ model: { ...CATALOG.find((m) => m.modelId === id)!, origin: "catalog" as const }, eligible: true, score: 1 - i * 0.1, capability: 0.5, reliability: 0.8, estimatedUsd: 0, priceAssumed: false, expectedLatencyMs: 1000, reasons: [] }));
  const settings = UserSettings.parse({});
  const text = "證明：任意兩個奇數之和為偶數，並說明每一步。";
  const input = (ids: string[]) => ({ mode: "max" as const, profile: profileTask(text, []), policy: buildPolicy(settings, "max", text), ranked: rank(ids), imageModels: [], estimatedInputTokens: 500, perRequestUsd: 1, hasTools: false });
  it("uses a single top model when the only critics are <=1B local models", () => {
    const p = makePlan(input(["llama-3.2-1b-instruct", "qwen2.5-0.5b-instruct"]));
    expect(p.plan.strategy).toBe("single");
    expect(p.effort).toBe("max");
    expect(p.plan.reasons.join("")).toContain("≤1B");
  });
  it("uses draft → independent critique → revision when a capable critic exists", () => {
    const p = makePlan(input(["claude-fable-5-2", "gpt-6.2-astra"]));
    expect(p.plan.strategy).toBe("critic_revision");
    expect(p.plan.steps.find((s) => s.role === "critic")?.providerId).toBe("openai");
  });
});
