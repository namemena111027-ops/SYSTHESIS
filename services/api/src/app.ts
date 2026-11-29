import path from "node:path";
import type { Config } from "./config.js";
import { migrate, openDb, type Db } from "./db/index.js";
import { AuthService } from "./auth/auth.js";
import { ReasoningLedger } from "./gateway/reasoning.js";
import { ModelDiscovery } from "./gateway/discovery.js";
import { SpeechToText } from "./media/speech.js";
import { ModelGateway } from "./gateway/gateway.js";
import { ModelRegistry } from "./gateway/registry.js";
import type { ProviderClient } from "./gateway/types.js";
import { CredentialVault } from "./gateway/vault.js";
import { FileService } from "./knowledge/files.js";
import { Embedder } from "./memory/embeddings.js";
import { MemoryService } from "./memory/memory.js";
import { ConversationStore } from "./store/conversations.js";
import { SettingsStore } from "./store/settings.js";
import { ArtifactStore } from "./core/artifacts.js";
import { CognitiveCore } from "./core/cognitiveCore.js";
import { Router } from "./core/router.js";
import { ApprovalBroker } from "./core/run.js";
import { EvalService } from "./evaluation/service.js";
import { Crawler } from "./search/crawler.js";
import { SearchIndex } from "./search/index.js";

export interface App {
  config: Config;
  db: Db;
  auth: AuthService;
  vault: CredentialVault;
  registry: ModelRegistry;
  gateway: ModelGateway;
  router: Router;
  embedder: Embedder;
  memory: MemoryService;
  files: FileService;
  conversations: ConversationStore;
  settings: SettingsStore;
  artifacts: ArtifactStore;
  approvals: ApprovalBroker;
  core: CognitiveCore;
  evals: EvalService;
  reasoning: ReasoningLedger;
  search: SearchIndex;
  crawler: Crawler;
  discovery: ModelDiscovery;
  stt: SpeechToText;
}

export async function createApp(config: Config, opts: { db?: Db; clientOverride?: (userId: string, providerId: string) => Promise<ProviderClient | null> } = {}): Promise<App> {
  const db = opts.db ?? (await openDb({ databaseUrl: config.databaseUrl, pgliteDir: config.pgliteDir }));
  await migrate(db);
  // Runs that were in flight when the process stopped cannot be resumed transparently
  // (their streams are gone); mark them honestly instead of leaving them "running".
  await db.query(`UPDATE runs SET status='interrupted', completed_at=now() WHERE status='running'`);
  await db.query(`UPDATE messages SET status='error' WHERE status='streaming'`);
  const vault = new CredentialVault(db, config.masterKey);
  const registry = new ModelRegistry(db);
  const gateway = new ModelGateway(db, vault, registry, config, opts.clientOverride);
  const router = new Router(db, registry);
  const embedder = new Embedder(config.embeddings);
  const memory = new MemoryService(db, embedder);
  const files = new FileService(db, embedder, config.dataDir);
  const conversations = new ConversationStore(db);
  const settings = new SettingsStore(db);
  gateway.setPrefsSource(async (userId) => (await settings.get(userId)).billing);
  const artifacts = new ArtifactStore(db, config.dataDir);
  const approvals = new ApprovalBroker(db);
  const reasoning = new ReasoningLedger(db);
  const search = new SearchIndex(db, embedder);
  const discovery = new ModelDiscovery(db, gateway);
  if (config.env !== "test") discovery.start();
  const crawler = new Crawler(db, search, { userAgent: config.search.userAgent, maxPagesPerJob: config.search.maxPagesPerJob });
  // Crawl jobs interrupted by a restart are marked honestly rather than left "running".
  await db.query(`UPDATE crawl_jobs SET status='interrupted', completed_at=now() WHERE status IN ('queued','running')`);
  const core = new CognitiveCore({ db, config, gateway, router, vault, conversations, settings, memory, files, artifacts, approvals, reasoning, search });
  const evals = new EvalService(db, gateway, registry, config.evalDatasetsDir, { ...config.sandbox, rootDir: path.join(config.dataDir, "sandbox") });
  return { config, db, auth: new AuthService(db), vault, registry, gateway, router, embedder, memory, files, conversations, settings, artifacts, approvals, core, evals, reasoning, search, crawler, discovery, stt: new SpeechToText({ ...config.stt, cacheDir: config.embeddings.cacheDir }) };
}
