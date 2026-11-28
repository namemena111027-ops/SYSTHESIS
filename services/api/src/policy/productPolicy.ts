/**
 * SYNTHESIS Ω product policy (Ω brief §"policy file"). Every entry names the code that
 * enforces it, so the policy is checkable rather than aspirational. The web app renders
 * this list verbatim in Settings → Ω Policy.
 */
export interface PolicyEntry {
  key: string;
  value: string;
  meaning: string;
  enforcedBy: string;
}

export const PRODUCT_POLICY: PolicyEntry[] = [
  { key: "Default Mode", value: "OMEGA_MAX", meaning: "新對話預設使用 Ω MAX。", enforcedBy: "packages/schemas/src/modes.ts DEFAULT_MODE；UserSettings.defaultMode 預設 max" },
  {
    key: "Model Policy",
    value: "HIGHEST_AUTHORIZED",
    meaning: "在你已授權（本地／平台贊助／你同意付費的金鑰）的模型中，選能力最高者；Ω MAX 完全不計成本與延遲。",
    enforcedBy: "core/router.ts MODE_WEIGHTS.max（cost 0、latency 0）與 maxConfig 同分排序",
  },
  {
    key: "Reasoning Policy",
    value: "MAX_SUPPORTED",
    meaning: "要求 max；實際送出該模型文件記載或 API 已驗證接受的最高等級，逐次記錄於「最高配置證明」。",
    enforcedBy: "gateway/reasoning.ts ReasoningLedger.resolve；model_invocations.submitted_reasoning",
  },
  {
    key: "Silent Downgrade",
    value: "DISABLED",
    meaning: "Ω MAX 中模型失敗時，顯示原因與影響，讓你選擇改用替代、重試或停止；不自動換模型。",
    enforcedBy: "core/call.ts callWithFallback（noSilentDowngrade → approval kind downgrade）",
  },
  { key: "Platform Message Quota", value: "NONE", meaning: "沒有每日訊息數上限；共享資源以公平佇列排程。", enforcedBy: "gateway/scheduler.ts FairScheduler（跨使用者輪替）" },
  {
    key: "User Charge",
    value: "ZERO_BY_DEFAULT",
    meaning: "預設不會產生向你收費的請求：只用本地與平台贊助資源；你自己的金鑰需逐家明確同意後才會使用。",
    enforcedBy: "gateway/gateway.ts access()；UserSettings.billing.zeroUserCharge / paidConsent",
  },
  { key: "Unauthorized Provider Access", value: "FORBIDDEN", meaning: "只透過官方 API 與你或平台合法擁有的憑證；不破解、不冒用、不用非官方轉接。", enforcedBy: "gateway/providers.ts（僅官方端點）；Midjourney 只做人工交接" },
  { key: "Hidden Paid Fallback", value: "FORBIDDEN", meaning: "贊助額度用完時不會改用你的付費金鑰，除非你已對該供應商同意付費。", enforcedBy: "gateway/gateway.ts access()（capacity_limited 不轉 user_key）" },
  { key: "Cross-Provider Privacy Checks", value: "REQUIRED", meaning: "外送前偵測與遮蔽敏感資料；高敏感內容不同時送給多家；私密／離線模式只用本地。", enforcedBy: "core/privacy.ts buildPolicy；core/call.ts adaptMessages" },
  { key: "Refusal Re-routing", value: "FORBIDDEN", meaning: "模型拒絕的請求不會轉送給其他供應商重試（不以路由繞過安全限制）。", enforcedBy: "gateway/types.ts ProviderError.fallbackable；core/run.ts executeGraph" },
  { key: "Actual Provider Disclosure", value: "REQUIRED", meaning: "每一步顯示實際提供者、模型 ID、伺服器回報的 served model 與付費來源。", enforcedBy: "model.completed 事件（servedModel、billingSource）；執行詳情" },
  { key: "Evidence Verification", value: "ENABLED", meaning: "數學以確定性計算或沙盒程式驗證，議會以證據仲裁而非多數決。", enforcedBy: "core/verification.ts；strategies.ts runCouncil" },
  { key: "Resource Scheduling", value: "ENABLED", meaning: "本地與贊助資源有容量上限，排隊位置即時顯示。", enforcedBy: "gateway/scheduler.ts；queue.waiting 事件" },
  { key: "Safe Cancellation", value: "REQUIRED", meaning: "取消會中止串流、離開佇列並記錄已發生的用量。", enforcedBy: "core/run.ts AbortSignal；gateway invoke（cancelled 紀錄）" },
];
