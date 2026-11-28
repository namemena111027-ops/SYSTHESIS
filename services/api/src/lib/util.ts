import { randomBytes, createHash } from "node:crypto";

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/** Prefixed, sortable-enough random id: `msg_k3j2…`. */
export function newId(prefix: string): string {
  const bytes = randomBytes(16);
  let s = Date.now().toString(36);
  for (const b of bytes) s += ALPHABET[b % 36];
  return `${prefix}_${s.slice(0, 24)}`;
}

export function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export class HttpError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code = "error",
  ) {
    super(message);
  }
}

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason ?? new Error("aborted"));
      },
      { once: true },
    );
  });

export function truncate(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}

/** Iterate an async generator while also honouring an AbortSignal. */
export function isAbortError(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const err = e as { name?: string; code?: unknown };
  return err.name === "AbortError" || err.name === "APIUserAbortError" || err.code === 20 || err.code === "ABORT_ERR";
}

export function clamp(x: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, x));
}
