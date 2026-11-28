import { loadConfig } from "./config.js";
import { createApp } from "./app.js";
import { buildServer } from "./server.js";

const config = loadConfig();
const app = await createApp(config);
const server = await buildServer(app);
if (config.masterKeySource === "generated-file") {
  server.log.warn("SYNTHESIS_MASTER_KEY not set: using a generated development key in data/master.key (do not use in production)");
}
app.embedder.warm();
await server.listen({ port: config.port, host: config.host });
server.log.info(`SYNTHESIS API on http://${config.host}:${config.port} (db: ${app.db.driver}${config.webDist ? `, web: ${config.webDist}` : ""})`);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    await server.close();
    await app.db.close();
    process.exit(0);
  });
}
