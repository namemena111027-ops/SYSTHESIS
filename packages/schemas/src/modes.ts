import { z } from "zod";

/**
 * SYNTHESIS working modes. These are SYNTHESIS's own product design — not a claim
 * that any vendor ships an identical mode. Users choose *how* the system should
 * work, not which vendor's model answers.
 */
export const ModeId = z.enum([
  "instant",
  "adaptive",
  "deep",
  "council",
  "research",
  "studio",
  "engineer",
  "agent",
  "private",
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
  { id: "instant", name: "Instant", zhName: "即時模式", description: "日常聊天、翻譯、簡單問題。", icon: "bolt" },
  { id: "adaptive", name: "Adaptive", zhName: "自適應智慧", description: "自動選擇模型、推理資源與工具，作為預設模式。", icon: "sparkle" },
  { id: "deep", name: "Deep Reasoning", zhName: "深度認知", description: "複雜數學、哲學、科學與邏輯分析。", icon: "brain" },
  { id: "council", name: "Council", zhName: "多模型議會", description: "獨立分析、交叉驗證、證據仲裁。", icon: "council" },
  { id: "research", name: "Research", zhName: "深度研究", description: "跨來源查證、學術研究、完整報告。", icon: "search" },
  { id: "studio", name: "Studio", zhName: "創作工作室", description: "圖像、影片、角色、音訊及藝術設計。", icon: "palette" },
  { id: "engineer", name: "Engineer", zhName: "工程模式", description: "軟體開發、網站、測試及部署。", icon: "code" },
  { id: "agent", name: "Agent", zhName: "自主代理", description: "多步驟工作、工具執行與持續任務。", icon: "agent" },
  { id: "private", name: "Private", zhName: "私密模式", description: "優先本地推論，限制外部資料傳輸。", icon: "shield" },
  { id: "manual", name: "Manual", zhName: "專家模式", description: "手動控制模型、工具、預算及推理策略。", icon: "sliders" },
] as const;

export const DEFAULT_MODE: ModeId = "adaptive";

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
