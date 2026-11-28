import { z } from "zod";

/**
 * SYNTHESIS working modes. These are SYNTHESIS's own product design — not a claim
 * that any vendor ships an identical mode. Users choose *how* the system should
 * work, not which vendor's model answers.
 */
export const ModeId = z.enum([
  "max",
  "council",
  "adaptive",
  "instant",
  "research",
  "studio",
  "engineer",
  "agent",
  "live",
  "private",
  "offline",
  "manual",
]);
export type ModeId = z.infer<typeof ModeId>;

export interface ModeInfo {
  id: ModeId;
  name: string;
  zhName: string;
  description: string;
  /** Icon key rendered by the web app's icon set. */
  icon: string;
}

export const MODES: readonly ModeInfo[] = [
  { id: "max", name: "Ω MAX", zhName: "Ω 最高配置", description: "每個已授權模型以支援的最高推理等級執行；旗艦不可用時不會靜默降級。", icon: "omega" },
  { id: "council", name: "Ω Council", zhName: "Ω 議會", description: "多個模型獨立分析、交叉驗證，再依證據仲裁。", icon: "council" },
  { id: "adaptive", name: "Ω Adaptive", zhName: "自適應智慧", description: "依任務自動選擇模型、推理強度與工具。", icon: "sparkle" },
  { id: "instant", name: "Ω Instant", zhName: "即時模式", description: "日常聊天、翻譯與簡單問題，優先速度。", icon: "bolt" },
  { id: "research", name: "Ω Research", zhName: "深度研究", description: "Ω Search、跨來源查證與附引用的報告。", icon: "search" },
  { id: "studio", name: "Ω Studio", zhName: "創作工作室", description: "圖像生成與 Midjourney 合法人工交接。", icon: "palette" },
  { id: "engineer", name: "Ω Engineer", zhName: "工程模式", description: "程式開發、沙盒執行與測試。", icon: "code" },
  { id: "agent", name: "Ω Agent", zhName: "自主代理", description: "多步驟工具任務，有副作用的動作需你授權。", icon: "agent" },
  { id: "live", name: "Ω Live", zhName: "即時語音", description: "語音輸入與朗讀回覆，短回合對話。", icon: "wave" },
  { id: "private", name: "Ω Private", zhName: "私密模式", description: "只使用本地模型，資料不離開你控制的機器。", icon: "shield" },
  { id: "offline", name: "Ω Offline", zhName: "離線模式", description: "只用本地模型與本地工具，不連任何外部網路。", icon: "offline" },
  { id: "manual", name: "Ω Manual", zhName: "專家模式", description: "手動指定模型、策略、工具與推理強度。", icon: "sliders" },
] as const;

export const DEFAULT_MODE: ModeId = "max";

/**
 * Reasoning levels as SYNTHESIS names them. Each provider accepts a subset; the
 * gateway submits the highest level the model is documented (or verified) to accept
 * and records what was actually sent.
 */
export const ReasoningLevel = z.enum(["low", "medium", "high", "xhigh", "max"]);
export type ReasoningLevel = z.infer<typeof ReasoningLevel>;

/** Collaboration strategies the Cognitive Core can execute. */
export const StrategyId = z.enum([
  "single", // one suitable model
  "critic_revision", // draft → independent critique → revision
  "parallel_ensemble", // independent answers → evidence arbitration (Council)
  "tool_loop", // model-driven tool use with permissions (Agent / Engineer / Research)
  "image_generation", // Studio: art-direction → prompt compile → image model
  "handoff", // produce artifacts for a human to run in an external service (e.g. Midjourney)
]);
export type StrategyId = z.infer<typeof StrategyId>;

export const PrivacyMode = z.enum(["standard", "restricted", "private", "project_isolated", "temporary"]);
export type PrivacyMode = z.infer<typeof PrivacyMode>;
