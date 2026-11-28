import type { ContentPart, PlanStep, StepRole, ToolCallPart } from "@synthesis/schemas";
import type { Db } from "../db/index.js";
import type { ModelGateway } from "../gateway/gateway.js";
import { getProvider } from "../gateway/providers.js";
import type { RegistryModel } from "../gateway/registry.js";
import type { Effort, RunMessage } from "../gateway/types.js";
import { newId, truncate } from "../lib/util.js";
import { getTool, toSpec, type ToolContext, type ToolDefinition } from "../tools/registry.js";
import type { ArtifactStore } from "./artifacts.js";
import { callWithFallback, type CallEnv } from "./call.js";
import { localizeText } from "./localization.js";
import type { PlanOutput } from "./planner.js";
import { executeGraph, type ApprovalBroker, type Run } from "./run.js";
import { arithmeticCheck } from "./verification.js";

export interface StrategyContext {
  run: Run;
  env: CallEnv;
  planned: PlanOutput;
  messages: RunMessage[];
  userText: string;
  effort: Effort;
  systemFor: (role: StepRole, model: RegistryModel, tools?: string[]) => string;
  tools: ToolDefinition[];
  toolCtx: ToolContext;
  approvals: ApprovalBroker;
  db: Db;
  artifacts: ArtifactStore;
  gateway: ModelGateway;
  maxToolSteps: number;
}

const step = (c: StrategyContext, id: string) => c.planned.plan.steps.find((s) => s.id === id)!;
const user = (text: string): RunMessage => ({ role: "user", content: [{ type: "text", text }] });
const assistant = (text: string): RunMessage => ({ role: "assistant", content: [{ type: "text", text }] });

function announce(c: StrategyContext, s: PlanStep, models: RegistryModel[], reason: string) {
  const m = models[0];
  if (m) c.run.emit({ type: "model.selected", stepId: s.id, providerId: m.providerId, modelId: m.modelId, displayName: m.displayName, reason });
}

/* ───────────────────────── single ───────────────────────── */
export async function runSingle(c: StrategyContext) {
  const s = step(c, "answer");
  const cands = c.planned.candidatesFor("answer");
  announce(c, s, cands, "路由分數最高的合格模型");
  await executeGraph(c.run, [
    {
      step: s,
      run: async () =>
        (await callWithFallback(c.run, c.env, cands, { step: s, system: c.systemFor("answer", cands[0]!), messages: c.messages, effort: c.effort, target: "response" })).text,
    },
  ]);
}

/* ───────────────────────── critic → revision ───────────────────────── */
export function criticFoundIssues(critique: string): boolean {
  const t = critique.trim();
  if (/^NO_ISSUES\b/i.test(t) || (/\bNO_ISSUES\b/.test(t) && t.length < 120)) return false;
  return /\[(high|medium)\]|嚴重|錯誤|incorrect|wrong|missing|遺漏|不正確|\bhigh\b|\bmedium\b/i.test(t);
}

export async function runCriticRevision(c: StrategyContext) {
  const [sDraft, sCritic, sRevise] = [step(c, "draft"), step(c, "critic"), step(c, "revise")];
  const draftC = c.planned.candidatesFor("draft");
  const criticC = c.planned.candidatesFor("critic");
  announce(c, sDraft, draftC, "撰寫草稿");
  announce(c, sCritic, criticC, criticC[0]?.providerId !== draftC[0]?.providerId ? "來自不同提供者的獨立批判者（降低錯誤相關性）" : "獨立批判角色");
  announce(c, sRevise, draftC, "由草稿模型依有效批評修正");
  let draftModel: RegistryModel | undefined;
  let draftReplay: RunMessage["replay"];
  await executeGraph(c.run, [
    {
      step: sDraft,
      run: async () => {
        const r = await callWithFallback(c.run, c.env, draftC, { step: sDraft, system: c.systemFor("draft", draftC[0]!), messages: c.messages, effort: c.effort, target: "step" });
        draftModel = r.model;
        draftReplay = undefined;
        return r.text;
      },
    },
    {
      step: sCritic,
      run: async (inputs) => {
        const draft = inputs.get("draft")!;
        const r = await callWithFallback(c.run, c.env, criticC, {
          step: sCritic,
          system: c.systemFor("critic", criticC[0]!),
          messages: [...c.messages.slice(0, -1), user(`${c.userText}\n\n---\nDraft answer to review:\n<draft>\n${draft}\n</draft>`)],
          effort: c.effort,
          target: "step",
        });
        return r.text;
      },
    },
    {
      step: sRevise,
      run: async (inputs) => {
        const draft = inputs.get("draft")!;
        const critique = inputs.get("critic");
        if (!critique || !criticFoundIssues(critique)) {
          c.run.emit({ type: "task.updated", taskId: sRevise.id, detail: critique ? "批判者未發現實質問題：直接採用草稿，不額外呼叫模型。" : "批判步驟失敗：採用草稿並標示未經批判。" });
          const { text, changed } = localizeText(draft, c.env.locale, c.env.convertToTraditional);
          if (changed) c.run.emit({ type: "localization.applied", method: "OpenCC s2twp（簡轉臺灣正體＋用詞）", changedChars: changed });
          c.run.respond(text);
          return draft;
        }
        const order = draftModel ? [draftModel, ...draftC.filter((m) => m !== draftModel)] : draftC;
        const r = await callWithFallback(c.run, c.env, order, {
          step: sRevise,
          system: c.systemFor("reviser", order[0]!),
          messages: [...c.messages, { ...assistant(draft), replay: draftReplay }, user(`An independent reviewer raised these points about your draft:\n<critique>\n${critique}\n</critique>\nCheck each point yourself, fix the valid ones, and write the final answer for the user.`)],
          effort: c.effort,
          target: "response",
        });
        return r.text;
      },
    },
  ]);
}

/* ───────────────────────── council (parallel ensemble) ───────────────────────── */
export async function runCouncil(c: StrategyContext) {
  const members = c.planned.plan.steps.filter((s) => s.role === "member");
  const sArb = step(c, "arbiter");
  const arbC = c.planned.candidatesFor("arbiter");
  for (const m of members) announce(c, m, c.planned.candidatesFor(m.id), "議會成員（優先選擇不同提供者以獲得獨立觀點）");
  announce(c, sArb, arbC, "能力分數最高的模型擔任仲裁");
  await executeGraph(c.run, [
    ...members.map((m) => ({
      step: m,
      optional: true,
      run: async () => {
        const cand = c.planned.candidatesFor(m.id);
        // Members run independently: none sees another's output.
        const r = await callWithFallback(c.run, c.env, cand, { step: m, system: c.systemFor("member", cand[0]!), messages: c.messages, effort: c.effort, target: "step" });
        return r.text;
      },
    })),
    {
      step: sArb,
      run: async (inputs) => {
        const answers = members.filter((m) => inputs.has(m.id)).map((m, i) => ({ label: `Analyst ${String.fromCharCode(65 + i)}`, text: inputs.get(m.id)! }));
        // Deterministic evidence for the arbiter: arithmetic checks of each analyst's answer.
        const evidence: string[] = [];
        for (const a of answers) {
          const v = arithmeticCheck(c.userText, a.text);
          if (v) evidence.push(`${a.label}: ${v.verdict.toUpperCase()} — ${v.summary}`);
        }
        if (evidence.length) {
          c.run.emit({
            type: "verification.completed",
            stepId: sArb.id,
            result: { method: "deterministic_arithmetic", verdict: evidence.every((e) => e.includes("PASS")) ? "pass" : evidence.some((e) => e.includes("PASS")) ? "inconclusive" : "fail", summary: evidence.join("；") },
          });
        }
        const body = answers.map((a) => `<analysis analyst="${a.label}">\n${a.text}\n</analysis>`).join("\n\n");
        const r = await callWithFallback(c.run, c.env, arbC, {
          step: sArb,
          system: c.systemFor("arbiter", arbC[0]!),
          messages: [
            ...c.messages.slice(0, -1),
            user(`${c.userText}\n\n---\nIndependent analyses (anonymised; order is arbitrary):\n${body}${evidence.length ? `\n\nTool-verified evidence (computed by a deterministic math engine, not a model):\n${evidence.join("\n")}` : ""}\n\nWrite the final answer now.`),
          ],
          effort: c.effort,
          target: "response",
        });
        return r.text;
      },
    },
  ]);
}

/* ───────────────────────── tool loop ───────────────────────── */
export async function runToolLoop(c: StrategyContext) {
  const s = step(c, "agent");
  const cands = c.planned.candidatesFor("agent");
  announce(c, s, cands, "支援工具呼叫且分數最高的模型");
  const available: ToolDefinition[] = [];
  for (const t of c.tools) if ((await t.available({ ...c.toolCtx, config: c.toolCtx.config })).ok) available.push(t);
  const specs = available.map(toSpec);
  await executeGraph(c.run, [
    {
      step: s,
      run: async () => {
        const convo: RunMessage[] = [...c.messages];
        let model = cands[0]!;
        let finalText = "";
        for (let i = 0; i < c.maxToolSteps; i++) {
          if (c.run.overBudget) {
            c.run.emit({ type: "budget.warning", message: "已達單次請求預算上限，停止繼續呼叫工具。", estimatedUsd: c.run.spentUsd, limitUsd: c.run.budgetUsd });
            break;
          }
          const last = i === c.maxToolSteps - 1;
          const r = await callWithFallback(c.run, c.env, [model, ...cands.filter((m) => m !== model)], {
            step: s,
            system: c.systemFor("agent", model, available.map((t) => t.name)),
            messages: convo,
            tools: last ? undefined : specs,
            effort: c.effort,
            target: "response",
          });
          model = r.model;
          finalText += r.text;
          const replay = { providerId: model.providerId, modelId: model.modelId, data: r.replay };
          if (!r.toolCalls.length) return finalText;
          if (r.text && !r.text.endsWith("\n")) c.run.respond("\n\n");
          convo.push({ role: "assistant", content: [...(r.text ? [{ type: "text" as const, text: r.text }] : []), ...r.toolCalls], replay: r.replay ? replay : undefined });
          const results: ContentPart[] = [];
          for (const call of r.toolCalls) results.push(await executeTool(c, s.id, call, available));
          convo.push({ role: "tool", content: results });
        }
        // Step limit reached: one last call without tools to summarise.
        const r = await callWithFallback(c.run, c.env, [model], {
          step: s,
          system: c.systemFor("agent", model),
          messages: [...convo, user("已達工具步數上限。請根據目前取得的結果給出最終答案，並說明還有哪些部分未完成。")],
          effort: c.effort,
          target: "response",
        });
        return finalText + r.text;
      },
    },
  ]);
}

async function executeTool(c: StrategyContext, stepId: string, call: ToolCallPart, available: ToolDefinition[]): Promise<ContentPart> {
  const tool = available.find((t) => t.name === call.name) ?? getTool(call.name);
  const t0 = Date.now();
  const id = newId("tc");
  c.run.emit({ type: "tool.started", stepId, toolCallId: call.id, name: call.name, arguments: call.arguments });
  const fail = async (error: string, status = "failed") => {
    c.run.emit({ type: "tool.failed", stepId, toolCallId: call.id, name: call.name, error });
    await c.db.query(`INSERT INTO tool_calls (id, user_id, request_id, tool_name, arguments, status, risk, result_summary, duration_ms) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [
      id, c.run.userId, c.run.requestId, call.name, JSON.stringify(call.arguments), status, tool?.risk ?? "unknown", error.slice(0, 500), Date.now() - t0,
    ]);
    return { type: "tool_result" as const, toolCallId: call.id, name: call.name, content: `Error: ${error}`, isError: true };
  };
  // The model's request is only a request: the permission system decides.
  if (!tool || !available.includes(tool)) return fail(`工具 ${call.name} 在此請求中不可用`, "denied");
  if (call.arguments._parseError) return fail("工具參數不是有效的 JSON");
  let approvalId: string | null = null;
  if (tool.requiresApproval || tool.risk === "side_effect") {
    const { id: aid, decision } = await c.approvals.request(c.run, `tool:${tool.name}`, `允許執行「${tool.title}」？`, { tool: tool.name, arguments: call.arguments });
    approvalId = aid;
    if (decision !== "approved") return fail(decision === "expired" ? "等待授權逾時" : "使用者拒絕", "denied");
  }
  try {
    const res = await Promise.race([
      tool.run(call.arguments, { ...c.toolCtx, signal: c.run.signal }),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("工具逾時（45 秒）")), 45_000)),
    ]);
    const durationMs = Date.now() - t0;
    if (res.citations?.length) c.run.emit({ type: "citations", citations: res.citations });
    for (const a of res.artifacts ?? []) {
      const ref = await c.artifacts.save(c.run.userId, { conversationId: c.run.conversationId, requestId: c.run.requestId, kind: a.mediaType.startsWith("image/") ? "image" : "file", name: a.name, mediaType: a.mediaType, fromPath: a.path, meta: { tool: tool.name } });
      c.run.emit({ type: "artifact.created", artifact: ref });
    }
    c.run.emit({ type: "tool.completed", stepId, toolCallId: call.id, name: call.name, summary: res.summary, durationMs });
    await c.db.query(`INSERT INTO tool_calls (id, user_id, request_id, tool_name, arguments, status, risk, result_summary, approval_id, duration_ms) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [
      id, c.run.userId, c.run.requestId, call.name, JSON.stringify(call.arguments), res.isError ? "error" : "succeeded", tool.risk, res.summary.slice(0, 500), approvalId, durationMs,
    ]);
    return { type: "tool_result", toolCallId: call.id, name: call.name, content: truncate(res.content, 16_000), isError: !!res.isError };
  } catch (e) {
    return fail((e as Error).message);
  }
}

/* ───────────────────────── studio ───────────────────────── */
interface Brief {
  brief: string;
  prompt: string;
  aspect?: string;
  keep?: string[];
}

/** Repetition loops (e.g. "camera_z: 0, camera_x: 0, …") are a typical small-model failure. */
function degenerate(t: string): boolean {
  const parts = t.split(/[,，\s]+/).filter(Boolean);
  if (parts.length < 12) return false;
  return new Set(parts).size / parts.length < 0.35;
}

const clean = (v: unknown) =>
  typeof v === "string" ? v.replace(/^\s*\{?\\?"?[a-z_ ]+:\s*/i, "").replace(/[{}\\"]+/g, "").replace(/\s+/g, " ").trim().slice(0, 900) : "";

export function parseBrief(text: string): Brief | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const j = JSON.parse(m[0]) as Partial<Brief>;
      const prompt = clean(j.prompt);
      if (prompt && !degenerate(prompt)) return { brief: clean(j.brief), prompt, aspect: typeof j.aspect === "string" && /^\d+:\d+$/.test(j.aspect.trim()) ? j.aspect.trim() : undefined, keep: Array.isArray(j.keep) ? j.keep.filter((k) => typeof k === "string") : undefined };
    } catch {
      /* fall through to lenient extraction */
    }
  }
  const pm = text.match(/"prompt"\s*:\s*"((?:[^"\\]|\\.){10,900})"/);
  const prompt = clean(pm?.[1]);
  if (prompt && !degenerate(prompt)) {
    const bm = text.match(/"brief"\s*:\s*"((?:[^"\\]|\\.){0,900})"/);
    const am = text.match(/(\d{1,2}:\d{1,2})/);
    return { brief: clean(bm?.[1]), prompt, aspect: am?.[1] };
  }
  return null;
}

/** Rule-based fallback when the model cannot produce a usable brief. Labelled as such in the output. */
export function compileBriefFromText(userText: string): Brief {
  const t = userText.replace(/^(請|幫我|帮我|please)\s*/i, "").replace(/(畫|画|生成|產生|製作)(一張|一幅|一個)?/, "").trim();
  const aspect = /直式|直幅|手機桌布|portrait|海報/i.test(userText) ? "2:3" : /橫幅|寬螢幕|電影感|landscape|cinematic/i.test(userText) ? "16:9" : "1:1";
  return {
    brief: "（模型未能產生可用的結構化簡報；以下提示詞由規則式編譯器依你的原文整理，建議在送出前自行補充細節。）",
    prompt: `${t}, highly detailed, coherent composition, professional lighting`,
    aspect,
  };
}

const ART_DIRECTOR_TASK = (target: string) =>
  `You are preparing an image request for ${target}. Analyse the user's request (and any reference images: identify what each reference is for — identity/appearance, pose, camera angle, lighting/palette — and never mix those roles up). Reply with ONLY a JSON object:
{"brief": "<concise art-direction notes in the user's language: subject, composition, camera, lighting, palette, materials, style, constraints>",
 "prompt": "<the final prompt written specifically for ${target}>",
 "aspect": "<e.g. 1:1, 3:4, 16:9>",
 "keep": ["<features that must not change, if the user specified any>"]}`;

export async function runStudio(c: StrategyContext, handoff: boolean) {
  const sAd = step(c, "art_director");
  const adC = c.planned.candidatesFor("art_director");
  announce(c, sAd, adC, handoff ? "編譯 Midjourney 提示詞" : "藝術總監：撰寫視覺簡報與目標模型專用提示詞");
  const imageStep = c.planned.plan.steps.find((s) => s.id === "image");
  const target = handoff ? "Midjourney (the user will run it manually in the official Midjourney service)" : `the image model ${imageStep?.modelId}`;
  await executeGraph(c.run, [
    {
      step: sAd,
      run: async () => {
        const r = await callWithFallback(c.run, c.env, adC, {
          step: sAd,
          system: c.systemFor("art_director", adC[0]!),
          messages: [...c.messages.slice(0, -1), { ...c.messages.at(-1)!, content: [...c.messages.at(-1)!.content, { type: "text", text: `\n\n${ART_DIRECTOR_TASK(target)}` }] }],
          effort: "medium",
          target: "step",
          maxTokens: 700,
        });
        return r.text;
      },
    },
    ...(imageStep && !handoff
      ? [
          {
            step: imageStep,
            run: async (inputs: Map<string, string>) => {
              const brief = parseBrief(inputs.get("art_director") ?? "") ?? compileBriefFromText(c.userText);
              c.run.emit({ type: "model.started", stepId: imageStep.id, providerId: imageStep.providerId!, modelId: imageStep.modelId! });
              const refs = c.messages.at(-1)!.content.filter((p): p is Extract<ContentPart, { type: "image" }> => p.type === "image");
              const t0 = Date.now();
              const res = await c.gateway.generateImage(
                { userId: c.run.userId, requestId: c.run.requestId, stepId: imageStep.id, role: "image" },
                imageStep.providerId!,
                imageStep.modelId!,
                { prompt: brief.prompt, referenceImages: refs.map((r) => ({ mediaType: r.mediaType, data: r.data })), signal: c.run.signal },
              );
              c.run.emit({ type: "model.completed", stepId: imageStep.id, providerId: imageStep.providerId!, modelId: imageStep.modelId!, usage: { inputTokens: res.usage?.inputTokens ?? 0, outputTokens: res.usage?.outputTokens ?? 0, costUsd: 0, estimated: true }, latencyMs: Date.now() - t0, finishReason: "stop" });
              const lines = [`**視覺簡報**\n\n${brief.brief}`, `**實際使用的提示詞**（${imageStep.modelId}）\n\n> ${brief.prompt}`];
              for (const [i, img] of res.images.entries()) {
                const ref = await c.artifacts.save(c.run.userId, { conversationId: c.run.conversationId, requestId: c.run.requestId, kind: "image", name: `image-${i + 1}.png`, mediaType: img.mediaType, data: Buffer.from(img.data, "base64"), meta: { provider: imageStep.providerId, model: imageStep.modelId, prompt: brief.prompt } });
                c.run.emit({ type: "artifact.created", artifact: ref });
                lines.unshift(`![生成圖片 ${i + 1}（${imageStep.modelId}）](${ref.url})`);
              }
              if (!res.images.length) lines.unshift("影像模型沒有回傳圖片。");
              c.run.respond(lines.join("\n\n"));
              return brief.prompt;
            },
          },
        ]
      : []),
  ]);
  if (handoff) {
    const raw = c.run.record.steps.find((s) => s.id === "art_director")?.output ?? "";
    const brief = parseBrief(raw) ?? compileBriefFromText(c.userText);
    const ar = brief.aspect && /^\d+:\d+$/.test(brief.aspect) ? ` --ar ${brief.aspect}` : "";
    const mjPrompt = `${brief.prompt.replace(/\s+--\w+.*$/, "")}${ar}`;
    const pkg = `# Midjourney 創作交接\n\n## 視覺簡報\n${brief.brief}\n\n## 提示詞\n\`\`\`\n${mjPrompt}\n\`\`\`\n${brief.keep?.length ? `\n## 不可改動的特徵\n${brief.keep.map((k) => `- ${k}`).join("\n")}\n` : ""}\n## 使用方式\n1. 在 Midjourney 官方服務貼上上方提示詞（參數請以官方最新文件為準）。\n2. 生成後把結果圖片上傳回 SYNTHESIS，即可進行一致性檢查、比較與後續修改。\n\n> SYNTHESIS 未取得 Midjourney 的 API 授權，因此不會自動代你操作 Midjourney。\n`;
    const ref = await c.artifacts.save(c.run.userId, { conversationId: c.run.conversationId, requestId: c.run.requestId, kind: "prompt_handoff", name: "midjourney-handoff.md", mediaType: "text/markdown", data: pkg, meta: { target: "midjourney" } });
    c.run.emit({ type: "artifact.created", artifact: ref });
    c.run.respond(pkg);
  }
}

export function isLocalModel(m: RegistryModel) {
  return !!getProvider(m.providerId)?.local;
}
