import type { ModeId, PlanStep, RunPlan, StepRole, StrategyId } from "@synthesis/schemas";
import { estimateCost } from "../gateway/cost.js";
import type { RegistryModel } from "../gateway/registry.js";
import type { Effort } from "../gateway/types.js";
import type { TaskProfile } from "./intent.js";
import type { DataPolicy } from "./privacy.js";
import { Router, type Ranked } from "./router.js";

export interface PlanInput {
  mode: ModeId;
  profile: TaskProfile;
  policy: DataPolicy;
  ranked: Ranked[];
  imageModels: RegistryModel[];
  estimatedInputTokens: number;
  perRequestUsd: number;
  manual?: { strategy?: StrategyId; effort?: Effort };
  hasTools: boolean;
}

export interface PlanOutput {
  plan: RunPlan;
  effort: Effort;
  /** Ordered fallback candidates for a step (assigned model first). */
  candidatesFor(stepId: string): RegistryModel[];
  verify: boolean;
}

export class PlanningError extends Error {
  constructor(
    message: string,
    public readonly details: string[],
  ) {
    super(message);
  }
}

const OUT_TOKENS: Record<StepRole, number> = {
  answer: 1200, draft: 2000, critic: 600, reviser: 2000, member: 1500, arbiter: 2000, agent: 4500, art_director: 700, image: 0, verifier: 500, classifier: 50,
};

export function makePlan(input: PlanInput): PlanOutput {
  const { mode, profile, policy } = input;
  const reasons: string[] = [...policy.notes];
  const eligible = input.ranked.filter((r) => r.eligible);
  if (!eligible.length) {
    const why = [...new Set(input.ranked.flatMap((r) => r.reasons))].slice(0, 6);
    const anyConnected = input.ranked.some((r) => !r.reasons.some((x) => x.includes("尚未連接") || x.includes("無法連線")));
    throw new PlanningError(
      policy.localOnly && !anyConnected
        ? "私密模式需要可用的本地模型，但本地推論端點目前無法使用。SYNTHESIS 不會改用雲端模型。"
        : anyConnected
          ? "已連接的模型都不符合這個請求的條件（見下方原因）。可縮短內容、改用其他模式，或連接更合適的提供者。"
          : "目前沒有可用的模型。請在「設定 → 模型提供者」連接至少一個提供者，或啟動本地推論服務。",
      why,
    );
  }
  const withFeature = (f: string) => eligible.filter((r) => r.model.features.includes(f as never));
  let pool = eligible;
  if (profile.needs.includes("vision")) {
    const v = withFeature("vision");
    if (v.length) {
      pool = v;
      reasons.push("請求包含圖片：只使用支援圖片輸入的模型。");
    } else reasons.push("請求包含圖片，但沒有可用的視覺模型；圖片將以文字標註代替，回答可能無法涵蓋圖片內容。");
  }
  const top = pool[0]!;
  // Requested reasoning level; each call resolves it to what that model accepts (MAX_SUPPORTED) and records the proof.
  let effort: Effort =
    mode === "max" || mode === "council"
      ? "max"
      : mode === "instant" || mode === "live"
        ? "low"
        : mode === "engineer" || mode === "research" || mode === "agent"
          ? "high"
          : profile.complexity >= 0.6
            ? "high"
            : "medium";
  if (input.manual?.effort) effort = input.manual.effort;
  if (mode === "max") reasons.push("Ω MAX：每次呼叫要求 max 推理等級，實際送出該模型文件記載／已驗證接受的最高等級，並逐次記錄（見「最高配置證明」）。");

  // ── strategy selection ──
  let strategy: StrategyId;
  const toolModels = pool.filter((r) => r.model.features.includes("tools"));
  const wantsImage = mode === "studio" || profile.primaryType === "image_generation";
  if (input.manual?.strategy) {
    strategy = input.manual.strategy;
    reasons.push(`專家模式：手動指定策略 ${strategy}。`);
  } else if (wantsImage) {
    strategy = input.imageModels.length ? "image_generation" : "handoff";
    reasons.push(
      input.imageModels.length
        ? `創作請求：由藝術總監步驟撰寫視覺簡報，再交給 ${input.imageModels[0]!.displayName} 生成。`
        : "沒有已授權且可用的影像生成模型：改為「人工創作交接」，產生可在 Midjourney 官方服務執行的提示詞與參數。",
    );
  } else if ((mode === "research" || mode === "engineer" || mode === "agent") && input.hasTools && toolModels.length) {
    strategy = "tool_loop";
    reasons.push(`${mode === "research" ? "研究" : mode === "engineer" ? "工程" : "代理"}模式：由模型自主呼叫工具（有步數上限與權限檢查）。`);
  } else if (mode === "adaptive" && profile.taskTypes.includes("current_info") && input.hasTools && toolModels.length) {
    strategy = "tool_loop";
    reasons.push("需要即時資訊：啟用唯讀網路工具（天氣、匯率、百科等）取得真實資料。");
  } else if (mode === "council") {
    const distinct = new Set(eligible.map((r) => r.model.providerId)).size;
    if (!policy.allowFanOut) {
      strategy = "critic_revision";
      reasons.push("含敏感資料：不將內容同時傳送給多家提供者，改為單一提供者內的批判與修正。");
    } else if (eligible.length >= 2) {
      strategy = "parallel_ensemble";
      reasons.push(`議會模式：${Math.min(3, eligible.length)} 個模型先獨立分析，再由仲裁步驟依證據整合（不採多數決）。`);
      if (distinct < 2) reasons.push("注意：可用模型都來自同一提供者／同類訓練來源，錯誤可能高度相關。");
      if (eligible.slice(0, 3).every((r) => r.model.localSize === "0.5b" || r.model.localSize === "1b"))
        reasons.push("注意：議會成員都是 ≤1B 本地模型；實測在邏輯題上議會沒有比單一模型更好（評測報告），結果僅供參考。");
    } else {
      strategy = "critic_revision";
      reasons.push("議會模式至少需要兩個可用模型；目前只有一個，改為自我批判與修正。");
    }
  } else if (mode === "max" && profile.complexity < 0.3 && profile.primaryType === "chat") {
    strategy = "single";
    reasons.push("Ω MAX：簡單對話，由最高配置的單一模型以最高推理等級直接回答（不需要批判修正）。");
  } else if (mode === "max" && pool.filter((r) => r !== top).every((r) => r.model.localSize === "0.5b" || r.model.localSize === "1b")) {
    // Evidence (docs/evaluation-report.md §2): a ≤1B critic added no accuracy (Ω MAX 14/20 vs
    // single 14/20 on math) at ~3× latency. Collaborate only when it brings measured gains.
    strategy = "single";
    reasons.push("Ω MAX：目前可用的其他模型都是 ≤1B 本地模型，實測加入它們批判沒有提升正確率（評測報告），因此只用最高配置的單一模型，數學再以確定性計算驗證。");
  } else if (mode === "max" || (mode === "adaptive" && profile.complexity >= 0.55 && ["math", "coding", "analysis", "research"].includes(profile.primaryType))) {
    strategy = "critic_revision";
    reasons.push(mode === "max" ? "Ω MAX：最高配置模型起草 → 另一家旗艦模型獨立批判 → 修正定稿。" : `任務較複雜（${profile.complexity}）：自動啟用草稿 → 獨立批判 → 修正。`);
  } else {
    strategy = "single";
    reasons.push(
      mode === "instant"
        ? "即時模式：單一模型、低推理預算。"
        : mode === "live"
          ? "Ω Live：單一低延遲模型，短回覆以便朗讀。"
          : mode === "offline"
            ? "Ω Offline：只用本地模型，不連任何外部網路。"
            : `任務單純（複雜度 ${profile.complexity}）：由最適合的單一模型回答。`,
    );
  }

  // ── steps ──
  const steps: PlanStep[] = [];
  const assign = new Map<string, Ranked[]>();
  const add = (id: string, role: StepRole, label: string, dependsOn: string[], order: Ranked[]) => {
    const m = order[0];
    steps.push({ id, role, label, dependsOn, providerId: m?.model.providerId, modelId: m?.model.modelId });
    assign.set(id, order);
  };
  const others = (first: Ranked, from: Ranked[]) => [first, ...from.filter((r) => r !== first)];

  if (strategy === "single") add("answer", "answer", "回答", [], pool);
  else if (strategy === "critic_revision") {
    const criticPick = pool.find((r) => r.model.providerId !== top.model.providerId) ?? pool.find((r) => r !== top) ?? top;
    if (criticPick === top) reasons.push("只有一個可用模型：批判由同一模型以獨立角色執行（獨立性較低）。");
    add("draft", "draft", "草稿", [], pool);
    add("critic", "critic", "獨立批判", ["draft"], others(criticPick, pool));
    add("revise", "reviser", "修正與定稿", ["draft", "critic"], pool);
  } else if (strategy === "parallel_ensemble") {
    const members = Router.diverse(pool, 3);
    members.forEach((m, i) => add(`member_${i + 1}`, "member", `獨立分析 ${String.fromCharCode(65 + i)}`, [], [m]));
    const arbiter = [...pool].sort((a, b) => b.capability - a.capability)[0]!;
    add("arbiter", "arbiter", "證據仲裁與整合", members.map((_, i) => `member_${i + 1}`), others(arbiter, pool));
  } else if (strategy === "tool_loop") add("agent", "agent", "工具代理", [], toolModels);
  else if (strategy === "image_generation") {
    add("art_director", "art_director", "藝術指導與提示詞編譯", [], pool);
    steps.push({ id: "image", role: "image", label: "影像生成", dependsOn: ["art_director"], providerId: input.imageModels[0]!.providerId, modelId: input.imageModels[0]!.modelId });
  } else if (strategy === "handoff") add("art_director", "art_director", "Midjourney 提示詞編譯（人工交接）", [], pool);

  const verify = profile.taskTypes.includes("math") && strategy !== "image_generation" && strategy !== "handoff";
  if (verify) {
    const last = steps.at(-1)!.id;
    const cheapest = [...pool].filter((r) => r.model.features.length).sort((a, b) => a.estimatedUsd - b.estimatedUsd)[0]!;
    add("verify", "verifier", "數值驗證（確定性計算／沙盒程式）", [last], others(cheapest, pool));
    reasons.push("數學任務：答案會以確定性計算或沙盒程式獨立驗證，不以模型共識代替驗證。");
  }

  // ── budget estimate ──
  let estimatedUsd = 0;
  for (const s of steps) {
    if (!s.providerId || !s.modelId || s.role === "image") continue;
    const extraIn = s.role === "arbiter" ? 1500 * 3 : s.role === "critic" || s.role === "reviser" ? 2000 : 0;
    estimatedUsd += estimateCost(s.providerId, s.modelId, input.estimatedInputTokens + extraIn, OUT_TOKENS[s.role] * (effort === "max" ? 3 : effort === "xhigh" ? 2 : effort === "high" ? 1.5 : 1)).usd;
  }

  const plan: RunPlan = {
    mode,
    strategy,
    profile: {
      taskTypes: profile.taskTypes,
      primaryType: profile.primaryType,
      complexity: profile.complexity,
      language: profile.language,
      needs: profile.needs,
      sensitivity: policy.sensitivity,
      sensitiveSignals: policy.findings.map((f) => f.label),
    },
    steps,
    reasons,
    candidates: input.ranked.slice(0, 40).map(Router.toCandidate),
    dataPolicy: { privacyMode: policy.privacyMode, localOnly: policy.localOnly, allowedProviders: policy.allowedProviders, memoryShared: policy.shareMemoryExternally },
    budget: { perRequestUsd: input.perRequestUsd, estimatedUsd: Math.round(estimatedUsd * 1e6) / 1e6, remainingDailyUsd: null },
  };
  return {
    plan,
    effort,
    verify,
    candidatesFor: (id) => (assign.get(id) ?? []).map((r) => r.model),
  };
}
