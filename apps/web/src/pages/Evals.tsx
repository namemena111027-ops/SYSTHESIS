import { useEffect, useMemo, useState } from "react";
import { MODES, type EvalDatasetInfo, type EvalRunDTO, type ModelInfo } from "@synthesis/schemas";
import { api } from "../api";
import { Icon } from "../icons";
import { SeriesChart } from "../components/Charts";
import { toast, useData } from "../state";

interface Detail extends EvalRunDTO {
  results: { id: string; passed: boolean; reason: string; output: string; latencyMs: number; error?: string; meta?: Record<string, unknown> }[];
}

const targetLabel = (r: EvalRunDTO) => (r.providerId === "synthesis" ? `SYNTHESIS・${MODES.find((m) => `mode:${m.id}` === r.modelId)?.zhName ?? r.modelId}` : `${r.modelId}`);

export function Evals() {
  const { data: datasets } = useData<EvalDatasetInfo[]>("/api/evals/datasets");
  const { data: models } = useData<ModelInfo[]>("/api/models");
  const { data: runs, reload } = useData<EvalRunDTO[]>("/api/evals/runs");
  const [dataset, setDataset] = useState("math-arithmetic");
  const [target, setTarget] = useState("");
  const [limit, setLimit] = useState<number | "">("");
  const [open, setOpen] = useState<Detail | null>(null);
  const available = (models ?? []).filter((m) => m.available && !m.features.includes("image_generation"));

  useEffect(() => {
    if (!target && available[0]) setTarget(`model:${available[0].providerId}/${available[0].modelId}`);
  }, [available, target]);
  useEffect(() => {
    if (!runs?.some((r) => r.status === "running")) return;
    const t = setInterval(() => void reload(), 2000);
    return () => clearInterval(t);
  }, [runs, reload]);

  const start = async () => {
    const [kind, rest] = target.split(":") as ["model" | "system", string];
    const body =
      kind === "model"
        ? { datasetId: dataset, target: { kind, providerId: rest.split("/")[0], modelId: rest.split("/").slice(1).join("/") }, ...(limit ? { limit } : {}) }
        : { datasetId: dataset, target: { kind, mode: rest }, ...(limit ? { limit } : {}) };
    try {
      await api("/api/evals/runs", { body });
      toast("評測已開始");
      setTimeout(() => void reload(), 400);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };

  const ds = datasets?.find((d) => d.id === dataset);
  const comparison = useMemo(() => {
    const done = (runs ?? []).filter((r) => r.datasetId === dataset && r.status === "completed" && r.score !== null);
    const latest = new Map<string, EvalRunDTO>();
    for (const r of done) if (!latest.has(targetLabel(r))) latest.set(targetLabel(r), r);
    return [...latest.values()];
  }, [runs, dataset]);

  return (
    <div className="page">
      <div className="page-inner">
        <h1>評測實驗室</h1>
        <p className="lede">以程式化評分（不使用模型當裁判）實測單一模型或整個 SYNTHESIS 流程。模型層級的結果會更新能力圖譜；系統層級的結果用來比較融合策略是否真的帶來改善。</p>
        <div className="card" style={{ display: "grid", gap: 12 }}>
          <div className="grid-2">
            <label className="field">
              資料集
              <select className="select" value={dataset} onChange={(e) => setDataset(e.target.value)}>
                {datasets?.map((d) => <option key={d.id} value={d.id}>{d.name}（{d.size} 題）</option>)}
              </select>
            </label>
            <label className="field">
              評測對象
              <select className="select" value={target} onChange={(e) => setTarget(e.target.value)}>
                <optgroup label="單一模型（原始輸出）">
                  {available.map((m) => <option key={`${m.providerId}/${m.modelId}`} value={`model:${m.providerId}/${m.modelId}`}>{m.displayName}</option>)}
                </optgroup>
                <optgroup label="SYNTHESIS 完整流程">
                  {["adaptive", "instant", "deep", "council", "private"].map((id) => {
                    const m = MODES.find((x) => x.id === id)!;
                    return <option key={id} value={`system:${id}`}>SYNTHESIS・{m.zhName}</option>;
                  })}
                </optgroup>
              </select>
            </label>
          </div>
          {ds && <div className="small muted">{ds.description} 評分方式：{ds.grader}。能力維度：{ds.dimension}。</div>}
          <div className="row wrap">
            <label className="row small">題數上限 <input className="input num" style={{ width: 90 }} type="number" min={1} placeholder="全部" value={limit} onChange={(e) => setLimit(e.target.value ? Number(e.target.value) : "")} /></label>
            <span className="spacer" />
            <button className="btn primary" disabled={!target || !available.length} onClick={() => void start()}><Icon.flask size={16} />開始評測</button>
          </div>
          {!available.length && <div className="notice warn small">目前沒有可用的模型。請連接提供者或啟動本地推論。</div>}
        </div>

        {comparison.length >= 1 && (
          <>
            <h2>{ds?.name ?? dataset}：各對象最新通過率</h2>
            <SeriesChart spec={{ type: "chart", id: `eval-${dataset}`, chartType: "bar", unit: "%", series: [{ name: "通過率", points: comparison.map((r) => ({ x: targetLabel(r), y: Math.round((r.score ?? 0) * 1000) / 10 })) }], source: `評測實驗室，n = ${comparison.map((r) => r.n).join(" / ")}；小樣本，差異需謹慎解讀` }} height={220} />
          </>
        )}

        <h2>評測紀錄</h2>
        <div className="card table-wrap" style={{ padding: 0 }}>
          <table className="data">
            <thead><tr><th>對象</th><th>資料集</th><th>狀態</th><th className="r">通過</th><th className="r">通過率</th><th className="r">平均延遲</th><th className="r">成本</th><th>時間</th></tr></thead>
            <tbody>
              {(runs ?? []).map((r) => (
                <tr key={r.id} style={{ cursor: "pointer" }} onClick={async () => setOpen(await api<Detail>(`/api/evals/runs/${r.id}`))}>
                  <td className="small">{targetLabel(r)}</td>
                  <td className="small">{datasets?.find((d) => d.id === r.datasetId)?.name ?? r.datasetId}</td>
                  <td>{r.status === "running" ? <span className="chip accent"><span className="spinner" />執行中</span> : r.status === "completed" ? <span className="chip ok">完成</span> : <span className="chip danger">{r.status}</span>}</td>
                  <td className="r">{r.passed}/{r.n}</td>
                  <td className="r">{r.score === null ? "—" : `${(r.score * 100).toFixed(1)}%`}</td>
                  <td className="r">{r.meanLatencyMs ? `${(r.meanLatencyMs / 1000).toFixed(1)}s` : "—"}</td>
                  <td className="r">${r.costUsd.toFixed(4)}</td>
                  <td className="tiny muted">{new Date(r.startedAt).toLocaleString()}</td>
                </tr>
              ))}
              {!runs?.length && <tr><td colSpan={8} className="muted">尚無評測紀錄</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      {open && (
        <div className="modal-backdrop" onClick={() => setOpen(null)}>
          <div className="modal" style={{ width: "min(900px, 100%)" }} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="評測結果">
            <div className="row">
              <h2 style={{ margin: 0 }}>{targetLabel(open)}・{open.datasetId}</h2>
              <span className="spacer" />
              <button className="icon-btn" aria-label="關閉" onClick={() => setOpen(null)}><Icon.x size={18} /></button>
            </div>
            <p className="small muted">通過 {open.passed}/{open.n}（{open.score === null ? "—" : `${(open.score * 100).toFixed(1)}%`}）。每題的原始輸出與評分理由如下。</p>
            <div className="list">
              {open.results.map((r) => (
                <details key={r.id}>
                  <summary className="row" style={{ cursor: "pointer" }}>
                    {r.passed ? <span className="chip ok"><Icon.check size={12} />通過</span> : <span className="chip danger"><Icon.x size={12} />未通過</span>}
                    <span className="mono tiny">{r.id}</span>
                    <span className="small grow ellipsis">{r.reason}</span>
                    <span className="tiny muted num">{(r.latencyMs / 1000).toFixed(1)}s</span>
                  </summary>
                  <pre className="mono tiny" style={{ whiteSpace: "pre-wrap", margin: "8px 0 0", color: "var(--text-2)" }}>{r.error ?? r.output}</pre>
                  {r.meta && <div className="tiny muted">{JSON.stringify(r.meta)}</div>}
                </details>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
