import { isAbortError } from "../../lib/util.js";
import { ProviderError, classifyHttpStatus } from "../types.js";

/** Normalise any SDK/network error into a ProviderError. Never includes credentials. */
export function toProviderError(e: unknown, providerId: string): ProviderError {
  if (e instanceof ProviderError) return e;
  if (isAbortError(e)) return new ProviderError("request cancelled", "aborted");
  const err = e as { status?: unknown; message?: string; name?: string; code?: string; cause?: { code?: string } };
  const status = typeof err.status === "number" ? err.status : undefined;
  const name = err.name ?? "";
  let kind = classifyHttpStatus(status);
  if (status === undefined) {
    if (/timeout/i.test(name) || err.code === "ETIMEDOUT") kind = "timeout";
    else kind = "network";
  }
  // Some providers signal exhausted credit with 429 + specific messages.
  const msg = (err.message ?? String(e)).replace(/(sk|key|token)[-_A-Za-z0-9]{8,}/g, "[redacted]");
  if (status === 429 && /quota|insufficient|billing|balance/i.test(msg)) kind = "quota";
  const code = err.cause?.code ?? err.code;
  const detail = status ? `HTTP ${status}` : code ? String(code) : name || "error";
  return new ProviderError(`${providerId}: ${detail} — ${msg.slice(0, 400)}`, kind, status);
}
