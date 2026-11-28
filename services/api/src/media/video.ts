import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

/**
 * Temporal Understanding Engine (deterministic layer).
 *
 * Uses ffmpeg/ffprobe to actually process the video — nothing here is a model's
 * guess:
 *  - metadata (duration, fps, resolution)
 *  - scene changes (ffmpeg scene score)
 *  - per-frame visual difference (luma mean of consecutive-frame difference), from
 *    which sudden jumps / flicker / freezes are detected with robust statistics
 *  - keyframes at scene changes, anomalies and uniform intervals (sent to vision
 *    models when one is available)
 *  - a contact sheet and, on request, a real N× slow-motion render
 */

export interface VideoReport {
  summary: string;
  text: string;
  meta: { duration: number; fps: number; width: number; height: number; frames: number };
  scenes: { t: number; score: number }[];
  anomalies: { t: number; kind: "jump" | "flicker" | "freeze"; value: number; detail: string }[];
  keyframes: { t: number; path: string; reason: string }[];
  artifacts: { kind: "video_frames" | "file"; name: string; mediaType: string; path: string; meta?: Record<string, unknown> }[];
}

function run(cmd: string, args: string[], signal?: AbortSignal, timeoutMs = 180_000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => {
      if (stderr.length < 4_000_000) stderr += d;
    });
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    signal?.addEventListener("abort", () => p.kill("SIGKILL"), { once: true });
    p.on("error", reject);
    p.on("close", (code) => {
      clearTimeout(t);
      resolve({ code, stdout, stderr });
    });
  });
}

const fmt = (t: number) => {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`;
};

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
}

export async function analyzeVideo(file: string, outDir: string, opts: { slowFactor?: number; signal?: AbortSignal; maxAnalysisFrames?: number } = {}): Promise<VideoReport> {
  mkdirSync(outDir, { recursive: true });
  const probe = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate,nb_frames:format=duration", "-of", "json", file], opts.signal);
  if (probe.code !== 0) throw new Error(`ffprobe 無法讀取影片：${probe.stderr.slice(0, 200)}`);
  const pj = JSON.parse(probe.stdout) as { streams?: { width: number; height: number; r_frame_rate: string; nb_frames?: string }[]; format?: { duration?: string } };
  const st = pj.streams?.[0];
  if (!st) throw new Error("檔案中沒有影像軌");
  const [num, den] = st.r_frame_rate.split("/").map(Number) as [number, number];
  const fps = den ? num / den : num;
  const duration = Number(pj.format?.duration ?? 0);
  const meta = { duration, fps: Math.round(fps * 100) / 100, width: st.width, height: st.height, frames: Number(st.nb_frames ?? Math.round(duration * fps)) };

  // Analysis frame rate: every frame when a slow-motion / frame-by-frame study was requested (capped).
  const maxFrames = opts.maxAnalysisFrames ?? 3000;
  const wantAll = (opts.slowFactor ?? 0) > 1;
  const aFps = Math.max(1, Math.min(wantAll ? fps : Math.min(fps, 15), maxFrames / Math.max(duration, 0.1)));

  // Scene changes
  const sc = await run("ffmpeg", ["-hide_banner", "-i", file, "-an", "-vf", "select='gt(scene,0.18)',metadata=print", "-f", "null", "-"], opts.signal);
  const scenes: VideoReport["scenes"] = [];
  const sceneRe = /pts_time:([\d.]+)[\s\S]*?lavfi\.scene_score=([\d.]+)/g;
  for (const m of sc.stderr.matchAll(sceneRe)) scenes.push({ t: Number(m[1]), score: Math.round(Number(m[2]) * 1000) / 1000 });

  // Per-frame difference signal
  const diff = await run(
    "ffmpeg",
    ["-hide_banner", "-i", file, "-an", "-vf", `fps=${aFps.toFixed(3)},scale=320:-2,format=gray,tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG`, "-f", "null", "-"],
    opts.signal,
  );
  const series: { t: number; v: number }[] = [];
  const diffRe = /pts_time:([\d.]+)[\s\S]*?lavfi\.signalstats\.YAVG=([\d.]+)/g;
  for (const m of diff.stderr.matchAll(diffRe)) series.push({ t: Number(m[1]), v: Number(m[2]) });

  const anomalies: VideoReport["anomalies"] = [];
  if (series.length > 4) {
    const vals = series.map((s) => s.v);
    const med = median(vals);
    const mad = median(vals.map((v) => Math.abs(v - med))) || 0.5;
    const threshold = Math.max(med + 6 * mad, 6);
    const spikes = series.filter((s) => s.v > threshold && !scenes.some((x) => Math.abs(x.t - s.t) < 1 / aFps + 0.02));
    for (let i = 0; i < spikes.length; i++) {
      const s = spikes[i]!;
      const flick = spikes.some((o, j) => j !== i && Math.abs(o.t - s.t) <= 3 / aFps && o.t > s.t);
      if (anomalies.some((a) => Math.abs(a.t - s.t) < 2 / aFps)) continue;
      anomalies.push({
        t: s.t,
        kind: flick ? "flicker" : "jump",
        value: Math.round(s.v * 10) / 10,
        detail: flick ? "相鄰數幀內連續大幅變化，可能為閃爍或元件來回跳動" : "單幀畫面突變（非場景切換），可能為版面跳動、元件突然出現/消失",
      });
    }
    // Freezes: long runs with almost no change, excluding the very start/end.
    let start: number | null = null;
    for (const s of series) {
      if (s.v < 0.05) start ??= s.t;
      else {
        if (start !== null && s.t - start >= 1.5 && start > 0.5 && s.t < duration - 0.5) anomalies.push({ t: start, kind: "freeze", value: Math.round((s.t - start) * 100) / 100, detail: `畫面完全靜止 ${(s.t - start).toFixed(2)} 秒（若此時應有動畫或回饋，可能是卡頓）` });
        start = null;
      }
    }
    anomalies.sort((a, b) => a.t - b.t);
  }

  // Keyframes
  const picks = new Map<number, string>();
  const add = (t: number, reason: string) => {
    const k = Math.round(Math.min(Math.max(t, 0), Math.max(0, duration - 0.05)) * 100) / 100;
    if (![...picks.keys()].some((x) => Math.abs(x - k) < 0.08)) picks.set(k, reason);
  };
  add(0, "開頭");
  for (const a of anomalies.slice(0, 6)) add(a.t, `異常：${a.kind}`);
  for (const s of scenes.slice(0, 6)) add(s.t, "場景切換");
  for (let i = 1; i <= 4; i++) add((duration * i) / 5, "均勻取樣");
  const keyframes: VideoReport["keyframes"] = [];
  for (const [t, reason] of [...picks.entries()].sort((a, b) => a[0] - b[0]).slice(0, 12)) {
    const out = path.join(outDir, `frame_${t.toFixed(2)}.jpg`);
    const r = await run("ffmpeg", ["-hide_banner", "-y", "-ss", t.toFixed(3), "-i", file, "-frames:v", "1", "-vf", "scale='min(960,iw)':-2", "-q:v", "3", out], opts.signal);
    if (r.code === 0) keyframes.push({ t, path: out, reason });
  }

  const artifacts: VideoReport["artifacts"] = [];
  const sheet = path.join(outDir, "contact_sheet.jpg");
  const cols = 4;
  const rows = 3;
  const sheetRes = await run("ffmpeg", ["-hide_banner", "-y", "-i", file, "-vf", `fps=${((cols * rows) / Math.max(duration, 0.5)).toFixed(4)},scale=320:-2,tile=${cols}x${rows}`, "-frames:v", "1", "-q:v", "4", sheet], opts.signal);
  if (sheetRes.code === 0) artifacts.push({ kind: "video_frames", name: "contact_sheet.jpg", mediaType: "image/jpeg", path: sheet, meta: { grid: `${cols}x${rows}` } });
  for (const k of keyframes) artifacts.push({ kind: "video_frames", name: `frame_${fmt(k.t).replace(":", "m")}s.jpg`, mediaType: "image/jpeg", path: k.path, meta: { t: k.t, reason: k.reason } });
  if (opts.slowFactor && opts.slowFactor > 1) {
    const slow = path.join(outDir, `slow_${opts.slowFactor}x.mp4`);
    const r = await run("ffmpeg", ["-hide_banner", "-y", "-i", file, "-an", "-filter:v", `setpts=${opts.slowFactor}*PTS`, "-t", "120", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", slow], opts.signal, 300_000);
    if (r.code === 0) artifacts.push({ kind: "file", name: `slow_${opts.slowFactor}x.mp4`, mediaType: "video/mp4", path: slow, meta: { slowFactor: opts.slowFactor } });
  }

  const summary = `${meta.width}×${meta.height}、${meta.fps} fps、${duration.toFixed(2)} 秒；分析 ${series.length} 幀，${scenes.length} 次場景切換，${anomalies.length} 個疑似異常`;
  const text = [
    `[SYNTHESIS 影片處理報告 — 由 ffmpeg 實際計算，屬確定性畫面分析，不是語意理解]`,
    `規格：${summary}${opts.slowFactor ? `；已依要求輸出 ${opts.slowFactor} 倍慢速版本並逐幀分析` : ""}`,
    scenes.length ? `場景切換：${scenes.slice(0, 20).map((s) => `${fmt(s.t)}（${s.score}）`).join("、")}` : "場景切換：無明顯切換",
    anomalies.length
      ? `疑似異常（依逐幀亮度差異的穩健統計偵測）：\n${anomalies.slice(0, 30).map((a) => `- ${fmt(a.t)} ${a.kind}：${a.detail}（差異值 ${a.value}）`).join("\n")}`
      : "疑似異常：未偵測到非場景切換的畫面突變、閃爍或長時間凍結",
    `關鍵幀（以時間標示，若模型支援圖片會一併附上）：${keyframes.map((k) => `${fmt(k.t)} ${k.reason}`).join("、")}`,
  ].join("\n");
  return { summary, text, meta, scenes, anomalies, keyframes, artifacts };
}

/** Deterministic findings rendered by SYNTHESIS itself (not by a model). */
export function reportMarkdown(name: string, r: VideoReport, frameUrl: (t: number) => string | undefined): string {
  const rows = r.anomalies.slice(0, 20).map((a) => {
    const url = frameUrl(a.t);
    return `| ${fmt(a.t)} | ${a.kind === "flicker" ? "閃爍／來回跳動" : a.kind === "jump" ? "畫面突變" : "凍結"} | ${a.value} | ${a.detail}${url ? ` [畫面](${url})` : ""} |`;
  });
  return [
    `### 🎞️ 影片處理結果（ffmpeg 實測）：${name}`,
    `${r.summary}。${r.scenes.length ? `場景切換於 ${r.scenes.slice(0, 8).map((s) => fmt(s.t)).join("、")}。` : ""}`,
    r.anomalies.length ? ["| 時間 | 類型 | 差異值 | 說明 |", "|---|---|---|---|", ...rows].join("\n") : "未偵測到非場景切換造成的畫面突變、閃爍或長時間凍結。",
    "> 以上由逐幀亮度差異的穩健統計（中位數＋MAD）計算，屬確定性畫面分析，不代表語意判斷；請對照關鍵幀確認。",
  ].join("\n\n");
}
