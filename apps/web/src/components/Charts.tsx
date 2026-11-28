import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ChartComponent, FunctionPlotComponent } from "@synthesis/schemas";
import { Icon } from "../icons";

/* Charts follow the data-viz method: fixed categorical slot order (never cycled),
   thin marks, hairline solid grid, legend for ≥2 series, tooltip that never gates
   (every chart has a table view), text in text tokens, never in series colour. */

export const SERIES = ["var(--series-1)", "var(--series-2)", "var(--series-3)", "var(--series-4)", "var(--series-5)", "var(--series-6)", "var(--series-7)", "var(--series-8)"];

export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((e) => setW(Math.max(240, Math.round(e[0]!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (min === max) {
    const d = Math.abs(min) || 1;
    min -= d * 0.5;
    max += d * 0.5;
  }
  const span = max - min;
  const step0 = span / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(step0));
  const err = step0 / mag;
  const step = (err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1) * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const out: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) out.push(Math.round(v / step) * step);
  return out;
}

export function fmt(v: number, unit = ""): string {
  const a = Math.abs(v);
  let s: string;
  if (a >= 1e9) s = `${(v / 1e9).toFixed(a >= 1e10 ? 0 : 1)}B`;
  else if (a >= 1e6) s = `${(v / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  else if (a >= 1e4) s = `${(v / 1e3).toFixed(a >= 1e5 ? 0 : 1)}K`;
  else if (a !== 0 && a < 0.01) s = v.toPrecision(2);
  else s = Number(v.toFixed(a < 1 ? 3 : a < 100 ? 2 : 0)).toLocaleString("en-US");
  return unit ? `${s}${unit}` : s;
}

function download(name: string, data: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Rounded data-end, square at the baseline. */
function barPath(x: number, y0: number, y1: number, w: number, r = 4): string {
  const up = y1 < y0;
  const h = Math.abs(y1 - y0);
  const rr = Math.min(r, w / 2, h);
  if (h < 0.5) return "";
  if (up) return `M${x},${y0}V${y1 + rr}Q${x},${y1} ${x + rr},${y1}H${x + w - rr}Q${x + w},${y1} ${x + w},${y1 + rr}V${y0}Z`;
  return `M${x},${y0}V${y1 - rr}Q${x},${y1} ${x + rr},${y1}H${x + w - rr}Q${x + w},${y1} ${x + w},${y1 - rr}V${y0}Z`;
}

interface Frame {
  title?: string;
  subtitle?: string;
  source?: string;
  legend?: { name: string; color: string; kind: "line" | "box" }[];
  table: { columns: string[]; rows: (string | number)[][] };
  csvName: string;
  svgRef?: React.RefObject<SVGSVGElement | null>;
  children: ReactNode;
}

export function ChartFrame({ title, subtitle, source, legend, table, csvName, svgRef, children }: Frame) {
  const [showTable, setShowTable] = useState(false);
  return (
    <figure className="genui" style={{ margin: "0 0 14px" }}>
      <div className="genui-head">
        <div>
          {title && <div className="genui-title">{title}</div>}
          {subtitle && <div className="genui-sub">{subtitle}</div>}
        </div>
        <div className="row" style={{ gap: 2 }}>
          <button className="icon-btn sm" title={showTable ? "顯示圖表" : "顯示資料表"} aria-pressed={showTable} onClick={() => setShowTable((s) => !s)}>
            <Icon.table size={16} />
          </button>
          <button className="icon-btn sm" title="下載 CSV" onClick={() => download(`${csvName}.csv`, [table.columns, ...table.rows].map((r) => r.map(csvCell).join(",")).join("\n"), "text/csv")}>
            <Icon.download size={16} />
          </button>
          {svgRef && (
            <button
              className="icon-btn sm"
              title="下載 SVG"
              onClick={() => {
                const svg = svgRef.current;
                if (!svg) return;
                const clone = svg.cloneNode(true) as SVGSVGElement;
                clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
                const cs = getComputedStyle(svg);
                download(`${csvName}.svg`, clone.outerHTML.replace(/var\(--([\w-]+)\)/g, (_m, n: string) => cs.getPropertyValue(`--${n}`).trim() || "#888"), "image/svg+xml");
              }}
            >
              <Icon.image size={16} />
            </button>
          )}
        </div>
      </div>
      {legend && legend.length >= 2 && (
        <div className="legend" aria-label="圖例">
          {legend.map((l) => (
            <span key={l.name}>
              <i className={l.kind === "box" ? "box" : ""} style={{ background: l.color }} />
              {l.name}
            </span>
          ))}
        </div>
      )}
      {showTable ? (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>{table.columns.map((c) => <th key={c}>{c}</th>)}</tr>
            </thead>
            <tbody>
              {table.rows.slice(0, 500).map((r, i) => (
                <tr key={i}>{r.map((c, j) => <td key={j} className={typeof c === "number" ? "r" : ""}>{typeof c === "number" ? fmt(c) : c}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        children
      )}
      {source && <figcaption className="genui-foot">資料來源：{source}</figcaption>}
    </figure>
  );
}

interface Tip {
  x: number;
  y: number;
  title: string;
  rows: { name: string; value: string; color: string }[];
}

function Tooltip({ tip }: { tip: Tip | null }) {
  if (!tip) return null;
  return (
    <div className="tooltip" style={{ left: tip.x, top: tip.y }} role="status">
      <div className="tiny" style={{ marginBottom: 4 }}>{tip.title}</div>
      {tip.rows.map((r) => (
        <div className="tr" key={r.name}>
          <i style={{ background: r.color }} />
          <span className="tv">{r.value}</span>
          <span>{r.name}</span>
        </div>
      ))}
    </div>
  );
}

/* ───────────────────────── series chart (line / area / bar / scatter) ───────────────────────── */
export function SeriesChart({ spec, height = 240 }: { spec: ChartComponent; height?: number }) {
  const [wrapRef, width] = useWidth<HTMLDivElement>();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const type = spec.chartType;
  // Scatter keeps all-pairs distinguishability only for the first three slots.
  const series = spec.series.slice(0, type === "scatter" ? 3 : 8);
  const numericX = series.every((s) => s.points.every((p) => typeof p.x === "number"));
  const categories = useMemo(() => {
    const seen: string[] = [];
    for (const s of series) for (const p of s.points) if (!seen.includes(String(p.x))) seen.push(String(p.x));
    return seen;
  }, [series]);
  const ys = series.flatMap((s) => s.points.map((p) => p.y));
  const baseZero = type === "bar" || type === "area";
  const yTicks = niceTicks(baseZero ? Math.min(0, ...ys) : Math.min(...ys), baseZero ? Math.max(0, ...ys) : Math.max(...ys));
  const y0 = yTicks[0]!;
  const y1 = yTicks[yTicks.length - 1]!;
  const labelW = Math.max(...yTicks.map((t) => fmt(t, spec.unit).length)) * 6.6 + 10;
  const m = { t: 8, r: 14, b: spec.xLabel ? 40 : 26, l: labelW + (spec.yLabel ? 14 : 0) };
  const iw = width - m.l - m.r;
  const ih = height - m.t - m.b;
  const xsNum = numericX ? series.flatMap((s) => s.points.map((p) => p.x as number)) : [];
  const xTicksNum = numericX ? niceTicks(Math.min(...xsNum), Math.max(...xsNum), Math.max(2, Math.floor(iw / 80))) : [];
  const xd0 = numericX ? Math.min(...xsNum) : 0;
  const xd1 = numericX ? Math.max(...xsNum) : 1;
  const band = iw / Math.max(1, categories.length);
  const xPos = (x: number | string) => (numericX ? m.l + ((Number(x) - xd0) / (xd1 - xd0 || 1)) * iw : m.l + band * categories.indexOf(String(x)) + band / 2);
  const yPos = (y: number) => m.t + ih - ((y - y0) / (y1 - y0 || 1)) * ih;
  const color = (i: number) => SERIES[i]!;
  const label = (x: number | string) => (numericX ? fmt(Number(x)) : String(x));

  const xKeys = numericX ? [...new Set(xsNum)].sort((a, b) => a - b) : categories;
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * width;
    const py = ((e.clientY - r.top) / r.height) * height;
    if (type === "scatter") {
      let best: { d: number; s: number; p: (typeof series)[number]["points"][number] } | null = null;
      series.forEach((s, si) =>
        s.points.forEach((p) => {
          const d = Math.hypot(xPos(p.x) - px, yPos(p.y) - py);
          if (!best || d < best.d) best = { d, s: si, p };
        }),
      );
      const b = best as { d: number; s: number; p: { x: number | string; y: number } } | null;
      if (b && b.d <= 24) {
        setTip({ x: (xPos(b.p.x) / width) * r.width, y: (yPos(b.p.y) / height) * r.height, title: `${spec.xLabel ?? "x"}：${label(b.p.x)}`, rows: [{ name: series[b.s]!.name, value: fmt(b.p.y, spec.unit), color: color(b.s) }] });
      } else setTip(null);
      return;
    }
    // crosshair snaps to the nearest x position; one tooltip lists every series
    let nearest = xKeys[0]!;
    let bd = Infinity;
    for (const k of xKeys) {
      const d = Math.abs(xPos(k) - px);
      if (d < bd) {
        bd = d;
        nearest = k;
      }
    }
    const rows = series
      .map((s, si) => {
        const p = s.points.find((q) => String(q.x) === String(nearest));
        return p ? { name: s.name, value: fmt(p.y, spec.unit), color: color(si), y: p.y } : null;
      })
      .filter((v): v is NonNullable<typeof v> => !!v)
      .sort((a, b) => b.y - a.y);
    setHoverX(xPos(nearest));
    const topY = Math.min(...rows.map((r2) => yPos(r2.y)));
    setTip({ x: (xPos(nearest) / width) * r.width, y: (Math.max(m.t + 10, topY) / height) * r.height, title: `${spec.xLabel ? `${spec.xLabel}：` : ""}${label(nearest)}`, rows: rows.map(({ y: _y, ...rest }) => rest) });
  };

  const table = {
    columns: [spec.xLabel ?? "x", ...series.map((s) => s.name)],
    rows: xKeys.map((k) => [label(k), ...series.map((s) => s.points.find((p) => String(p.x) === String(k))?.y ?? "")]),
  };
  const xLabelEvery = numericX ? 1 : Math.max(1, Math.ceil(categories.length / Math.max(2, Math.floor(iw / 70))));
  const groupW = Math.min(band * 0.72, series.length * 24 + (series.length - 1) * 2);
  const barW = Math.max(2, Math.min(24, (groupW - (series.length - 1) * 2) / series.length));

  return (
    <ChartFrame title={spec.title} subtitle={spec.yLabel && !spec.title ? spec.yLabel : undefined} source={spec.source} legend={series.map((s, i) => ({ name: s.name, color: color(i), kind: type === "bar" || type === "area" ? "box" : "line" }))} table={table} csvName={spec.id ?? "chart"} svgRef={svgRef}>
      <div className="viz" ref={wrapRef}>
        <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} height={height} role="img" aria-label={`${spec.title ?? "圖表"}：${series.map((s) => s.name).join("、")}`} onPointerMove={onMove} onPointerLeave={() => (setTip(null), setHoverX(null))} style={{ touchAction: "pan-y" }}>
          {yTicks.map((t) => (
            <g key={t} className="tick">
              <line x1={m.l} x2={m.l + iw} y1={yPos(t)} y2={yPos(t)} stroke={t === 0 || t === y0 ? "var(--viz-axis)" : "var(--viz-grid)"} strokeWidth={1} shapeRendering="crispEdges" />
              <text x={m.l - 8} y={yPos(t)} dy="0.32em" textAnchor="end">{fmt(t, spec.unit)}</text>
            </g>
          ))}
          {(numericX ? xTicksNum.filter((t) => t >= xd0 && t <= xd1) : categories.filter((_, i) => i % xLabelEvery === 0)).map((t) => (
            <text key={String(t)} className="tick" x={xPos(t)} y={m.t + ih + 16} textAnchor="middle">{label(t)}</text>
          ))}
          {spec.xLabel && <text x={m.l + iw / 2} y={height - 4} textAnchor="middle">{spec.xLabel}</text>}
          {spec.yLabel && <text transform={`translate(10 ${m.t + ih / 2}) rotate(-90)`} textAnchor="middle">{spec.yLabel}</text>}
          {hoverX !== null && type !== "scatter" && <line x1={hoverX} x2={hoverX} y1={m.t} y2={m.t + ih} stroke="var(--viz-axis)" strokeWidth={1} />}
          {series.map((s, si) => {
            const pts = [...s.points].sort((a, b) => (numericX ? (a.x as number) - (b.x as number) : categories.indexOf(String(a.x)) - categories.indexOf(String(b.x))));
            if (type === "bar") {
              const zero = yPos(Math.max(y0, Math.min(0, y1)));
              return (
                <g key={s.name}>
                  {pts.map((p) => {
                    const cx = xPos(p.x) - groupW / 2 + si * (barW + 2);
                    return <path key={String(p.x)} d={barPath(cx, zero, yPos(p.y), barW)} fill={color(si)} />;
                  })}
                </g>
              );
            }
            if (type === "scatter") {
              return (
                <g key={s.name}>
                  {pts.map((p, i) => <circle key={i} cx={xPos(p.x)} cy={yPos(p.y)} r={4} fill={color(si)} stroke="var(--viz-surface)" strokeWidth={2} />)}
                </g>
              );
            }
            const d = pts.map((p, i) => `${i ? "L" : "M"}${xPos(p.x).toFixed(1)},${yPos(p.y).toFixed(1)}`).join("");
            const last = pts[pts.length - 1];
            return (
              <g key={s.name}>
                {type === "area" && pts.length > 1 && <path d={`${d}L${xPos(last!.x)},${yPos(Math.max(y0, 0))}L${xPos(pts[0]!.x)},${yPos(Math.max(y0, 0))}Z`} fill={color(si)} opacity={0.1} />}
                <path d={d} fill="none" stroke={color(si)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                {pts.length === 1 && <circle cx={xPos(pts[0]!.x)} cy={yPos(pts[0]!.y)} r={4} fill={color(si)} stroke="var(--viz-surface)" strokeWidth={2} />}
                {series.length === 1 && last && (
                  <>
                    <circle cx={xPos(last.x)} cy={yPos(last.y)} r={4} fill={color(si)} stroke="var(--viz-surface)" strokeWidth={2} />
                    <text x={Math.min(xPos(last.x), m.l + iw - 4)} y={yPos(last.y) - 9} textAnchor="end" style={{ fill: "var(--viz-ink)", fontWeight: 600 }}>{fmt(last.y, spec.unit)}</text>
                  </>
                )}
                {hoverX !== null &&
                  pts
                    .filter((p) => Math.abs(xPos(p.x) - hoverX) < 0.5)
                    .map((p, i) => <circle key={i} cx={xPos(p.x)} cy={yPos(p.y)} r={4} fill={color(si)} stroke="var(--viz-surface)" strokeWidth={2} />)}
              </g>
            );
          })}
        </svg>
        <Tooltip tip={tip} />
      </div>
    </ChartFrame>
  );
}

/* ───────────────────────── function plot ───────────────────────── */
type Compile = (expr: string) => { evaluate: (scope: Record<string, number>) => unknown };
let compilerPromise: Promise<Compile> | null = null;
/** mathjs is loaded on demand (it is large) and locked down: no import/createUnit/evaluate/parse from inside expressions. */
function loadCompiler(): Promise<Compile> {
  compilerPromise ??= import("mathjs").then(({ all, create }) => {
    const m = create(all!, {});
    const compile = m.compile.bind(m) as Compile;
    const off = () => {
      throw new Error("disabled");
    };
    m.import({ import: off, createUnit: off, evaluate: off, parse: off, compile: off }, { override: true });
    return compile;
  });
  return compilerPromise;
}

export function FunctionPlot(props: { spec: FunctionPlotComponent; height?: number }) {
  const [compile, setCompile] = useState<Compile | null>(null);
  useEffect(() => {
    let alive = true;
    void loadCompiler().then((c) => alive && setCompile(() => c));
    return () => {
      alive = false;
    };
  }, []);
  if (!compile) return <div className="genui row muted small"><span className="spinner" /> 載入數學引擎…</div>;
  return <FunctionPlotInner {...props} limitedCompile={compile} />;
}

function FunctionPlotInner({ spec, height = 260, limitedCompile }: { spec: FunctionPlotComponent; height?: number; limitedCompile: Compile }) {
  const [wrapRef, width] = useWidth<HTMLDivElement>();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const N = 400;
  const compiled = useMemo(
    () =>
      spec.functions.slice(0, 6).map((f) => {
        try {
          const c = limitedCompile(f.expr);
          return { ...f, fn: (x: number) => Number(c.evaluate({ x, e: Math.E, pi: Math.PI })), error: null as string | null };
        } catch (e) {
          return { ...f, fn: () => NaN, error: (e as Error).message };
        }
      }),
    [spec.functions, limitedCompile],
  );
  const samples = useMemo(
    () =>
      compiled.map((f) => {
        const pts: { x: number; y: number }[] = [];
        for (let i = 0; i <= N; i++) {
          const x = spec.xMin + ((spec.xMax - spec.xMin) * i) / N;
          let y = NaN;
          try {
            y = f.fn(x);
          } catch {
            y = NaN;
          }
          pts.push({ x, y });
        }
        return pts;
      }),
    [compiled, spec.xMin, spec.xMax],
  );
  const finite = samples.flat().map((p) => p.y).filter(Number.isFinite).sort((a, b) => a - b);
  const q = (p: number) => finite[Math.floor(p * (finite.length - 1))] ?? 0;
  const lo = spec.yMin ?? q(0.02);
  const hi = spec.yMax ?? q(0.98);
  const yTicks = niceTicks(lo, hi);
  const y0 = yTicks[0]!;
  const y1 = yTicks[yTicks.length - 1]!;
  const m = { t: 8, r: 14, b: 26, l: Math.max(...yTicks.map((t) => fmt(t).length)) * 6.6 + 12 };
  const iw = width - m.l - m.r;
  const ih = height - m.t - m.b;
  const xPos = (x: number) => m.l + ((x - spec.xMin) / (spec.xMax - spec.xMin || 1)) * iw;
  const yPos = (y: number) => m.t + ih - ((y - y0) / (y1 - y0 || 1)) * ih;
  const xTicks = niceTicks(spec.xMin, spec.xMax, Math.max(2, Math.floor(iw / 80))).filter((t) => t >= spec.xMin && t <= spec.xMax);
  const paths = samples.map((pts) => {
    let d = "";
    let pen = false;
    let prev: number | null = null;
    for (const p of pts) {
      const ok = Number.isFinite(p.y) && p.y >= y0 - (y1 - y0) * 2 && p.y <= y1 + (y1 - y0) * 2;
      const jump = prev !== null && Math.abs(p.y - prev) > (y1 - y0) * 1.5; // asymptote: break the line
      if (!ok || jump) {
        pen = false;
        prev = ok ? p.y : null;
        if (!ok) continue;
      }
      d += `${pen ? "L" : "M"}${xPos(p.x).toFixed(1)},${yPos(Math.max(y0 - (y1 - y0), Math.min(y1 + (y1 - y0), p.y))).toFixed(1)}`;
      pen = true;
      prev = p.y;
    }
    return d;
  });
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * width;
    const x = spec.xMin + ((Math.min(Math.max(px, m.l), m.l + iw) - m.l) / iw) * (spec.xMax - spec.xMin);
    setHoverX(x);
    setTip({
      x: (xPos(x) / width) * r.width,
      y: (m.t / height) * r.height + 24,
      title: `x = ${fmt(x)}`,
      rows: compiled.map((f, i) => ({ name: f.label ?? f.expr, value: Number.isFinite(f.fn(x)) ? fmt(f.fn(x)) : "未定義", color: SERIES[i]! })),
    });
  };
  const table = { columns: ["x", ...compiled.map((f) => f.label ?? f.expr)], rows: samples[0]!.filter((_, i) => i % 20 === 0).map((p, i) => [Number(p.x.toFixed(4)), ...samples.map((s) => (Number.isFinite(s[i * 20]!.y) ? Number(s[i * 20]!.y.toFixed(6)) : "未定義"))]) };
  return (
    <ChartFrame title={spec.title} subtitle={compiled.length === 1 ? `y = ${compiled[0]!.expr}` : undefined} legend={compiled.map((f, i) => ({ name: `y = ${f.label ?? f.expr}`, color: SERIES[i]!, kind: "line" }))} table={table} csvName={spec.id ?? "function"} svgRef={svgRef} source="瀏覽器端以受限數學解析器即時計算">
      {compiled.some((f) => f.error) && <div className="notice warn small">無法解析：{compiled.filter((f) => f.error).map((f) => f.expr).join("、")}</div>}
      <div className="viz" ref={wrapRef}>
        <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} height={height} role="img" aria-label={`函數圖形：${compiled.map((f) => f.expr).join("、")}`} onPointerMove={onMove} onPointerLeave={() => (setTip(null), setHoverX(null))} style={{ touchAction: "pan-y" }}>
          {yTicks.map((t) => (
            <g key={t} className="tick">
              <line x1={m.l} x2={m.l + iw} y1={yPos(t)} y2={yPos(t)} stroke={t === 0 ? "var(--viz-axis)" : "var(--viz-grid)"} strokeWidth={1} shapeRendering="crispEdges" />
              <text x={m.l - 8} y={yPos(t)} dy="0.32em" textAnchor="end">{fmt(t)}</text>
            </g>
          ))}
          {spec.xMin < 0 && spec.xMax > 0 && <line x1={xPos(0)} x2={xPos(0)} y1={m.t} y2={m.t + ih} stroke="var(--viz-axis)" strokeWidth={1} />}
          {xTicks.map((t) => <text key={t} className="tick" x={xPos(t)} y={m.t + ih + 16} textAnchor="middle">{fmt(t)}</text>)}
          <clipPath id={`clip-${spec.id ?? "fp"}`}>
            <rect x={m.l} y={m.t} width={iw} height={ih} />
          </clipPath>
          <g clipPath={`url(#clip-${spec.id ?? "fp"})`}>
            {paths.map((d, i) => <path key={i} d={d} fill="none" stroke={SERIES[i]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />)}
          </g>
          {hoverX !== null && (
            <>
              <line x1={xPos(hoverX)} x2={xPos(hoverX)} y1={m.t} y2={m.t + ih} stroke="var(--viz-axis)" strokeWidth={1} />
              {compiled.map((f, i) => {
                const y = f.fn(hoverX);
                return Number.isFinite(y) && y >= y0 && y <= y1 ? <circle key={i} cx={xPos(hoverX)} cy={yPos(y)} r={4} fill={SERIES[i]} stroke="var(--viz-surface)" strokeWidth={2} /> : null;
              })}
            </>
          )}
        </svg>
        <Tooltip tip={tip} />
      </div>
    </ChartFrame>
  );
}

/* ───────────────────────── capability bars with uncertainty ───────────────────────── */
export function CapabilityBars({ scores, labels }: { scores: { dimension: string; value: number; uncertainty?: number; provenance: string; observedN: number }[]; labels: Record<string, string> }) {
  return (
    <div role="list">
      {scores.map((s) => {
        const u = s.uncertainty ?? 0;
        return (
          <div className="cap-row" role="listitem" key={s.dimension} title={`${labels[s.dimension] ?? s.dimension}：${s.value.toFixed(2)} ± ${u.toFixed(2)}（${s.provenance === "documented_prior" ? "文件先驗，尚無實測" : `含 ${s.observedN} 筆實測`}）`}>
            <span className="ellipsis">{labels[s.dimension] ?? s.dimension}</span>
            <div className="cap-track" aria-hidden="true">
              <div className="base" />
              {s.value > 0 && <div className="bar" style={{ width: `${s.value * 100}%`, opacity: s.provenance === "documented_prior" ? 0.45 : 1 }} />}
              {u > 0 && <div className="whisker" style={{ left: `${Math.max(0, s.value - u) * 100}%`, width: `${(Math.min(1, s.value + u) - Math.max(0, s.value - u)) * 100}%` }} />}
            </div>
            <span className="num tiny muted" style={{ textAlign: "right" }}>
              {s.value === 0 ? "不支援" : `${s.value.toFixed(2)} ${s.provenance === "documented_prior" ? "先驗" : `n=${s.observedN}`}`}
            </span>
          </div>
        );
      })}
    </div>
  );
}
