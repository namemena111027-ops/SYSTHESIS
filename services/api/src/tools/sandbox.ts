import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { newId } from "../lib/util.js";

/**
 * Isolated code execution (Python).
 *
 * Each run gets a fresh working directory and runs as a separate process with:
 *  - CPU-time, address-space and file-size limits (prlimit)
 *  - no network (a new, empty network namespace via `unshare -rn`) when available
 *  - an isolated interpreter (`python -I`: ignores env vars and user site-packages)
 *  - a minimal environment, a wall-clock timeout that kills the whole process group,
 *    and capped stdout/stderr.
 * This is process-level isolation suitable for a single-tenant/self-hosted deployment.
 * Multi-tenant production deployments should run the same contract inside a stronger
 * boundary (gVisor, Firecracker or a per-run container) — see docs/security.md.
 */

export interface SandboxOptions {
  python: string;
  rootDir: string;
  timeoutMs: number;
  memoryMb: number;
  networkIsolation: boolean;
  /** Refuse to execute when network isolation is unavailable. */
  requireIsolation?: boolean;
}

export function sandboxAvailability(opts: Pick<SandboxOptions, "networkIsolation" | "requireIsolation">): { ok: boolean; reason?: string } {
  if (opts.requireIsolation && !canUnshare()) {
    return { ok: false, reason: "此主機無法建立隔離的網路命名空間（例如 Docker 預設 seccomp 會阻擋），依設定 SANDBOX_NETWORK_ISOLATION=required 停用程式執行" };
  }
  return { ok: true };
}

export interface SandboxResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  networkIsolated: boolean;
  files: { name: string; path: string; size: number }[];
}

const MAX_OUT = 64 * 1024;
let unshareWorks: boolean | null = null;

function canUnshare(): boolean {
  if (unshareWorks === null) {
    try {
      unshareWorks = spawnSync("unshare", ["-rn", "true"], { timeout: 3000 }).status === 0;
    } catch {
      unshareWorks = false;
    }
  }
  return unshareWorks;
}

export async function runPython(code: string, opts: SandboxOptions, inputFiles: { name: string; path: string }[] = [], signal?: AbortSignal): Promise<SandboxResult> {
  const avail = sandboxAvailability(opts);
  if (!avail.ok) return { stdout: "", stderr: avail.reason!, exitCode: -1, timedOut: false, durationMs: 0, networkIsolated: false, files: [] };
  const dir = path.join(opts.rootDir, newId("sbx"));
  mkdirSync(dir, { recursive: true });
  try {
    for (const f of inputFiles) copyFileSync(f.path, path.join(dir, path.basename(f.name).replace(/[^\w.\-一-鿿]/g, "_")));
    writeFileSync(path.join(dir, "main.py"), code, "utf8");
    const before = new Set(readdirSync(dir));

    const isolate = opts.networkIsolation && canUnshare();
    const limits = [`--as=${opts.memoryMb * 1024 * 1024}`, `--cpu=${Math.ceil(opts.timeoutMs / 1000)}`, `--fsize=${50 * 1024 * 1024}`];
    const pyArgs = ["-I", "-B", "main.py"];
    const cmd = "prlimit";
    const args = [...limits, "--", ...(isolate ? ["unshare", "-rn", opts.python] : [opts.python]), ...pyArgs];

    const t0 = Date.now();
    const result = await new Promise<Omit<SandboxResult, "files" | "durationMs" | "networkIsolated">>((resolve) => {
      const child = spawn(cmd, args, {
        cwd: dir,
        detached: true,
        env: {
          PATH: "/usr/local/bin:/usr/bin:/bin",
          HOME: dir,
          LANG: "C.UTF-8",
          PYTHONIOENCODING: "utf-8",
          MPLBACKEND: "Agg",
          MPLCONFIGDIR: dir,
          OPENBLAS_NUM_THREADS: "1",
          OMP_NUM_THREADS: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      child.stdout.on("data", (d: Buffer) => {
        if (stdout.length < MAX_OUT) stdout += d.toString("utf8");
      });
      child.stderr.on("data", (d: Buffer) => {
        if (stderr.length < MAX_OUT) stderr += d.toString("utf8");
      });
      const kill = () => {
        try {
          if (child.pid) process.kill(-child.pid, "SIGKILL");
        } catch {
          /* already gone */
        }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, opts.timeoutMs);
      signal?.addEventListener("abort", kill, { once: true });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ stdout: stdout.slice(0, MAX_OUT), stderr: stderr.slice(0, MAX_OUT), exitCode: code, timedOut });
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        resolve({ stdout, stderr: `sandbox failed to start: ${e.message}`, exitCode: -1, timedOut: false });
      });
    });

    const files = readdirSync(dir)
      .filter((f) => !before.has(f) && f !== "__pycache__")
      .map((f) => ({ name: f, path: path.join(dir, f), size: statSync(path.join(dir, f)).size }))
      .filter((f) => f.size > 0 && f.size < 5 * 1024 * 1024);
    // Move produced files out before the run directory is removed.
    const keepDir = path.join(opts.rootDir, "outputs");
    mkdirSync(keepDir, { recursive: true });
    const kept = files.map((f) => {
      const dest = path.join(keepDir, `${newId("out")}-${f.name}`);
      writeFileSync(dest, readFileSync(f.path));
      return { ...f, path: dest };
    });
    return { ...result, durationMs: Date.now() - t0, networkIsolated: isolate, files: kept };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
