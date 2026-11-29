import { useState } from "react";
import type { LocalModelStatus, ModelInfo, ToolInfo } from "@synthesis/schemas";
import { api } from "../api";
import { Icon } from "../icons";
import { CapabilityBars } from "../components/Charts";
import { toast, useData } from "../state";

export const DIM_LABEL: Record<string, string> = {
  general: "通用", reasoning: "推理", math: "數學", coding: "程式", writing: "寫作", chinese: "中文", long_context: "長上下文",
  vision: "視覺", tool_use: "工具使用", instruction_following: "指令遵循", creativity: "創意",
};
const PROVIDER_NAME: Record<string, string> = { openai: "OpenAI", gemini: "Google Gemini", anthropic: "Anthropic Claude", deepseek: "DeepSeek", doubao: "豆包（火山方舟）", xai: "xAI Grok", meta: "Meta Model API", local: "本地模型", midjourney: "Midjourney", apple: "Apple Intelligence" };

export function Models() {
  const [tab, setTab] = useState<"models" | "local" | "tools" | "discovery">("models");
  return (
    <div className="page">
      <div className="page-inner">
        <h1>模型觀測台</h1>
        <p className="lede">每個模型的能力分數都有出處：「先驗」來自官方文件定位（尚未實測，不確定性高），「n=…」表示已混入評測實驗室的實測結果。路由只依這些分數、可用性、成本與隱私條件決定。</p>
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === "models"} onClick={() => setTab("models")}>模型與能力圖譜</button>
          <button role="tab" aria-selected={tab === "local"} onClick={() => setTab("local")}>本地模型管理</button>
          <button role="tab" aria-selected={tab === "tools"} onClick={() => setTab("tools")}>工具登錄</button>
          <button role="tab" aria-selected={tab === "discovery"} onClick={() => setTab("discovery")}>模型探索</button>
        </div>
        {tab === "models" && <ModelList />}
        {tab === "local" && <Local />}
        {tab === "tools" && <Tools />}
        {tab === "discovery" && <Discovery />}
      </div>
    </div>
  );
}

function ModelList() {
  const { data } = useData<ModelInfo[]>("/api/models");
  const [onlyAvail, setOnlyAvail] = useState(false);
  if (!data) return <div className="empty">載入中…</div>;
  const groups = Object.entries(
    data.filter((m) => !onlyAvail || m.available).reduce<Record<string, ModelInfo[]>>((a, m) => ((a[m.providerId] ??= []).push(m), a), {}),
  );
  return (
    <>
      {(() => {
        const local = data.filter((m) => m.local && m.modalities.output.includes("text") && m.providerId === "local");
        const cloudOff = data.filter((m) => !m.local && !m.available).length;
        const localOk = local.some((m) => m.available);
        return (
          <div className={`notice small ${localOk ? "" : "warn"}`} style={{ marginBottom: 12 }}>
            <Icon.info size={16} />
            <div>
              <div><strong>本地模型：</strong>{localOk ? `${local.filter((m) => m.available).length} 個可用（在這台伺服器上執行，免費）` : local[0]?.unavailableReason ?? "沒有設定本地模型"}</div>
              {cloudOff > 0 && <div><strong>雲端模型：</strong>{cloudOff} 個不可用是預期狀態——需要你的 API 金鑰（並在「設定 → 模型與資源」同意付費）或營運者提供的贊助額度；SYNTHESIS 不會在未經同意下使用付費服務。</div>}
            </div>
          </div>
        );
      })()}
      <div className="row" style={{ marginBottom: 12 }}>
        <span className="small muted">{data.filter((m) => m.available).length} / {data.length} 個模型目前可用</span>
        <span className="spacer" />
        <label className="row small"><input type="checkbox" checked={onlyAvail} onChange={(e) => setOnlyAvail(e.target.checked)} />只顯示可用</label>
      </div>
      {groups.map(([pid, models]) => (
        <section key={pid}>
          <h2>{PROVIDER_NAME[pid] ?? pid}</h2>
          <div className="grid-2">
            {models.map((m) => (
              <article className="card" key={m.modelId} style={{ display: "grid", gap: 10 }}>
                <div className="row wrap">
                  <strong>{m.displayName}</strong>
                  <span className={`chip ${m.available ? "ok" : ""}`}><span className="dot" />{m.available ? "可用" : "不可用"}</span>
                  <span className="chip">{m.tier}</span>
                </div>
                <div className="mono tiny muted">{m.providerId}/{m.modelId}</div>
                {!m.available && m.unavailableReason && <div className="tiny muted">{m.unavailableReason}</div>}
                <dl className="kv tiny">
                  <dt>價格</dt>
                  <dd>{m.pricing ? (m.pricing.inputPerMTok === 0 ? "自行部署（不計 API 費用）" : `$${m.pricing.inputPerMTok} / $${m.pricing.outputPerMTok} 每百萬 tokens（入/出）`) : "未知（以保守假設估算）"}</dd>
                  <dt>上下文</dt>
                  <dd>{m.contextTokens ? `${m.contextTokens.toLocaleString()} tokens` : "未於官方頁面確認"}</dd>
                  <dt>輸入</dt>
                  <dd>{m.modalities.input.join("、")}</dd>
                  <dt>能力</dt>
                  <dd>{m.features.join("、")}</dd>
                  <dt>推理等級</dt>
                  <dd title={m.reasoning?.source}>
                    {m.reasoning
                      ? `${m.reasoning.levels.join(" / ")}（文件最高 ${m.reasoning.documentedMax}${m.reasoning.unconfirmed.length ? `；Ω MAX 另會嘗試 ${m.reasoning.unconfirmed.join("、")}，以 API 實測結果為準` : ""}）`
                      : "無文件記載的推理參數"}
                  </dd>
                  {m.license && (<><dt>授權</dt><dd>{m.license}</dd></>)}
                  <dt>資料狀態</dt>
                  <dd>{m.documentationStatus}</dd>
                </dl>
                {m.features.includes("image_generation") ? (
                  <div className="tiny muted">影像生成模型：不參與文字路由評分。</div>
                ) : (
                  <CapabilityBars scores={m.scores as never} labels={DIM_LABEL} />
                )}
              </article>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

function Local() {
  const { data, reload } = useData<LocalModelStatus & { catalog?: { id: string; displayName: string; license: string; sizeBytes: number; installed: boolean; notes: string }[]; downloads?: Record<string, { received: number; total: number; status: string; error?: string }> }>("/api/local");
  const [busy, setBusy] = useState<string | null>(null);
  const action = async (id: string, act: "load" | "unload" | "verify") => {
    setBusy(`${id}:${act}`);
    try {
      const r = await api<{ matches?: boolean | null; sha256?: string }>(`/api/local/models/${id}/${act}`, { body: {} });
      if (act === "verify") toast(r.matches === null ? `SHA-256：${r.sha256?.slice(0, 16)}…（無官方雜湊可比對）` : r.matches ? "SHA-256 驗證通過" : "SHA-256 不一致！", r.matches === false ? "error" : "info");
      await reload();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };
  if (!data) return <div className="empty">載入中…</div>;
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div className={`notice ${data.reachable ? "ok" : "warn"}`}>
        {data.reachable ? <Icon.checkCircle size={18} /> : <Icon.alert size={18} />}
        <div>
          <div><strong>本地推論端點</strong> <span className="mono small">{data.endpoint}</span></div>
          <div className="small">{data.reachable ? "已連線。資料在你的伺服器上處理，不傳給第三方。" : `無法連線：${data.error ?? ""}。請執行 pnpm dev:local-inference，或在設定中改為 Ollama / vLLM 端點。`}</div>
        </div>
      </div>
      {data.models.length > 0 && (
        <div className="card">
          <div className="genui-title" style={{ marginBottom: 8 }}>已安裝的模型</div>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>模型</th><th>授權</th><th className="r">大小</th><th>狀態</th><th /></tr></thead>
              <tbody>
                {data.models.map((m) => (
                  <tr key={m.id}>
                    <td><div>{m.id}</div><div className="mono tiny muted">{m.file}</div></td>
                    <td className="small">{m.license}</td>
                    <td className="r">{(m.sizeBytes / 1e6).toFixed(0)} MB</td>
                    <td>{m.loaded ? <span className="chip ok">已載入</span> : <span className="chip">未載入</span>}</td>
                    <td>
                      <div className="row" style={{ justifyContent: "flex-end" }}>
                        <button className="btn sm" disabled={!!busy} onClick={() => void action(m.id, m.loaded ? "unload" : "load")}>{busy === `${m.id}:load` || busy === `${m.id}:unload` ? "…" : m.loaded ? "卸載" : "載入"}</button>
                        <button className="btn sm" disabled={!!busy} onClick={() => void action(m.id, "verify")}>{busy === `${m.id}:verify` ? "計算中…" : "驗證完整性"}</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {data.catalog && (
        <div className="card">
          <div className="genui-title">可下載的開放權重模型（白名單）</div>
          <div className="tiny muted" style={{ marginBottom: 8 }}>只允許從白名單下載，並在完成後比對 SHA-256。</div>
          <div className="list">
            {data.catalog.map((c) => {
              const d = data.downloads?.[c.id];
              return (
                <div key={c.id} className="row wrap">
                  <div className="grow">
                    <div>{c.displayName}</div>
                    <div className="tiny muted">{c.license} · {(c.sizeBytes / 1e6).toFixed(0)} MB · {c.notes}</div>
                    {d && d.status === "downloading" && <div className="tiny">下載中 {Math.round((d.received / d.total) * 100)}%</div>}
                    {d?.error && <div className="tiny" style={{ color: "var(--danger)" }}>{d.error}</div>}
                  </div>
                  {c.installed ? <span className="chip ok">已安裝</span> : (
                    <button className="btn sm" disabled={d?.status === "downloading"} onClick={async () => { await api("/api/local/download", { body: { catalogId: c.id } }); toast("開始下載"); setTimeout(() => void reload(), 1500); }}>下載</button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function Tools() {
  const { data } = useData<ToolInfo[]>("/api/tools");
  const RISK: Record<string, string> = { read_only: "唯讀", compute: "隔離運算", network_read: "網路讀取", side_effect: "有外部影響" };
  return (
    <div className="list">
      {data?.map((t) => (
        <div key={t.name} style={{ display: "grid", gap: 4 }}>
          <div className="row wrap">
            <strong>{t.title}</strong>
            <span className="mono tiny muted">{t.name}</span>
            <span className="chip">{RISK[t.risk]}</span>
            {t.requiresApproval && <span className="chip warn">需授權</span>}
            <span className={`chip ${t.available ? "ok" : ""}`}>{t.available ? "可用" : "不可用"}</span>
          </div>
          <div className="small muted">{t.description}</div>
          {!t.available && t.unavailableReason && <div className="tiny">{t.unavailableReason}</div>}
        </div>
      ))}
    </div>
  );
}

interface DiscoveryEvent {
  id: string;
  providerId: string;
  modelId: string;
  kind: string;
  detectedAt: string;
}
interface DiscoveryOutcome {
  providerId: string;
  ok: boolean;
  listed: number;
  added: string[];
  missing: string[];
  error?: string;
}

const KIND_LABEL: Record<string, string> = { added: "新發現（候選，尚未評測）", missing: "官方清單中未出現", reappeared: "重新出現" };

function Discovery() {
  const { data, reload } = useData<DiscoveryEvent[]>("/api/models/discovery");
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<DiscoveryOutcome[] | null>(null);
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div className="notice"><Icon.info size={18} /><div>透過各供應商官方的模型清單端點（免費呼叫）比對登錄表。新出現的模型 ID 只會成為「候選」：在評測實驗室實測前不參與自動路由，也不會因為名稱較新就被視為較強。每 24 小時自動檢查一次。</div></div>
      <div className="row">
        <button className="btn sm primary" disabled={busy} onClick={async () => {
          setBusy(true);
          try {
            setLast(await api<DiscoveryOutcome[]>("/api/models/discovery/run", { body: {} }));
            reload();
          } catch (e) {
            toast((e as Error).message, "error");
          } finally {
            setBusy(false);
          }
        }}>{busy ? "檢查中…" : "立即檢查"}</button>
      </div>
      {last && (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>提供者</th><th>結果</th><th className="r">清單模型數</th><th>新發現</th><th>未列出</th></tr></thead>
            <tbody>
              {last.map((o) => (
                <tr key={o.providerId}>
                  <td>{PROVIDER_NAME[o.providerId] ?? o.providerId}</td>
                  <td className="tiny" style={{ whiteSpace: "normal", maxWidth: 260 }}>{o.ok ? "成功" : o.error}</td>
                  <td className="r">{o.ok ? o.listed : "—"}</td>
                  <td className="mono tiny">{o.added.join(", ") || "—"}</td>
                  <td className="mono tiny">{o.missing.join(", ") || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="table-wrap">
        <table className="data">
          <thead><tr><th>時間</th><th>提供者</th><th>模型 ID</th><th>事件</th></tr></thead>
          <tbody>
            {data?.map((e) => (
              <tr key={e.id}>
                <td className="tiny">{new Date(e.detectedAt).toLocaleString()}</td>
                <td>{PROVIDER_NAME[e.providerId] ?? e.providerId}</td>
                <td className="mono tiny">{e.modelId}</td>
                <td className="small">{KIND_LABEL[e.kind] ?? e.kind}</td>
              </tr>
            ))}
            {!data?.length && <tr><td colSpan={4} className="muted">尚無探索紀錄</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
