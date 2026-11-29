import { useState } from "react";
import type { RunRecord } from "@synthesis/schemas";
import { Icon } from "../icons";
import { api } from "../api";
import { Markdown } from "./Markdown";
import type { LiveRun } from "../live";

export const STRATEGY_LABEL: Record<string, string> = {
  single: "單一模型",
  critic_revision: "草稿 → 批判 → 修正",
  parallel_ensemble: "多模型議會",
  tool_loop: "工具代理",
  image_generation: "影像生成",
  handoff: "創作交接",
};
const TYPE_LABEL: Record<string, string> = {
  chat: "對話", translation: "翻譯", factual: "事實", math: "數學", coding: "程式", writing: "寫作", analysis: "分析", long_document: "長文件",
  image_understanding: "圖片理解", image_generation: "圖片生成", video_analysis: "影片分析", research: "研究", data_analysis: "資料分析", personal: "個人", current_info: "即時資訊",
};
const STATUS_LABEL: Record<string, string> = { pending: "等待", running: "執行中", succeeded: "完成", failed: "失敗", skipped: "略過", cancelled: "已取消" };

const money = (v: number) => (v === 0 ? "$0" : v < 0.0001 ? "<$0.0001" : `$${v.toFixed(4)}`);
const secs = (ms?: number) => (ms === undefined ? "—" : `${(ms / 1000).toFixed(1)}s`);

/** Live step chips: reflect real step state from server events only. */
export function Progress({ run }: { run: LiveRun }) {
  if (!run.plan) {
    return (
      <div className="progress">
        <span className="step-chip" data-status="running">
          <span className="spinner" /> 理解與規劃中
        </span>
      </div>
    );
  }
  const tasks = Object.entries(run.activeTasks).filter(([id]) => !run.steps.some((s) => s.id === id));
  return (
    <div className="progress" aria-live="polite">
      <span className="chip accent">{STRATEGY_LABEL[run.plan.strategy] ?? run.plan.strategy}</span>
      {tasks.map(([id, t]) => (
        <span key={id} className="step-chip" data-status={t.status === "running" ? "running" : t.status === "failed" ? "failed" : "succeeded"}>
          {t.status === "running" ? <span className="spinner" /> : t.status === "failed" ? <Icon.xCircle size={13} /> : <Icon.check size={13} />}
          {t.label}
        </span>
      ))}
      {run.steps.map((s) => (
        <span key={s.id} className="step-chip" data-status={s.status} title={s.error ?? ""}>
          {s.status === "running" ? <span className="spinner" /> : s.status === "succeeded" ? <Icon.check size={13} /> : s.status === "failed" ? <Icon.xCircle size={13} /> : <span className="dot" style={{ opacity: 0.4 }} />}
          {s.label}
          {s.modelId && <span className="muted">· {s.modelId}</span>}
        </span>
      ))}
      {run.tools.map((t) => (
        <span key={t.id} className="step-chip" data-status={t.error ? "failed" : t.summary ? "succeeded" : "running"}>
          {t.summary || t.error ? <Icon.tool size={13} /> : <span className="spinner" />}
          {t.name}
          {t.summary && <span className="muted ellipsis" style={{ maxWidth: 220 }}>· {t.summary}</span>}
        </span>
      ))}
    </div>
  );
}

const DECISION_LABEL: Record<string, string> = { approved: "已允許", denied: "已拒絕", expired: "已逾時", retry: "已選擇重試" };

export function ApprovalCard({ a }: { a: LiveRun["approvals"][number] }) {
  const [busy, setBusy] = useState(false);
  if (a.kind === "downgrade") return <DowngradeCard a={a} />;
  const decide = async (decision: "approved" | "denied") => {
    setBusy(true);
    try {
      await api(`/api/approvals/${a.id}`, { body: { decision } });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="approval" role="alertdialog" aria-label="需要授權">
      <div className="row">
        <Icon.alert size={18} />
        <strong>{a.summary}</strong>
      </div>
      <pre className="mono tiny" style={{ margin: 0, whiteSpace: "pre-wrap", color: "var(--text-2)" }}>{JSON.stringify(a.details, null, 2).slice(0, 800)}</pre>
      {a.decision ? (
        <span className={`chip ${a.decision === "approved" ? "ok" : "danger"}`}>{DECISION_LABEL[a.decision] ?? a.decision}</span>
      ) : (
        <div className="row">
          <button className="btn primary sm" disabled={busy} onClick={() => decide("approved")}>允許</button>
          <button className="btn sm" disabled={busy} onClick={() => decide("denied")}>拒絕</button>
        </div>
      )}
    </div>
  );
}

/** Ω MAX "no silent downgrade" dialog: reason, what changes, and the user's choice. */
function DowngradeCard({ a }: { a: LiveRun["approvals"][number] }) {
  const [busy, setBusy] = useState(false);
  const d = a.details as { from?: string; to?: string | null; reason?: string; affected?: string[]; options?: string[] };
  const options = (d.options ?? ["approved:改用替代模型", "denied:停止"]).map((o) => o.split(":") as [string, string]);
  const decide = async (decision: string) => {
    setBusy(true);
    try {
      await api(`/api/approvals/${a.id}`, { body: { decision } });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="approval" role="alertdialog" aria-label="模型無法使用，需要你的選擇">
      <div className="row">
        <Icon.alert size={18} />
        <strong>{a.summary}</strong>
      </div>
      <dl className="kv small" style={{ margin: 0 }}>
        {d.from && (<><dt>原模型</dt><dd className="mono tiny">{d.from}</dd></>)}
        {d.to && (<><dt>替代模型</dt><dd className="mono tiny">{d.to}</dd></>)}
        {d.reason && (<><dt>原因</dt><dd className="tiny">{d.reason}</dd></>)}
        {!!d.affected?.length && (<><dt>影響</dt><dd className="tiny">{d.affected.join("；")}</dd></>)}
      </dl>
      {a.decision ? (
        <span className={`chip ${a.decision === "approved" || a.decision === "retry" ? "ok" : "danger"}`}>{DECISION_LABEL[a.decision] ?? a.decision}</span>
      ) : (
        <div className="row wrap">
          {options.map(([value, label], i) => (
            <button key={value} className={`btn sm ${i === 0 ? "primary" : ""}`} disabled={busy} onClick={() => decide(value)}>{label}</button>
          ))}
        </div>
      )}
    </div>
  );
}

const BASIS_LABEL: Record<string, string> = { documented: "官方文件記載", verified: "API 已實測接受", unconfirmed: "嘗試中（未經文件確認）", not_supported: "模型無此參數" };
const BILLING_LABEL: Record<string, string> = { local: "本地（免費）", sponsored: "平台贊助（你免費）", user_key: "你的金鑰（你同意付費）" };

/** "最高配置證明": requested vs actually submitted reasoning level, served model and who paid. */
function MaxConfigProof({ run }: { run: RunRecord }) {
  const rows = run.steps.filter((s) => s.reasoning || s.billingSource || s.servedModel);
  if (!rows.length) return null;
  return (
    <section>
      <h4>最高配置證明</h4>
      <div className="table-wrap">
        <table className="data">
          <thead><tr><th>步驟</th><th>模型（實際回報）</th><th>推理：要求 → 送出</th><th>依據</th><th>付費來源</th></tr></thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id}>
                <td>{s.label}</td>
                <td className="mono tiny">{s.modelId}{s.servedModel && s.servedModel !== s.modelId ? ` → ${s.servedModel}` : ""}</td>
                <td className="mono tiny">{s.reasoning ? `${s.reasoning.requested} → ${s.reasoning.submitted ?? "（無參數）"}` : "—"}{s.reasoning?.parameter && <div className="tiny muted">{s.reasoning.parameter}</div>}</td>
                <td className="tiny" style={{ whiteSpace: "normal", maxWidth: 240 }}>{s.reasoning ? BASIS_LABEL[s.reasoning.basis] ?? s.reasoning.basis : "—"}{s.reasoning?.note && <div className="tiny muted">{s.reasoning.note}</div>}</td>
                <td className="tiny">{s.billingSource ? BILLING_LABEL[s.billingSource] ?? s.billingSource : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function VerificationBadge({ run }: { run: RunRecord }) {
  const v = run.verification.at(-1);
  if (!v) return null;
  return v.verdict === "pass" ? (
    <span className="chip ok"><Icon.checkCircle size={13} /> 已驗證</span>
  ) : v.verdict === "fail" ? (
    <span className="chip danger"><Icon.xCircle size={13} /> 驗證未通過</span>
  ) : (
    <span className="chip warn"><Icon.info size={13} /> 驗證無定論</span>
  );
}

export function RunDetails({ run, live }: { run: RunRecord; live?: boolean }) {
  const plan = run.plan;
  if (!plan) return null;
  const models = [...new Set(run.steps.filter((s) => s.modelId).map((s) => s.modelId!))];
  const members = run.steps.filter((s) => s.role === "member" || s.role === "draft" || s.role === "critic");
  return (
    <details className="run">
      <summary>
        <Icon.chevron size={14} className="chev" />
        <span>執行詳情</span>
        <span className="chip">{STRATEGY_LABEL[plan.strategy] ?? plan.strategy}</span>
        <span className="tiny ellipsis" style={{ maxWidth: 260 }}>{models.join("、")}</span>
        <VerificationBadge run={run} />
        {plan.dataPolicy.localOnly && <span className="chip ok"><Icon.shield size={13} /> 僅本地</span>}
        <span className="spacer" />
        {!live && <span className="tiny num">{secs(run.durationMs)} · {money(run.usage.costUsd)}{run.usage.estimated ? "（估）" : ""}</span>}
      </summary>
      <div className="run-body">
        <section>
          <h4>決策理由</h4>
          <ul style={{ margin: 0, paddingLeft: "1.2em" }}>
            {plan.reasons.map((r, i) => <li key={i}>{r}</li>)}
          </ul>
        </section>
        <section>
          <h4>任務剖析（本地規則式分析）</h4>
          <dl className="kv">
            <dt>類型</dt>
            <dd>{plan.profile.taskTypes.map((t) => TYPE_LABEL[t] ?? t).join("、")}（主要：{TYPE_LABEL[plan.profile.primaryType] ?? plan.profile.primaryType}）</dd>
            <dt>複雜度</dt>
            <dd className="num">{plan.profile.complexity}</dd>
            <dt>語言</dt>
            <dd>{plan.profile.language}</dd>
            <dt>敏感度</dt>
            <dd>{plan.profile.sensitivity === "none" ? "未偵測到" : `${plan.profile.sensitivity === "high" ? "高" : "低"}（${plan.profile.sensitiveSignals.join("、")}）`}</dd>
          </dl>
        </section>
        <section>
          <h4>步驟與模型</h4>
          <div className="table-wrap">
            <table className="data steps-table">
              <thead>
                <tr><th>步驟</th><th>模型</th><th>狀態</th><th className="r">延遲</th><th className="r">Tokens（入/出）</th><th className="r">成本</th></tr>
              </thead>
              <tbody>
                {run.steps.map((s) => (
                  <tr key={s.id}>
                    <td>{s.label}</td>
                    <td className="mono tiny">{s.providerId ? `${s.providerId}/${s.modelId}` : "—"}</td>
                    <td>{STATUS_LABEL[s.status] ?? s.status}{s.error && <div className="tiny" style={{ color: "var(--danger)", whiteSpace: "normal", maxWidth: 260 }}>{s.error.slice(0, 160)}</div>}</td>
                    <td className="r">{secs(s.latencyMs)}</td>
                    <td className="r">{s.usage ? `${s.usage.inputTokens.toLocaleString()} / ${s.usage.outputTokens.toLocaleString()}` : "—"}</td>
                    <td className="r">{s.usage ? money(s.usage.costUsd) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <MaxConfigProof run={run} />
        {members.some((m) => m.output) && (
          <section>
            <h4>{plan.strategy === "parallel_ensemble" ? "議會成員的獨立分析" : "草稿與批判"}</h4>
            <div className="council">
              {members.filter((m) => m.output).map((m) => (
                <div className="member" key={m.id}>
                  <header>
                    <strong>{m.label}</strong>
                    <span className="mono">{m.modelId}</span>
                  </header>
                  <Markdown text={m.output!} />
                </div>
              ))}
            </div>
          </section>
        )}
        {run.tools.length > 0 && (
          <section>
            <h4>工具呼叫</h4>
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>工具</th><th>參數</th><th>結果</th><th className="r">耗時</th></tr></thead>
                <tbody>
                  {run.tools.map((t) => (
                    <tr key={t.id}>
                      <td className="mono tiny">{t.name}</td>
                      <td className="mono tiny" style={{ maxWidth: 260, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>{JSON.stringify(t.arguments).slice(0, 300)}</td>
                      <td style={{ color: t.error ? "var(--danger)" : undefined }}>{t.error ?? t.summary ?? "—"}</td>
                      <td className="r">{t.durationMs ? `${t.durationMs} ms` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
        {run.verification.length > 0 && (
          <section>
            <h4>驗證</h4>
            <div style={{ display: "grid", gap: 6 }}>
              {run.verification.map((v, i) => (
                <div key={i} className={`notice ${v.verdict === "pass" ? "ok" : v.verdict === "fail" ? "danger" : ""}`}>
                  {v.verdict === "pass" ? <Icon.checkCircle size={16} /> : v.verdict === "fail" ? <Icon.xCircle size={16} /> : <Icon.info size={16} />}
                  <div>
                    <div className="small"><strong>{v.method === "deterministic_arithmetic" ? "確定性計算" : v.method === "sandbox_program" ? "沙盒程式驗證" : v.method === "citation_check" ? "引用檢查" : v.method}</strong>：{v.verdict === "pass" ? "通過" : v.verdict === "fail" ? "未通過" : "無定論"}</div>
                    <div className="tiny">{v.summary}</div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
        {run.citations.length > 0 && (
          <section>
            <h4>來源</h4>
            <div className="citations">
              {run.citations.map((c, i) => (
                <div className="citation small" key={c.id}>
                  <span className="n">{i + 1}</span>
                  <div className="grow">
                    {c.url ? <a href={c.url} target="_blank" rel="noopener noreferrer">{c.title}</a> : <span>{c.title}</span>}
                    {c.location && <span className="muted"> · {c.location}</span>}
                    {c.snippet && <div className="tiny muted ellipsis">{c.snippet}</div>}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
        {run.memoriesUsed.length > 0 && (
          <section>
            <h4>使用的記憶</h4>
            <ul style={{ margin: 0, paddingLeft: "1.2em" }}>
              {run.memoriesUsed.map((m) => <li key={m.id} className="small">{m.preview}</li>)}
            </ul>
          </section>
        )}
        <section>
          <h4>資料處理</h4>
          <dl className="kv small">
            <dt>隱私模式</dt>
            <dd>{plan.dataPolicy.privacyMode}{plan.dataPolicy.localOnly ? "（僅本地，不外傳）" : ""}</dd>
            <dt>允許的提供者</dt>
            <dd>{plan.dataPolicy.allowedProviders.join("、")}</dd>
            <dt>記憶外送</dt>
            <dd>{plan.dataPolicy.memoryShared ? "允許（不含敏感記憶）" : "不外送"}</dd>
            {run.localization && (
              <>
                <dt>在地化</dt>
                <dd>{run.localization.method}，轉換 {run.localization.changedChars} 字</dd>
              </>
            )}
            <dt>用量</dt>
            <dd className="num">{run.usage.inputTokens.toLocaleString()} 入 / {run.usage.outputTokens.toLocaleString()} 出 · {money(run.usage.costUsd)}（依公開價目估算）</dd>
          </dl>
        </section>
        <details>
          <summary className="small muted" style={{ cursor: "pointer" }}>候選模型與路由評分（{plan.candidates.length}）</summary>
          <div className="table-wrap" style={{ marginTop: 8 }}>
            <table className="data">
              <thead><tr><th>模型</th><th className="r">分數</th><th>原因</th></tr></thead>
              <tbody>
                {plan.candidates.map((c) => (
                  <tr key={`${c.providerId}/${c.modelId}`} style={{ opacity: c.eligible ? 1 : 0.6 }}>
                    <td className="tiny"><div>{c.displayName}</div><div className="mono muted">{c.providerId}</div></td>
                    <td className="r">{c.eligible ? c.score.toFixed(3) : "排除"}</td>
                    <td className="tiny">{c.reasons.join("；")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </div>
    </details>
  );
}
