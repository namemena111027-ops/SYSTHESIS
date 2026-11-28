import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
/** Repository root (works from src/ under tsx and from dist/ after bundling). */
export const REPO_ROOT = path.resolve(here, existsSync(path.join(here, "../../../package.json")) ? "../../.." : "../../..");

function bool(v: string | undefined, d: boolean) {
  if (v === undefined || v === "") return d;
  return ["1", "true", "yes", "on"].includes(v.toLowerCase());
}

export interface Config {
  env: "development" | "production" | "test";
  port: number;
  host: string;
  dataDir: string;
  /** postgres://… — when unset, an embedded PGlite database is used. */
  databaseUrl: string | null;
  pgliteDir: string;
  masterKey: Buffer;
  masterKeySource: "env" | "generated-file" | "ephemeral";
  cookieSecure: boolean;
  allowRegistration: boolean;
  localInferenceUrl: string;
  localInferenceAdminUrl: string;
  webDist: string | null;
  sandbox: { python: string; networkIsolation: boolean; requireIsolation: boolean; timeoutMs: number; memoryMb: number };
  embeddings: { enabled: boolean; model: string; cacheDir: string };
  publicOrigin: string | null;
  evalDatasetsDir: string;
  /** Let users point the "local" provider at arbitrary (incl. private-network) URLs. Off in production (SSRF). */
  allowCustomLocalEndpoints: boolean;
}

function loadMasterKey(env: Config["env"], dataDir: string): { key: Buffer; source: Config["masterKeySource"] } {
  const raw = process.env.SYNTHESIS_MASTER_KEY;
  if (raw) {
    const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
    if (key.length !== 32) throw new Error("SYNTHESIS_MASTER_KEY must be 32 bytes (64 hex chars or base64)");
    return { key, source: "env" };
  }
  if (env === "production") throw new Error("SYNTHESIS_MASTER_KEY is required in production");
  if (env === "test") return { key: randomBytes(32), source: "ephemeral" };
  const file = path.join(dataDir, "master.key");
  if (!existsSync(file)) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600 });
  }
  return { key: Buffer.from(readFileSync(file, "utf8").trim(), "hex"), source: "generated-file" };
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const env = (process.env.NODE_ENV === "production" ? "production" : process.env.NODE_ENV === "test" ? "test" : "development") as Config["env"];
  const dataDir = path.resolve(process.env.SYNTHESIS_DATA_DIR ?? path.join(REPO_ROOT, "data"));
  const { key, source } = overrides.masterKey ? { key: overrides.masterKey, source: "env" as const } : loadMasterKey(env, dataDir);
  const webDistDefault = path.join(REPO_ROOT, "apps/web/dist");
  const localBase = process.env.LOCAL_INFERENCE_URL ?? "http://127.0.0.1:8088/v1";
  return {
    env,
    port: Number(process.env.PORT ?? 8787),
    host: process.env.HOST ?? "127.0.0.1",
    dataDir,
    databaseUrl: process.env.DATABASE_URL || null,
    pgliteDir: process.env.PGLITE_DIR ?? path.join(dataDir, "pglite"),
    masterKey: key,
    masterKeySource: source,
    cookieSecure: bool(process.env.COOKIE_SECURE, env === "production"),
    allowRegistration: bool(process.env.ALLOW_REGISTRATION, true),
    localInferenceUrl: localBase,
    localInferenceAdminUrl: process.env.LOCAL_INFERENCE_ADMIN_URL ?? localBase.replace(/\/v1\/?$/, ""),
    webDist: process.env.WEB_DIST ?? (existsSync(webDistDefault) ? webDistDefault : null),
    sandbox: {
      python: process.env.SANDBOX_PYTHON ?? (existsSync(path.join(dataDir, "sandbox-venv/bin/python")) ? path.join(dataDir, "sandbox-venv/bin/python") : "python3"),
      // "required": refuse to run code if a network namespace cannot be created;
      // "preferred": isolate when possible and say so in every result; "off": never isolate.
      networkIsolation: (process.env.SANDBOX_NETWORK_ISOLATION ?? (env === "production" ? "required" : "preferred")) !== "off",
      requireIsolation: (process.env.SANDBOX_NETWORK_ISOLATION ?? (env === "production" ? "required" : "preferred")) === "required",
      timeoutMs: Number(process.env.SANDBOX_TIMEOUT_MS ?? 15000),
      memoryMb: Number(process.env.SANDBOX_MEMORY_MB ?? 512),
    },
    embeddings: {
      enabled: bool(process.env.EMBEDDINGS_ENABLED, env !== "test"),
      model: process.env.EMBEDDINGS_MODEL ?? "Xenova/multilingual-e5-small",
      cacheDir: process.env.EMBEDDINGS_CACHE_DIR ?? path.join(dataDir, "hf-cache"),
    },
    publicOrigin: process.env.PUBLIC_ORIGIN ?? null,
    evalDatasetsDir: process.env.EVAL_DATASETS_DIR ?? path.join(REPO_ROOT, "evaluations", "datasets"),
    allowCustomLocalEndpoints: bool(process.env.ALLOW_CUSTOM_LOCAL_ENDPOINTS, env !== "production"),
    ...overrides,
  };
}
