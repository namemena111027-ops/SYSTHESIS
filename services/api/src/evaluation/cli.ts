/**
 * Command-line evaluation runner.
 *
 *   pnpm --filter @synthesis/api eval -- --dataset math-arithmetic --model local/llama-3.2-1b-instruct [--limit 5]
 *   pnpm --filter @synthesis/api eval -- --dataset logic-choice --mode council
 *   pnpm --filter @synthesis/api eval -- --list
 *
 * Runs against the same database as the server (stop the server first when using the
 * embedded PGlite database — it is single-process). Results are stored and shown in
 * the web Evaluation Lab under the "cli@localhost" account.
 */
import { loadConfig } from "../config.js";
import { createApp } from "../app.js";
import { SendMessageBody, type ModeId, type StreamEvent } from "@synthesis/schemas";
import { collectSystemRun } from "./service.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const app = await createApp(loadConfig({ embeddings: { enabled: false, model: "", cacheDir: "" } }));
try {
  if (process.argv.includes("--list")) {
    for (const d of app.evals.datasets()) console.log(`${d.id.padEnd(24)} ${String(d.size).padStart(3)} items  ${d.dimension.padEnd(22)} ${d.name}`);
    process.exit(0);
  }
  const dataset = arg("dataset");
  const model = arg("model");
  const mode = arg("mode") as ModeId | undefined;
  if (!dataset || (!model && !mode)) {
    console.error("usage: --dataset <id> (--model <provider/model> | --mode <mode>) [--limit N] | --list");
    process.exit(2);
  }
  // A dedicated local account owns CLI runs (it has no API keys unless you add them in the UI).
  const email = "cli@localhost.invalid";
  let user = (await app.db.query<{ id: string }>(`SELECT id FROM users WHERE email=$1`, [email])).rows[0];
  if (!user) user = await app.auth.register(email, `cli-${crypto.randomUUID()}`, "CLI");
  app.evals.systemRunner = async (userId, m, prompt, signal) => {
    const conv = await app.conversations.create(userId, { mode: m, temporary: true, title: "evaluation" });
    const events: StreamEvent[] = [];
    try {
      await app.core.handle(userId, conv.id, SendMessageBody.parse({ content: prompt, mode: m }), (e) => events.push(e), signal);
      return collectSystemRun(events);
    } finally {
      await app.conversations.remove(userId, conv.id);
    }
  };
  const [providerId, ...rest] = (model ?? "").split("/");
  const target = model ? { kind: "model" as const, providerId: providerId!, modelId: rest.join("/") } : { kind: "system" as const, mode: mode! };
  const limit = arg("limit") ? Number(arg("limit")) : undefined;
  const r = await app.evals.run(user.id, dataset, target, {
    limit,
    onProgress: (done, total) => process.stderr.write(`\r${done}/${total}`),
  });
  process.stderr.write("\n");
  console.log(`${r.datasetId} · ${r.providerId}/${r.modelId}: ${r.passed}/${r.n} passed (${r.score === null ? "—" : (r.score * 100).toFixed(1) + "%"}), mean latency ${r.meanLatencyMs ? (r.meanLatencyMs / 1000).toFixed(1) + "s" : "—"}, cost $${r.costUsd.toFixed(4)}`);
} finally {
  await app.db.close();
}
