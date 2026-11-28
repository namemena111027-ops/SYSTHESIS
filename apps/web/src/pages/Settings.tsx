import { useState } from "react";
import { MODES, type ProviderStatus, type UsageSummary, type UserSettings } from "@synthesis/schemas";
import { api } from "../api";
import { Icon } from "../icons";
import { SeriesChart } from "../components/Charts";
import { toast, useApp, useData } from "../state";

const CONNECTION: Record<string, { label: string; cls: string }> = {
  connected: { label: "已連接", cls: "ok" },
  untested: { label: "已設定（未測試）", cls: "accent" },
  needs_credentials: { label: "尚未連接", cls: "" },
  error: { label: "連線錯誤", cls: "danger" },
  unreachable: { label: "端點無法連線", cls: "warn" },
  native_only: { label: "需原生 App", cls: "warn" },
  handoff_only: { label: "人工交接", cls: "warn" },
};

export function Settings() {
  const [tab, setTab] = useState<"general" | "providers" | "privacy" | "budget">("general");
  return (
    <div className="page">
      <div className="page-inner" style={{ maxWidth: 820 }}>
        <h1>設定</h1>
        <p className="lede">個人化、模型提供者、隱私與預算。所有設定都儲存在伺服器上的你的帳號中。</p>
        <div className="tabs" role="tablist">
          {(
            [
              ["general", "一般與個人化"],
              ["providers", "模型提供者"],
              ["privacy", "隱私與記憶"],
              ["budget", "預算與用量"],
            ] as const
          ).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>
          ))}
        </div>
        {tab === "general" && <General />}
        {tab === "providers" && <Providers />}
        {tab === "privacy" && <Privacy />}
        {tab === "budget" && <Budget />}
      </div>
    </div>
  );
}

function Row({ title, desc, children }: { title: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="row" style={{ justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
      <div style={{ minWidth: 200, flex: "1 1 240px" }}>
        <div style={{ fontWeight: 550 }}>{title}</div>
        {desc && <div className="small muted">{desc}</div>}
      </div>
      <div style={{ flex: "0 1 auto" }}>{children}</div>
    </div>
  );
}

function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="seg" role="group">
      {options.map(([v, l]) => (
        <button key={v} aria-pressed={value === v} onClick={() => onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button className="switch" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} />;
}

function useSettings() {
  const { settings, updateSettings } = useApp();
  const save = async (patch: Record<string, unknown>) => {
    try {
      await updateSettings(patch);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };
  return { s: settings, save };
}

function General() {
  const { s, save } = useSettings();
  const { theme, setTheme } = useApp();
  const [instr, setInstr] = useState<string | null>(null);
  if (!s) return null;
  const p = s.personality;
  return (
    <div className="list">
      <Row title="預設工作模式" desc="新對話預設使用的模式">
        <select className="select" value={s.defaultMode} onChange={(e) => void save({ defaultMode: e.target.value })} style={{ width: 200 }}>
          {MODES.map((m) => <option key={m.id} value={m.id}>{m.name}・{m.zhName}</option>)}
        </select>
      </Row>
      <Row title="回覆語言" desc="「自動」會依你的書寫語言判斷（繁體中文預設臺灣用語）">
        <select className="select" value={s.language} onChange={(e) => void save({ language: e.target.value })} style={{ width: 200 }}>
          <option value="auto">自動</option>
          <option value="zh-TW">繁體中文（臺灣）</option>
          <option value="zh-HK">繁體中文（香港）</option>
          <option value="zh-CN">简体中文</option>
          <option value="en">English</option>
          <option value="ja">日本語</option>
        </select>
      </Row>
      <Row title="外觀">
        <Seg value={theme} options={[["auto", "自動"], ["light", "淺色"], ["dark", "深色"]]} onChange={setTheme} />
      </Row>
      <Row title="語氣"><Seg value={p.tone} options={[["warm", "溫暖"], ["neutral", "中性"], ["concise", "精簡"], ["playful", "輕鬆"]]} onChange={(v) => void save({ personality: { tone: v } })} /></Row>
      <Row title="詳細程度"><Seg value={p.verbosity} options={[["brief", "簡短"], ["balanced", "適中"], ["detailed", "詳細"]]} onChange={(v) => void save({ personality: { verbosity: v } })} /></Row>
      <Row title="正式程度"><Seg value={p.formality} options={[["casual", "口語"], ["standard", "一般"], ["formal", "正式"]]} onChange={(v) => void save({ personality: { formality: v } })} /></Row>
      <Row title="批判性" desc="是否直接指出你的推論中的問題"><Seg value={p.criticality} options={[["gentle", "溫和"], ["balanced", "平衡"], ["rigorous", "嚴格"]]} onChange={(v) => void save({ personality: { criticality: v } })} /></Row>
      <Row title="引用來源"><Switch label="引用來源" on={p.citeSources} onChange={(v) => void save({ personality: { citeSources: v } })} /></Row>
      <div style={{ display: "grid", gap: 8 }}>
        <div style={{ fontWeight: 550 }}>自訂指示</div>
        <div className="small muted">每次回答都會參考（但不會凌駕誠實與安全規則）。</div>
        <textarea className="textarea" maxLength={4000} value={instr ?? p.customInstructions} onChange={(e) => setInstr(e.target.value)} placeholder="例如：我是高中生，請用容易理解的方式說明；程式碼請用 TypeScript。" />
        <div><button className="btn sm primary" disabled={instr === null} onClick={() => void save({ personality: { customInstructions: instr ?? "" } }).then(() => { setInstr(null); toast("已儲存"); })}>儲存自訂指示</button></div>
      </div>
    </div>
  );
}

function ProviderCard({ p, onChange }: { p: ProviderStatus; onChange: () => void }) {
  const [key, setKey] = useState("");
  const [base, setBase] = useState(p.baseUrl ?? "");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const c = CONNECTION[p.connection] ?? { label: p.connection, cls: "" };
  const editable = p.connection !== "native_only" && p.connection !== "handoff_only";
  const save = async () => {
    setBusy(true);
    try {
      await api(`/api/providers/${p.id}/credential`, { method: "PUT", body: { ...(key ? { apiKey: key } : {}), ...(base !== (p.baseUrl ?? "") ? { baseUrl: base || null } : {}) } });
      setKey("");
      const r = await api<{ ok: boolean; message: string }>(`/api/providers/${p.id}/test`, { body: {} });
      setResult(r);
      onChange();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card" style={{ display: "grid", gap: 10 }}>
      <div className="row wrap">
        <strong style={{ fontSize: 16 }}>{p.name}</strong>
        <span className={`chip ${c.cls}`}><span className="dot" />{c.label}</span>
        {p.circuit !== "closed" && <span className="chip danger">斷路器：{p.circuit === "open" ? "開啟" : "半開"}</span>}
        <span className="spacer" />
        <a className="small" href={p.docsUrl} target="_blank" rel="noopener noreferrer">官方文件</a>
      </div>
      <div className="small muted">初始分工假設：{p.role}</div>
      <ul className="small muted" style={{ margin: 0, paddingLeft: "1.2em" }}>
        {p.notes.map((n, i) => <li key={i}>{n}</li>)}
      </ul>
      {editable && (
        <>
          {p.needsCredential && (
            <label className="field">
              API 金鑰 {p.credentialLast4 && <span className="tiny">（目前：••••{p.credentialLast4}）</span>}
              <input className="input mono" type="password" autoComplete="off" spellCheck={false} placeholder={p.credentialLast4 ? "輸入新金鑰以取代" : "貼上金鑰（加密儲存，不會回傳到瀏覽器）"} value={key} onChange={(e) => setKey(e.target.value)} />
            </label>
          )}
          {(p.id === "local" || p.id === "deepseek" || p.id === "doubao" || p.id === "meta" || p.id === "openai") && (
            <label className="field">
              Base URL <span className="tiny">（預設：{p.defaultBaseUrl}）</span>
              <input className="input mono" placeholder={p.defaultBaseUrl ?? ""} value={base} onChange={(e) => setBase(e.target.value)} />
            </label>
          )}
          <div className="row wrap">
            <button className="btn sm primary" disabled={busy || (p.needsCredential && !key && !p.credentialLast4 && base === (p.baseUrl ?? ""))} onClick={save}>{busy ? "驗證中…" : p.needsCredential ? "儲存並測試" : "儲存並測試連線"}</button>
            {(p.credentialLast4 || p.baseUrl) && (
              <button className="btn sm danger" disabled={busy} onClick={async () => {
                if (!confirm(`移除 ${p.name} 的憑證？`)) return;
                await api(`/api/providers/${p.id}/credential`, { method: "DELETE" });
                setResult(null);
                onChange();
              }}>移除</button>
            )}
            {!p.needsCredential && !busy && (
              <button className="btn sm" onClick={async () => setResult(await api(`/api/providers/${p.id}/test`, { body: {} }))}>測試</button>
            )}
          </div>
          {(result || p.lastTestMessage) && (
            <div className={`notice small ${(result?.ok ?? p.connection === "connected") ? "ok" : "danger"}`}>{result?.message ?? p.lastTestMessage}</div>
          )}
        </>
      )}
    </div>
  );
}

function Providers() {
  const { data, reload } = useData<ProviderStatus[]>("/api/providers");
  const [brave, setBrave] = useState("");
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div className="notice"><Icon.info size={18} /><div>使用你自己的 API 金鑰（BYOK）。金鑰以 AES-256-GCM 加密存放，只會在伺服器端呼叫官方 API 時使用。消費者訂閱（例如 ChatGPT Plus、Claude Pro）不包含 API 額度。</div></div>
      {data?.map((p) => <ProviderCard key={p.id} p={p} onChange={reload} />)}
      <h2>工具服務</h2>
      <div className="card" style={{ display: "grid", gap: 8 }}>
        <strong>Brave Search API（網路搜尋工具）</strong>
        <div className="small muted">啟用 web_search 工具。未設定時，研究模式仍可使用維基百科、arXiv、Crossref 與網頁讀取。</div>
        <div className="row">
          <input className="input mono" type="password" placeholder="Brave Search 訂閱金鑰" value={brave} onChange={(e) => setBrave(e.target.value)} />
          <button className="btn sm primary" disabled={brave.length < 8} onClick={async () => {
            await api("/api/tool-credentials/brave_search", { method: "PUT", body: { apiKey: brave } });
            setBrave("");
            toast("已儲存 Brave Search 金鑰");
          }}>儲存</button>
        </div>
      </div>
    </div>
  );
}

function Privacy() {
  const { s, save } = useSettings();
  const { data: providers } = useData<ProviderStatus[]>("/api/providers");
  if (!s) return null;
  const all = providers?.map((p) => p.id) ?? [];
  const allowed = s.allowedProviders ?? all;
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="list">
        <Row title="隱私模式" desc="標準：依設定調度；受限：只用允許清單；私密：只用本地模型，絕不外傳">
          <Seg value={s.privacyMode === "private" ? "private" : s.privacyMode === "restricted" ? "restricted" : "standard"} options={[["standard", "標準"], ["restricted", "受限"], ["private", "私密"]]} onChange={(v) => void save({ privacyMode: v })} />
        </Row>
        <Row title="將繁體中文回覆轉為臺灣用語" desc="模型偶爾輸出簡體字時，以 OpenCC 轉換（會在執行詳情中標示轉換字數）">
          <Switch label="臺灣用語轉換" on={s.localization.convertToTraditional} onChange={(v) => void save({ localization: { convertToTraditional: v } })} />
        </Row>
      </div>
      <h2 style={{ margin: "8px 0 0" }}>允許的提供者</h2>
      <div className="list">
        {providers?.map((p) => (
          <Row key={p.id} title={p.name} desc={p.vendor}>
            <Switch label={p.name} on={allowed.includes(p.id)} onChange={(v) => {
              const next = v ? [...new Set([...allowed, p.id])] : allowed.filter((x) => x !== p.id);
              void save({ allowedProviders: next.length === all.length ? null : next });
            }} />
          </Row>
        ))}
      </div>
      <h2 style={{ margin: "8px 0 0" }}>記憶</h2>
      <div className="list">
        <Row title="啟用長期記憶" desc="關閉後不會讀取或寫入記憶"><Switch label="啟用記憶" on={s.memoryEnabled} onChange={(v) => void save({ memoryEnabled: v })} /></Row>
        <Row title="自動儲存" desc="明確：只有你說「記住…」時才儲存">
          <Seg value={s.memoryAutoSave} options={[["off", "關閉"], ["explicit", "明確要求"]]} onChange={(v) => void save({ memoryAutoSave: v })} />
        </Row>
        <Row title="允許將一般記憶提供給雲端模型" desc="敏感記憶與標記為「僅本地」的記憶永遠不會外送"><Switch label="記憶外送" on={s.memoryToExternal} onChange={(v) => void save({ memoryToExternal: v })} /></Row>
      </div>
    </div>
  );
}

function Budget() {
  const { s, save } = useSettings();
  const { data: u } = useData<UsageSummary>("/api/usage");
  const [draft, setDraft] = useState<UserSettings["budget"] | null>(null);
  if (!s) return null;
  const b = draft ?? s.budget;
  return (
    <div style={{ display: "grid", gap: 16 }}>
      {u && (
        <div className="stat-tiles">
          <div className="tile"><div className="l">今日花費（估算）</div><div className="v">${u.todayUsd.toFixed(4)}</div><div className="nt">上限 ${u.limits.dailyUsd}</div></div>
          <div className="tile"><div className="l">本月花費（估算）</div><div className="v">${u.monthUsd.toFixed(4)}</div><div className="nt">上限 ${u.limits.monthlyUsd}</div></div>
          <div className="tile"><div className="l">本月模型呼叫</div><div className="v">{u.byProvider.reduce((n, p) => n + p.calls, 0).toLocaleString()}</div><div className="nt">本地模型不計費</div></div>
        </div>
      )}
      <div className="list">
        {(
          [
            ["perRequestUsd", "單次請求上限（USD）", "超過時 SYNTHESIS 會排除過貴的模型或降級策略"],
            ["dailyUsd", "每日上限（USD）", "預估超過剩餘額度時會先請你授權"],
            ["monthlyUsd", "每月上限（USD）", ""],
          ] as const
        ).map(([k, t, d]) => (
          <Row key={k} title={t} desc={d}>
            <input className="input num" type="number" min={0} step={k === "perRequestUsd" ? 0.05 : 1} style={{ width: 140 }} value={b[k]} onChange={(e) => setDraft({ ...b, [k]: Number(e.target.value) })} />
          </Row>
        ))}
        <div><button className="btn sm primary" disabled={!draft} onClick={() => void save({ budget: b }).then(() => { setDraft(null); toast("已更新預算"); })}>儲存預算</button></div>
      </div>
      {u && u.byDay.length > 0 && (
        <SeriesChart spec={{ type: "chart", id: "usage-by-day", chartType: "bar", title: "近 30 天估算花費", yLabel: "USD", series: [{ name: "花費（USD）", points: u.byDay.map((d) => ({ x: d.day.slice(5), y: Number(d.costUsd.toFixed(6)) })) }], source: "model_invocations 帳本（依公開價目估算）" }} height={200} />
      )}
      {u && (
        <div className="card">
          <div className="genui-title" style={{ marginBottom: 8 }}>本月各提供者用量</div>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>提供者</th><th className="r">呼叫</th><th className="r">輸入 tokens</th><th className="r">輸出 tokens</th><th className="r">花費</th></tr></thead>
              <tbody>
                {u.byProvider.map((p) => <tr key={p.providerId}><td>{p.providerId}</td><td className="r">{p.calls}</td><td className="r">{p.inputTokens.toLocaleString()}</td><td className="r">{p.outputTokens.toLocaleString()}</td><td className="r">${p.costUsd.toFixed(4)}</td></tr>)}
                {!u.byProvider.length && <tr><td colSpan={5} className="muted">本月尚無模型呼叫</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
