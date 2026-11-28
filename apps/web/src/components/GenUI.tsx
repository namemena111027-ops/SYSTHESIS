import { useMemo, useState } from "react";
import { parseUiBlock, type TableComponent, type UiComponent } from "@synthesis/schemas";
import { Icon } from "../icons";
import { ChartFrame, FunctionPlot, SeriesChart, fmt } from "./Charts";

/** Renders a `synthesis-ui` block. Only schema-valid, registered components render; nothing model-authored executes. */
export function GenUIBlock({ body, streaming }: { body: string; streaming?: boolean }) {
  const parsed = useMemo(() => parseUiBlock(body), [body]);
  if (streaming && !parsed.ok) {
    return (
      <div className="genui row muted small">
        <span className="spinner" /> 正在產生互動元件…
      </div>
    );
  }
  if (!parsed.ok) {
    return (
      <div className="genui">
        <div className="notice warn small" style={{ marginBottom: 8 }}>
          <Icon.alert size={16} /> 互動元件未通過驗證，以原始內容顯示：{parsed.error}
        </div>
        <pre className="mono tiny" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{body.slice(0, 4000)}</pre>
      </div>
    );
  }
  return <Component c={parsed.component} />;
}

function Component({ c }: { c: UiComponent }) {
  switch (c.type) {
    case "chart":
      return <SeriesChart spec={c} />;
    case "function_plot":
      return <FunctionPlot spec={c} />;
    case "table":
      return <DataTable spec={c} />;
    case "timeline":
      return (
        <section className="genui">
          {c.title && <div className="genui-title" style={{ marginBottom: 10 }}>{c.title}</div>}
          <ol className="timeline">
            {c.items.map((it, i) => (
              <li key={i}>
                <div className="when">{it.time}</div>
                <div className="what">
                  <div style={{ fontWeight: 600 }}>{it.title}</div>
                  {it.detail && <div className="muted small">{it.detail}</div>}
                </div>
              </li>
            ))}
          </ol>
          {c.source && <div className="genui-foot">資料來源：{c.source}</div>}
        </section>
      );
    case "steps":
      return (
        <section className="genui">
          {c.title && <div className="genui-title" style={{ marginBottom: 8 }}>{c.title}</div>}
          <ol style={{ margin: 0, paddingLeft: 0, listStyle: "none", display: "grid", gap: 8 }}>
            {c.items.map((it, i) => (
              <li key={i} className="row" style={{ alignItems: "flex-start" }}>
                <span className={`chip ${it.status === "done" ? "ok" : it.status === "active" ? "accent" : ""}`} style={{ minWidth: 28, justifyContent: "center" }}>
                  {it.status === "done" ? <Icon.check size={13} /> : i + 1}
                </span>
                <div>
                  <div style={{ fontWeight: 600 }}>{it.title}</div>
                  {it.detail && <div className="muted small">{it.detail}</div>}
                </div>
              </li>
            ))}
          </ol>
        </section>
      );
    case "stat_cards":
      return (
        <section className="genui">
          <div className="stat-tiles">
            {c.items.map((it, i) => (
              <div className="tile" key={i}>
                <div className="l">{it.label}</div>
                <div className="v">
                  {typeof it.value === "number" ? fmt(it.value) : it.value}
                  {it.unit && <span className="small muted"> {it.unit}</span>}
                </div>
                {it.note && <div className="nt">{it.note}</div>}
              </div>
            ))}
          </div>
          {c.source && <div className="genui-foot">資料來源：{c.source}</div>}
        </section>
      );
    case "comparison":
      return (
        <section className="genui">
          {c.title && <div className="genui-title" style={{ marginBottom: 8 }}>{c.title}</div>}
          <div className="compare">
            {c.options.map((o, i) => (
              <div className="opt" key={i}>
                <div style={{ fontWeight: 650 }}>{o.name}</div>
                {o.pros.length > 0 && (
                  <ul>
                    {o.pros.map((p, j) => <li key={j}>＋ {p}</li>)}
                  </ul>
                )}
                {o.cons.length > 0 && (
                  <ul className="muted">
                    {o.cons.map((p, j) => <li key={j}>－ {p}</li>)}
                  </ul>
                )}
                {o.verdict && <div className="small" style={{ fontWeight: 600 }}>{o.verdict}</div>}
              </div>
            ))}
          </div>
        </section>
      );
    case "callout": {
      const IconC = c.tone === "warning" ? Icon.alert : c.tone === "success" ? Icon.checkCircle : Icon.info;
      return (
        <div className={`notice ${c.tone === "warning" ? "warn" : c.tone === "success" ? "ok" : ""}`} style={{ marginBottom: 14 }}>
          <IconC size={18} />
          <div>
            {c.title && <div style={{ fontWeight: 650, color: "var(--text)" }}>{c.title}</div>}
            <div>{c.body}</div>
          </div>
        </div>
      );
    }
  }
}

function DataTable({ spec }: { spec: TableComponent }) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const rows = useMemo(() => {
    if (!sort) return spec.rows;
    return [...spec.rows].sort((a, b) => {
      const x = a[sort.key];
      const y = b[sort.key];
      if (typeof x === "number" && typeof y === "number") return (x - y) * sort.dir;
      return String(x ?? "").localeCompare(String(y ?? ""), "zh-Hant") * sort.dir;
    });
  }, [spec.rows, sort]);
  return (
    <ChartFrame title={spec.title} source={spec.source} table={{ columns: spec.columns.map((c) => c.label), rows: spec.rows.map((r) => spec.columns.map((c) => (r[c.key] ?? "") as string | number)) }} csvName={spec.id ?? "table"}>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              {spec.columns.map((c) => (
                <th key={c.key} className={c.align === "right" ? "r" : ""} style={{ cursor: "pointer", textAlign: c.align ?? "left" }} onClick={() => setSort((s) => ({ key: c.key, dir: s?.key === c.key && s.dir === 1 ? -1 : 1 }))} aria-sort={sort?.key === c.key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
                  {c.label} {sort?.key === c.key ? (sort.dir === 1 ? "↑" : "↓") : ""}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {spec.columns.map((c) => {
                  const v = r[c.key];
                  return (
                    <td key={c.key} className={typeof v === "number" ? "r" : ""} style={{ textAlign: c.align ?? (typeof v === "number" ? "right" : "left") }}>
                      {v === null || v === undefined ? "—" : typeof v === "number" ? v.toLocaleString("en-US") : String(v)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ChartFrame>
  );
}
