import { readFileSync } from "node:fs";
import path from "node:path";
import type { Citation, ContentPart, ModeId, SendMessageBody, StepRole, StreamEvent, UserSettings } from "@synthesis/schemas";
import type { Config } from "../config.js";
import type { Db } from "../db/index.js";
import { estimateTokens } from "../gateway/cost.js";
import type { ModelGateway } from "../gateway/gateway.js";
import { getProvider } from "../gateway/providers.js";
import type { RegistryModel } from "../gateway/registry.js";
import type { RunMessage } from "../gateway/types.js";
import type { CredentialVault } from "../gateway/vault.js";
import { isAbortError, newId, truncate } from "../lib/util.js";
import type { FileRow, FileService } from "../knowledge/files.js";
import type { MemoryService } from "../memory/memory.js";
import type { ConversationStore } from "../store/conversations.js";
import { titleFrom } from "../store/conversations.js";
import type { SettingsStore } from "../store/settings.js";
import { getTool, MODE_TOOLS, TOOLS, type ToolContext } from "../tools/registry.js";
import { analyzeVideo, reportMarkdown, type VideoReport } from "../media/video.js";
import type { ArtifactStore } from "./artifacts.js";
import type { ReasoningLedger } from "../gateway/reasoning.js";
import type { SearchIndex } from "../search/index.js";
import { callWithFallback, describeDifference, DowngradeDeclinedError, RefusalError, type CallEnv } from "./call.js";
import { profileTask, type AttachmentSignal } from "./intent.js";
import { resolveLocale } from "./localization.js";
import { buildSystemPrompt } from "./persona.js";
import { makePlan, PlanningError } from "./planner.js";
import { buildPolicy } from "./privacy.js";
import { Router } from "./router.js";
import { ApprovalBroker, Run } from "./run.js";
import { runCouncil, runCriticRevision, runSingle, runStudio, runToolLoop, type StrategyContext } from "./strategies.js";
import { arithmeticCheck, programCheck } from "./verification.js";

export interface CoreDeps {
  db: Db;
  config: Config;
  gateway: ModelGateway;
  router: Router;
  vault: CredentialVault;
  conversations: ConversationStore;
  settings: SettingsStore;
  memory: MemoryService;
  files: FileService;
  artifacts: ArtifactStore;
  approvals: ApprovalBroker;
  reasoning: ReasoningLedger;
  search: SearchIndex;
}

const INLINE_DOC_TOKENS = 6000;

/**
 * SYNTHESIS Cognitive Core — the request lifecycle:
 * receive → understand → rebuild context → classify → privacy/risk → plan resources →
 * execute → verify → integrate → deliver → remember.
 */
export class CognitiveCore {
  private active = new Map<string, { userId: string; controller: AbortController }>();
  constructor(private d: CoreDeps) {}

  cancel(userId: string, requestId: string): boolean {
    const a = this.active.get(requestId);
    if (!a || a.userId !== userId) return false;
    a.controller.abort();
    return true;
  }

  async handle(userId: string, conversationId: string, body: SendMessageBody, emit: (e: StreamEvent) => void, outerSignal: AbortSignal): Promise<void> {
    const d = this.d;
    const conv = await d.conversations.owned(userId, conversationId);
    const settings = await d.settings.get(userId);
    const mode: ModeId = body.mode ?? conv.mode;
    const controller = new AbortController();
    outerSignal.addEventListener("abort", () => controller.abort(), { once: true });
    const requestId = newId("run");
    this.active.set(requestId, { userId, controller });

    // ── 1. receive: persist the user turn (or reuse it for regeneration) ──
    const rows = await d.conversations.messageRows(conversationId);
    let userMsgId: string;
    let userText = body.content;
    let attachmentIds = body.attachmentIds;
    if (body.regenerate && body.parentId) {
      const um = rows.find((r) => r.id === body.parentId && r.role === "user");
      if (!um) throw Object.assign(new Error("找不到要重新產生的訊息"), { statusCode: 404 });
      userMsgId = um.id;
      userText = um.content.map((p) => (p.type === "text" ? p.text : "")).join("");
      attachmentIds = um.content.flatMap((p) => (p.type === "file" || p.type === "image" ? [p.attachmentId ?? ""] : [])).filter(Boolean);
    } else {
      const parentId = body.parentId === undefined ? conv.active_leaf_id : body.parentId;
      if (parentId && !rows.some((r) => r.id === parentId)) throw Object.assign(new Error("parentId 不屬於此對話"), { statusCode: 400 });
      const files = await d.files.getMany(userId, attachmentIds);
      const parts: ContentPart[] = [
        ...(userText ? [{ type: "text" as const, text: userText }] : []),
        ...files.map((f): ContentPart => (f.kind === "image" ? { type: "image", mediaType: f.media_type, data: "", attachmentId: f.id } : { type: "file", attachmentId: f.id, name: f.name, mediaType: f.media_type })),
      ];
      userMsgId = await d.conversations.addMessage(conversationId, { parentId, role: "user", content: parts, mode });
    }
    const assistantId = await d.conversations.addMessage(conversationId, { parentId: userMsgId, role: "assistant", content: [], mode, status: "streaming" });
    const budget = settings.budget.perRequestUsd;
    const run = new Run(d.db, requestId, userId, conversationId, mode, controller.signal, budget);
    run.onEvent(emit);
    await d.db.query(`INSERT INTO runs (request_id, user_id, conversation_id, mode, status) VALUES ($1,$2,$3,$4,'running')`, [requestId, userId, conversationId, mode]);
    run.emit({ type: "request.started", conversationId, userMessageId: userMsgId, mode });

    let status: "complete" | "cancelled" | "error" = "complete";
    try {
      await this.execute(run, { conv, settings, mode, userText, attachmentIds, userMsgId, rows, body });
    } catch (e) {
      if (isAbortError(e) || controller.signal.aborted) {
        status = "cancelled";
        run.emit({ type: "request.cancelled", reason: "使用者取消", usageSoFar: run.record.usage });
      } else if (e instanceof RefusalError) {
        status = "error";
        run.emit({
          type: "error",
          code: "refused",
          message: `${e.message}。${e.explanation ? `${e.explanation}。` : ""}依 SYNTHESIS 安全政策，被模型拒絕的請求不會轉送給其他供應商重試。若你認為這是誤判，可以補充用途或改寫問題後再試。`,
        });
      } else if (e instanceof DowngradeDeclinedError) {
        status = "error";
        run.emit({ type: "error", code: "downgrade_declined", message: e.message });
      } else {
        status = "error";
        const pe = e as Error & { details?: string[] };
        const details = e instanceof PlanningError && e.details.length ? `\n\n${e.details.map((x) => `- ${x}`).join("\n")}` : "";
        run.emit({ type: "error", code: e instanceof PlanningError ? "no_eligible_model" : "run_failed", message: `${pe.message}${details}` });
      }
    } finally {
      this.active.delete(requestId);
      run.record.durationMs = Date.now() - run.startedAt;
      // Spend recorded by the gateway ledger is authoritative (includes cancelled calls).
      const spent = await d.db.query<{ c: number | null }>(`SELECT sum(cost_usd) AS c FROM model_invocations WHERE request_id=$1`, [requestId]);
      run.record.usage.costUsd = Number(spent.rows[0]?.c ?? run.record.usage.costUsd);
      const content: ContentPart[] = run.finalText ? [{ type: "text", text: run.finalText }] : [];
      await d.conversations.finishMessage(assistantId, content, status, run.record);
      await d.db.query(`UPDATE runs SET status=$2, strategy=$3, plan=$4, cost_usd=$5, completed_at=now() WHERE request_id=$1`, [
        requestId,
        status === "complete" ? "succeeded" : status === "cancelled" ? "cancelled" : "failed",
        run.record.plan?.strategy ?? null,
        run.record.plan ? JSON.stringify(run.record.plan) : null,
        run.record.usage.costUsd,
      ]);
      if (conv.title === "新對話" && userText.trim()) await d.conversations.update(userId, conversationId, { title: titleFrom(userText) });
      if (status === "complete") {
        run.emit({
          type: "response.completed",
          assistantMessageId: assistantId,
          usage: run.record.usage,
          durationMs: run.record.durationMs,
          modelsUsed: run.record.steps.filter((s) => s.status === "succeeded" && s.providerId && s.modelId).map((s) => ({ providerId: s.providerId!, modelId: s.modelId!, role: s.role })),
        });
      }
    }
  }

  private async execute(
    run: Run,
    x: { conv: { project_id: string | null; temporary: boolean; id: string }; settings: UserSettings; mode: ModeId; userText: string; attachmentIds: string[]; userMsgId: string; rows: Awaited<ReturnType<ConversationStore["messageRows"]>>; body: SendMessageBody },
  ) {
    const d = this.d;
    const { settings, mode, userText } = x;
    const userId = run.userId;

    // ── 2. understand ──
    const files = await d.files.getMany(userId, x.attachmentIds);
    const signals: AttachmentSignal[] = files.map((f) => ({ kind: f.kind, mediaType: f.media_type, chars: f.extracted_text?.length ?? 0 }));
    const profile = profileTask(userText, signals);
    const docText = files.map((f) => f.extracted_text ?? "").join("\n").slice(0, 200_000);
    const policy = buildPolicy(settings, mode, `${userText}\n${docText}`, { temporary: x.conv.temporary });
    profile.sensitivity = policy.sensitivity;
    profile.sensitiveSignals = policy.findings.map((f) => f.label);
    const locale = resolveLocale(settings.language, userText);

    // ── 3. rebuild context: history, memory, documents ──
    const parentPath = d.conversations.pathTo(x.rows, x.rows.find((r) => r.id === x.userMsgId)?.parent_id ?? null);
    const messages: RunMessage[] = [];
    for (const m of parentPath) {
      if (m.status === "error" && m.role === "assistant") continue;
      const text = m.content.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("");
      const refs = m.content.filter((p) => p.type === "file" || p.type === "image").map((p) => `[附件：${(p as { name?: string }).name ?? "圖片"}]`);
      const content = [text, ...refs].filter(Boolean).join("\n");
      if (content) messages.push({ role: m.role, content: [{ type: "text", text: content }] });
    }

    let memories: { id: string; type: string; content: string }[] = [];
    if (settings.memoryEnabled && !x.conv.temporary && (policy.localOnly || settings.memoryToExternal)) {
      const found = await d.memory.retrieve(userId, userText, { projectId: x.conv.project_id, externalTarget: !policy.localOnly });
      memories = found.map((m) => ({ id: m.id, type: m.type, content: m.content }));
      if (memories.length) run.emit({ type: "memory.used", memories: found.map((m) => ({ id: m.id, type: m.type, preview: truncate(m.content, 80) })) });
    }
    let memoryNote = "";
    if (profile.rememberRequest && settings.memoryAutoSave !== "off" && settings.memoryEnabled && !x.conv.temporary) {
      const saved = await d.memory.create(userId, { content: profile.rememberRequest, source: "chat:explicit-request", consent: "explicit", conversationId: x.conv.id, messageId: x.userMsgId, projectId: x.conv.project_id });
      run.emit({ type: "task.updated", taskId: "memory", detail: `已依你的要求儲存到長期記憶（${saved.type}）：${truncate(saved.content, 60)}` });
      memoryNote = `The user explicitly asked SYNTHESIS to remember: "${saved.content}". It has been saved to long-term memory (id ${saved.id}). Acknowledge briefly; do not repeat it at length.`;
    } else if (profile.rememberRequest) {
      memoryNote = "The user asked you to remember something, but long-term memory is turned off for this conversation/account. Tell them it was NOT saved and how to enable memory in settings.";
    }

    const documents: { label: string; text: string }[] = [];
    const citations: Citation[] = [];
    const current: ContentPart[] = userText ? [{ type: "text", text: userText }] : [];
    const videoReports: VideoReport[] = [];
    for (const f of files) {
      if (f.kind === "image") {
        current.push({ type: "image", mediaType: f.media_type, data: readFileSync(f.storage_path).toString("base64"), attachmentId: f.id });
      } else if (f.kind === "video") {
        const rep = await this.videoContext(run, f, userText);
        if (rep) {
          videoReports.push(rep);
          current.push({ type: "file", attachmentId: f.id, name: f.name, mediaType: f.media_type, text: rep.text });
          for (const fr of rep.keyframes.slice(0, 8)) current.push({ type: "image", mediaType: "image/jpeg", data: readFileSync(fr.path).toString("base64") });
        }
      } else if (f.extracted_text) {
        if (estimateTokens(f.extracted_text) <= INLINE_DOC_TOKENS) {
          current.push({ type: "file", attachmentId: f.id, name: f.name, mediaType: f.media_type, text: f.extracted_text });
          citations.push({ id: f.id, title: f.name, sourceType: "document", location: "全文" });
        } else {
          const hits = await d.files.search(userId, userText || f.name, { fileIds: [f.id] }, 8);
          current.push({ type: "file", attachmentId: f.id, name: f.name, mediaType: f.media_type, text: `（文件較長，已依問題擷取最相關的 ${hits.length} 段，見系統提供的參考資料）` });
          for (const h of hits) {
            documents.push({ label: h.label, text: h.text });
            citations.push(h.citation);
          }
        }
      } else {
        current.push({ type: "file", attachmentId: f.id, name: f.name, mediaType: f.media_type, text: "（此檔案類型無法擷取文字）" });
      }
    }
    let projectInstructions = "";
    if (x.conv.project_id) {
      const p = await d.db.query<{ instructions: string }>(`SELECT instructions FROM projects WHERE id=$1 AND user_id=$2`, [x.conv.project_id, userId]);
      projectInstructions = p.rows[0]?.instructions ?? "";
      if (userText.trim()) {
        const hits = await d.files.search(userId, userText, { projectId: x.conv.project_id }, 4);
        for (const h of hits) {
          documents.push({ label: h.label, text: h.text });
          citations.push(h.citation);
        }
      }
    }
    // Ω Search "AI Answer": ground the answer in the platform's own index results.
    let groundingNote = "";
    if (x.body.grounding === "omega_search" && userText.trim()) {
      run.emit({ type: "task.started", taskId: "omega_search", label: "Ω Search 檢索" });
      const sr = await d.search.search(userText, { limit: 6 });
      sr.results.forEach((r, i) => {
        documents.push({ label: `網頁 ${i + 1}：${r.title}（${r.host}，擷取於 ${r.fetchedAt.slice(0, 10)}${r.publishedAt ? `，發布於 ${r.publishedAt.slice(0, 10)}` : ""}）`, text: `${r.url}\n${r.snippet}` });
        citations.push({ id: r.url, title: `${r.title}（${r.host}）`, url: r.url, snippet: r.snippet, sourceType: "web", retrievedAt: r.fetchedAt });
      });
      run.emit({ type: "task.completed", taskId: "omega_search", status: "succeeded", detail: `Ω Search：索引 ${sr.index.documents} 頁，取用 ${sr.results.length} 筆（${sr.latencyMs} ms）` });
      groundingNote = sr.results.length
        ? "Answer using ONLY the Ω Search results provided as reference material; cite them as [網頁 n]. If they do not answer the question, say so plainly. Do not add facts, URLs or dates that are not in the results."
        : "Ω Search found no indexed pages for this query. Tell the user the index has no matching pages (it only contains crawled sites) and do not invent sources.";
    }
    if (citations.length) run.emit({ type: "citations", citations });
    messages.push({ role: "user", content: current.length ? current : [{ type: "text", text: "(empty message)" }] });

    // ── 4–6. classify, route, plan ──
    const access = await d.gateway.accessAll(userId, settings.billing);
    const usable = new Set([...access].filter(([, a]) => a.billing).map(([id]) => id));
    const unavailableReasons = new Map([...access].filter(([, a]) => !a.billing).map(([id, a]) => [id, a.detail]));
    const localModels = usable.has("local") ? await d.gateway.localModels(userId) : [];
    const textOnly = messages.map((m) => ({ ...m, content: m.content.map((p) => (p.type === "image" ? { type: "text" as const, text: "[image]" } : p)) }));
    const imageCount = messages.reduce((n, m) => n + m.content.filter((p) => p.type === "image").length, 0);
    const estIn = estimateTokens(JSON.stringify(textOnly).slice(0, 400_000)) + estimateTokens(documents.map((x2) => x2.text).join("\n")) + 1500;
    const ranked = await d.router.rank(userId, {
      mode,
      profile,
      policy,
      usableProviders: usable,
      unavailableReasons,
      localModels,
      requiredFeatures: [],
      estimatedInputTokens: estIn,
      imageCount,
      expectedOutputTokens: mode === "instant" || mode === "live" ? 400 : mode === "max" ? 4000 : 1500,
      perCallBudgetUsd: settings.budget.perRequestUsd,
      pin: mode === "manual" ? { providerId: x.body.manual?.providerId, modelId: x.body.manual?.modelId } : undefined,
    });
    // Ω MAX, no silent downgrade at planning time: if the best authorized model is only
    // *temporarily* unavailable (circuit open, sponsored capacity exhausted), ask before
    // planning around it instead of quietly picking the next one.
    if (mode === "max") {
      const transient = [...access].filter(([, a]) => a.status === "temporarily_unavailable" || a.status === "capacity_limited").map(([id]) => id);
      if (transient.length) {
        const ideal = await d.router.rank(userId, {
          mode,
          profile,
          policy,
          usableProviders: new Set([...usable, ...transient]),
          unavailableReasons,
          localModels,
          requiredFeatures: [],
          estimatedInputTokens: estIn,
          imageCount,
          expectedOutputTokens: 4000,
          perCallBudgetUsd: settings.budget.perRequestUsd,
        });
        const idealTop = ideal.find((r) => r.eligible);
        const actualTop = ranked.find((r) => r.eligible);
        if (idealTop && transient.includes(idealTop.model.providerId) && idealTop.model !== actualTop?.model) {
          const why = access.get(idealTop.model.providerId)!.detail;
          const { decision } = await d.approvals.request(
            run,
            "downgrade",
            actualTop
              ? `最高配置 ${idealTop.model.displayName} 暫時無法使用（${why}）。Ω MAX 不會自動換模型：要改用 ${actualTop.model.displayName} 嗎？`
              : `最高配置 ${idealTop.model.displayName} 暫時無法使用（${why}），也沒有其他可用模型。`,
            {
              from: `${idealTop.model.displayName}（${idealTop.model.providerId}/${idealTop.model.modelId}）`,
              to: actualTop ? `${actualTop.model.displayName}（${actualTop.model.providerId}/${actualTop.model.modelId}）` : null,
              reason: why,
              affected: actualTop ? describeDifference(idealTop.model, actualTop.model) : [],
              options: actualTop ? ["approved:改用替代模型", "denied:停止（稍後再試）"] : ["denied:停止"],
            },
            10 * 60_000,
          );
          if (decision !== "approved" || !actualTop) throw new DowngradeDeclinedError(`最高配置 ${idealTop.model.displayName} 暫時無法使用（${why}）；未改用其他模型，Ω MAX 已停止。`);
          ranked.find((r) => r.eligible)!.reasons.unshift(`你已同意：${idealTop.model.displayName} 暫時無法使用，改用此模型`);
        }
      }
    }
    const imageModels = (await d.gateway.registry.allModels()).filter((m) => m.kind === "image" && usable.has(m.providerId) && policy.allowedProviders.includes(m.providerId));
    const toolNames =
      mode === "manual" && x.body.manual?.tools
        ? x.body.manual.tools
        : mode === "research" || mode === "engineer" || mode === "agent"
          ? MODE_TOOLS[mode]!
          : profile.taskTypes.includes("current_info")
            ? MODE_TOOLS.current_info!
            : [];
    const tools = toolNames.map((n) => getTool(n)).filter((t): t is NonNullable<typeof t> => !!t);
    if (x.conv.project_id && !tools.some((t) => t.name === "knowledge_search") && tools.length) tools.push(getTool("knowledge_search")!);

    const planned = makePlan({
      mode,
      profile,
      policy,
      ranked,
      imageModels,
      estimatedInputTokens: estIn,
      perRequestUsd: settings.budget.perRequestUsd,
      manual: mode === "manual" ? { strategy: x.body.manual?.strategy, effort: x.body.manual?.effort } : undefined,
      hasTools: tools.length > 0,
    });
    if (videoReports.length) planned.plan.reasons.unshift(`影片已以 ffmpeg 實際處理：${videoReports.map((r) => r.summary).join("；")}`);

    // ── budget pre-flight ──
    const spend = await d.settings.spend(userId);
    const remainingDaily = Math.max(0, settings.budget.dailyUsd - spend.todayUsd);
    const remainingMonthly = Math.max(0, settings.budget.monthlyUsd - spend.monthUsd);
    planned.plan.budget.remainingDailyUsd = Math.round(remainingDaily * 1e4) / 1e4;
    run.emit({ type: "plan.created", plan: planned.plan });
    await d.db.query(`UPDATE runs SET plan=$2, strategy=$3 WHERE request_id=$1`, [run.requestId, JSON.stringify(planned.plan), planned.plan.strategy]);
    if (planned.plan.budget.estimatedUsd > Math.min(remainingDaily, remainingMonthly)) {
      run.emit({ type: "budget.warning", message: "預估成本超過今日／本月剩餘預算", estimatedUsd: planned.plan.budget.estimatedUsd, limitUsd: Math.min(remainingDaily, remainingMonthly) });
      const { decision } = await d.approvals.request(run, "budget", `預估花費 $${planned.plan.budget.estimatedUsd.toFixed(4)}，超過剩餘預算 $${Math.min(remainingDaily, remainingMonthly).toFixed(4)}。仍要繼續嗎？`, {
        estimatedUsd: planned.plan.budget.estimatedUsd,
        remainingDailyUsd: remainingDaily,
        remainingMonthlyUsd: remainingMonthly,
      });
      if (decision !== "approved") throw new PlanningError(decision === "expired" ? "等待預算授權逾時，已停止。" : "你拒絕了超出預算的請求，已停止。", []);
    }

    // Measured video findings are presented by SYNTHESIS itself, independent of model quality.
    for (const [i, rep] of videoReports.entries()) {
      const frames = run.record.artifacts.filter((a) => a.kind === "video_frames" && typeof a.meta?.t === "number");
      const frameUrl = (t: number) => frames.reduce<{ d: number; url?: string }>((best, a) => { const d = Math.abs((a.meta!.t as number) - t); return d < best.d ? { d, url: a.url } : best; }, { d: 0.25 }).url;
      run.respond(`${reportMarkdown(files.filter((f) => f.kind === "video")[i]?.name ?? "影片", rep, frameUrl)}\n\n---\n\n**模型解讀：**\n\n`);
    }

    // ── 7. execute ──
    const env: CallEnv = {
      gateway: d.gateway,
      policy,
      locale,
      convertToTraditional: settings.localization.convertToTraditional,
      precise: ["math", "coding", "factual", "data_analysis"].includes(profile.primaryType),
      reasoning: d.reasoning,
      noSilentDowngrade: mode === "max" ? { approvals: d.approvals } : undefined,
    };
    const systemFor = (role: StepRole, model: RegistryModel, toolsAvail?: string[]) => {
      const external = !getProvider(model.providerId)?.local;
      return buildSystemPrompt({
        settings,
        locale,
        mode,
        role,
        modelDisplayName: model.displayName,
        providerName: getProvider(model.providerId)?.name ?? model.providerId,
        memories: external && !policy.shareMemoryExternally ? [] : memories,
        documents,
        projectInstructions,
        toolsAvailable: toolsAvail,
        redactionNote: [memoryNote, groundingNote, external && policy.redactForExternal ? "Note: sensitive identifiers in the user's message were masked before sending to you." : ""].filter(Boolean).join("\n") || null,
        allowUi: role === "answer" || role === "reviser" || role === "arbiter" || role === "agent",
        compact: !!model.localSize || (model.contextTokens !== null && model.contextTokens <= 8192),
      });
    };
    const toolCtx: ToolContext = {
      userId,
      requestId: run.requestId,
      config: d.config,
      vault: d.vault,
      localOnly: policy.localOnly,
      inputFiles: files.filter((f) => f.kind === "document" || f.kind === "other").map((f) => ({ name: f.name, path: f.storage_path })),
      searchKnowledge: x.conv.project_id || files.length ? (q, k) => d.files.search(userId, q, { projectId: x.conv.project_id, fileIds: files.map((f) => f.id) }, k) : undefined,
      searchIndex: async (q, k) => (await d.search.search(q, { limit: k })).results.map((r) => ({ title: r.title, url: r.url, snippet: r.snippet, host: r.host, publishedAt: r.publishedAt, fetchedAt: r.fetchedAt })),
      searchMemory: settings.memoryEnabled ? async (q, k) => (await d.memory.retrieve(userId, q, { k, externalTarget: !policy.localOnly })).map((m) => ({ id: m.id, type: m.type, content: m.content })) : undefined,
    };
    const sc: StrategyContext = {
      run,
      env,
      planned,
      messages,
      userText,
      effort: planned.effort,
      systemFor,
      tools,
      toolCtx,
      approvals: d.approvals,
      db: d.db,
      artifacts: d.artifacts,
      gateway: d.gateway,
      maxToolSteps: mode === "agent" ? 10 : 6,
    };
    switch (planned.plan.strategy) {
      case "single":
        await runSingle(sc);
        break;
      case "critic_revision":
        await runCriticRevision(sc);
        break;
      case "parallel_ensemble":
        await runCouncil(sc);
        break;
      case "tool_loop":
        await runToolLoop(sc);
        break;
      case "image_generation":
        await runStudio(sc, false);
        break;
      case "handoff":
        await runStudio(sc, true);
        break;
    }

    // Grounded search answers must be traceable: if the model cited none of the retrieved
    // pages, say so and list the sources that were actually retrieved (deterministic check).
    const webSources = citations.filter((c) => c.sourceType === "web" && c.url);
    if (x.body.grounding === "omega_search" && webSources.length && run.finalText.trim() && !/網頁\s*\d|\[\d+\]|https?:\/\//.test(run.finalText)) {
      run.respond(`\n\n> 注意：模型沒有在回答中標註引用來源。以下是 Ω Search 實際取用的網頁，請自行對照查證：\n${webSources.map((c, i) => `> ${i + 1}. [${c.title}](${c.url})`).join("\n")}`);
      run.emit({ type: "verification.completed", stepId: "answer", result: { method: "citation_check", verdict: "fail", summary: "回答未引用任何檢索到的網頁；已附上實際來源清單" } });
    }

    // ── 8. verify ──
    if (planned.verify && run.finalText.trim()) await this.verify(sc, planned.candidatesFor("verify"));
  }

  private async verify(sc: StrategyContext, verifierCandidates: RegistryModel[]) {
    const { run } = sc;
    const vStep = sc.planned.plan.steps.find((s) => s.id === "verify")!;
    run.emit({ type: "verification.started", stepId: vStep.id, method: "deterministic_arithmetic" });
    let result = arithmeticCheck(sc.userText, run.finalText);
    if (!result && verifierCandidates.length && !run.overBudget) {
      run.emit({ type: "model.selected", stepId: vStep.id, providerId: verifierCandidates[0]!.providerId, modelId: verifierCandidates[0]!.modelId, displayName: verifierCandidates[0]!.displayName, reason: "撰寫獨立驗證程式（在沙盒中實際執行）" });
      result = await programCheck(
        sc.userText,
        run.finalText,
        async (prompt) =>
          (await callWithFallback(run, sc.env, verifierCandidates, { step: vStep, system: sc.systemFor("verifier", verifierCandidates[0]!), messages: [{ role: "user", content: [{ type: "text", text: prompt }] }], effort: "low", target: "step", maxTokens: 1500 })).text,
        { ...this.d.config.sandbox, rootDir: path.join(this.d.config.dataDir, "sandbox") },
        run.signal,
      );
    }
    if (!result) {
      run.emit({ type: "task.completed", taskId: vStep.id, status: "skipped", detail: "沒有可驗證的數值結論" });
      return;
    }
    run.emit({ type: "verification.completed", stepId: vStep.id, result });
    run.emit({ type: "task.completed", taskId: vStep.id, status: result.verdict === "inconclusive" ? "skipped" : "succeeded", detail: result.summary });
    if (result.verdict === "fail" && run.mode !== "instant" && !run.overBudget) {
      // Evidence-based correction: the answer model sees the tool evidence; the original answer stays visible.
      const answerStep = sc.planned.plan.steps.find((s) => ["answer", "revise", "arbiter", "agent"].includes(s.id)) ?? sc.planned.plan.steps[0]!;
      const cands = sc.planned.candidatesFor(answerStep.id);
      run.respond("\n\n---\n\n**🔎 驗證未通過，以下為依工具證據重新檢查後的更正：**\n\n");
      await callWithFallback(run, sc.env, cands, {
        step: { ...answerStep, id: "correction", label: "依驗證證據更正" },
        system: sc.systemFor("answer", cands[0]!),
        messages: [
          ...sc.messages,
          { role: "assistant", content: [{ type: "text", text: run.finalText }] },
          { role: "user", content: [{ type: "text", text: `A deterministic verification tool disagrees with your answer:\n${result.summary}\nRecheck the computation carefully and give the corrected final answer concisely. If after checking you are certain your original answer is right, explain precisely why the check does not apply.` }] },
        ],
        effort: "high",
        target: "response",
      });
    }
  }

  private async videoContext(run: Run, f: FileRow, userText: string): Promise<VideoReport | null> {
    const CN: Record<string, number> = { 一: 1, 二: 2, 兩: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
    const slowM = /(?:放慢|慢放|減速|slow(?:\s*down)?)[^\d一二兩两三四五六七八九十]{0,6}([\d.]+|[一二兩两三四五六七八九十])\s*(?:倍|x|×|times)/i.exec(userText);
    const slow = slowM ? [slowM[0], "", String(CN[slowM[1]!] ?? Number(slowM[1]))] : null;
    run.emit({ type: "task.started", taskId: `video_${f.id}`, label: `影片處理：${f.name}` });
    try {
      const rep = await analyzeVideo(f.storage_path, path.join(this.d.config.dataDir, "media", run.requestId), { slowFactor: slow ? Number(slow[2]) : undefined, signal: run.signal });
      for (const a of rep.artifacts) {
        const ref = await this.d.artifacts.save(run.userId, { conversationId: run.conversationId, requestId: run.requestId, kind: a.kind, name: a.name, mediaType: a.mediaType, fromPath: a.path, meta: a.meta });
        run.emit({ type: "artifact.created", artifact: ref });
      }
      run.emit({ type: "task.completed", taskId: `video_${f.id}`, status: "succeeded", detail: rep.summary });
      return rep;
    } catch (e) {
      run.emit({ type: "task.completed", taskId: `video_${f.id}`, status: "failed", detail: (e as Error).message });
      return null;
    }
  }
}

/** Expose for strategies that need TOOLS list. */
export { TOOLS };
