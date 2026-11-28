-- SYNTHESIS initial schema. Requires PostgreSQL 16+ with the pgvector extension
-- (bundled with PGlite; use the pgvector/pgvector:pg16 image for a server).
CREATE EXTENSION IF NOT EXISTS vector;

-- ───────────── Identity & sessions ─────────────
CREATE TABLE users (
  id            text PRIMARY KEY,
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  display_name  text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id          text PRIMARY KEY,           -- sha256(token); the raw token only lives in the cookie
  user_id     text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  user_agent  text,
  ip          text
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE user_settings (
  user_id    text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  settings   jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- BYOK credentials, AES-256-GCM encrypted with the server master key.
CREATE TABLE credentials (
  id                text PRIMARY KEY,
  user_id           text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id       text NOT NULL,
  ciphertext        bytea NOT NULL,
  iv                bytea NOT NULL,
  auth_tag          bytea NOT NULL,
  last4             text NOT NULL,
  base_url          text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  last_tested_at    timestamptz,
  last_test_ok      boolean,
  last_test_message text,
  UNIQUE (user_id, provider_id)
);

-- ───────────── Projects, conversations, messages ─────────────
CREATE TABLE projects (
  id           text PRIMARY KEY,
  user_id      text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         text NOT NULL,
  instructions text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX projects_user_idx ON projects(user_id);

CREATE TABLE conversations (
  id             text PRIMARY KEY,
  user_id        text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id     text REFERENCES projects(id) ON DELETE SET NULL,
  title          text NOT NULL DEFAULT '新對話',
  mode           text NOT NULL DEFAULT 'adaptive',
  pinned         boolean NOT NULL DEFAULT false,
  archived       boolean NOT NULL DEFAULT false,
  temporary      boolean NOT NULL DEFAULT false,
  active_leaf_id text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_user_idx ON conversations(user_id, updated_at DESC);

CREATE TABLE messages (
  id              text PRIMARY KEY,
  conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  parent_id       text REFERENCES messages(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('user','assistant')),
  content         jsonb NOT NULL,
  mode            text,
  status          text NOT NULL DEFAULT 'complete',
  run             jsonb,
  search_text     text NOT NULL DEFAULT '',
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_conv_idx ON messages(conversation_id, created_at);
CREATE INDEX messages_parent_idx ON messages(parent_id);

-- ───────────── Files & knowledge ─────────────
CREATE TABLE files (
  id              text PRIMARY KEY,
  user_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id      text REFERENCES projects(id) ON DELETE CASCADE,
  conversation_id text REFERENCES conversations(id) ON DELETE SET NULL,
  name            text NOT NULL,
  media_type      text NOT NULL,
  size_bytes      bigint NOT NULL,
  sha256          text NOT NULL,
  storage_path    text NOT NULL,
  kind            text NOT NULL,
  extracted_text  text,
  meta            jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_user_idx ON files(user_id, created_at DESC);

CREATE TABLE document_chunks (
  id          text PRIMARY KEY,
  file_id     text NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  user_id     text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id  text REFERENCES projects(id) ON DELETE CASCADE,
  chunk_index int NOT NULL,
  content     text NOT NULL,
  location    text,
  tokens      text[] NOT NULL DEFAULT '{}',
  embedding   vector(384),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chunks_file_idx ON document_chunks(file_id);
CREATE INDEX chunks_tokens_idx ON document_chunks USING gin(tokens);

-- ───────────── Memory (provider-independent) ─────────────
CREATE TABLE memories (
  id                     text PRIMARY KEY,
  user_id                text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id             text REFERENCES projects(id) ON DELETE CASCADE,
  type                   text NOT NULL,
  content                text NOT NULL,
  scope                  text NOT NULL DEFAULT 'global',
  sensitivity            text NOT NULL DEFAULT 'normal',
  consent                text NOT NULL DEFAULT 'explicit',
  allow_external         boolean NOT NULL DEFAULT true,
  source                 text NOT NULL,
  source_conversation_id text,
  source_message_id      text,
  confidence             real NOT NULL DEFAULT 1.0,
  expires_at             timestamptz,
  tokens                 text[] NOT NULL DEFAULT '{}',
  embedding              vector(384),
  conflicts_with         text[] NOT NULL DEFAULT '{}',
  use_count              int NOT NULL DEFAULT 0,
  last_used_at           timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  deleted_at             timestamptz
);
CREATE INDEX memories_user_idx ON memories(user_id) WHERE deleted_at IS NULL;
CREATE INDEX memories_tokens_idx ON memories USING gin(tokens);

-- ───────────── Model registry & capability graph ─────────────
CREATE TABLE model_registry (
  provider_id  text NOT NULL,
  model_id     text NOT NULL,
  data         jsonb NOT NULL,
  origin       text NOT NULL,                 -- 'catalog' | 'discovered'
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider_id, model_id)
);

-- Observed evaluation results per capability dimension. Priors live in the catalog
-- (with their documentation source); observations come only from evaluation runs.
CREATE TABLE capability_observations (
  provider_id      text NOT NULL,
  model_id         text NOT NULL,
  dimension        text NOT NULL,
  successes        real NOT NULL DEFAULT 0,
  trials           int  NOT NULL DEFAULT 0,
  last_eval_run_id text,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider_id, model_id, dimension)
);

-- ───────────── Runs, invocations, tools, approvals ─────────────
CREATE TABLE runs (
  request_id      text PRIMARY KEY,
  user_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id text REFERENCES conversations(id) ON DELETE SET NULL,
  mode            text NOT NULL,
  strategy        text,
  status          text NOT NULL,             -- running | succeeded | failed | cancelled
  plan            jsonb,
  checkpoint      jsonb,
  cost_usd        double precision NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz
);
CREATE INDEX runs_user_idx ON runs(user_id, created_at DESC);

CREATE TABLE task_steps (
  request_id  text NOT NULL REFERENCES runs(request_id) ON DELETE CASCADE,
  step_id     text NOT NULL,
  role        text NOT NULL,
  label       text NOT NULL,
  depends_on  text[] NOT NULL DEFAULT '{}',
  status      text NOT NULL,
  provider_id text,
  model_id    text,
  output      text,
  error       text,
  started_at  timestamptz,
  finished_at timestamptz,
  PRIMARY KEY (request_id, step_id)
);

CREATE TABLE model_invocations (
  id            text PRIMARY KEY,
  user_id       text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id    text,
  step_id       text,
  provider_id   text NOT NULL,
  model_id      text NOT NULL,
  role          text NOT NULL,
  input_tokens  int NOT NULL DEFAULT 0,
  output_tokens int NOT NULL DEFAULT 0,
  cost_usd      double precision NOT NULL DEFAULT 0,
  estimated     boolean NOT NULL DEFAULT true,
  latency_ms    int NOT NULL DEFAULT 0,
  status        text NOT NULL,               -- succeeded | failed | cancelled
  error         text,
  attempts      int NOT NULL DEFAULT 1,
  privacy_class text NOT NULL DEFAULT 'none',
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invocations_user_time_idx ON model_invocations(user_id, created_at DESC);

CREATE TABLE tool_calls (
  id              text PRIMARY KEY,
  user_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id      text,
  tool_name       text NOT NULL,
  arguments       jsonb NOT NULL,
  status          text NOT NULL,
  risk            text NOT NULL,
  result_summary  text,
  approval_id     text,
  duration_ms     int,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE approval_requests (
  id          text PRIMARY KEY,
  user_id     text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id  text,
  kind        text NOT NULL,
  summary     text NOT NULL,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb,
  status      text NOT NULL DEFAULT 'pending',
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

CREATE TABLE artifacts (
  id              text PRIMARY KEY,
  user_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id text REFERENCES conversations(id) ON DELETE SET NULL,
  request_id      text,
  kind            text NOT NULL,
  name            text NOT NULL,
  media_type      text NOT NULL,
  storage_path    text NOT NULL,
  meta            jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- ───────────── Evaluation ─────────────
CREATE TABLE evaluation_runs (
  id            text PRIMARY KEY,
  user_id       text REFERENCES users(id) ON DELETE SET NULL,
  dataset_id    text NOT NULL,
  provider_id   text NOT NULL,
  model_id      text NOT NULL,
  status        text NOT NULL,
  n             int NOT NULL DEFAULT 0,
  passed        int NOT NULL DEFAULT 0,
  score         real,
  mean_latency_ms real,
  cost_usd      double precision NOT NULL DEFAULT 0,
  results       jsonb NOT NULL DEFAULT '[]'::jsonb,
  error         text,
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz
);

-- ───────────── Audit ─────────────
CREATE TABLE audit_logs (
  id         bigserial PRIMARY KEY,
  user_id    text,
  action     text NOT NULL,
  target     text,
  details    jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip         text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_user_idx ON audit_logs(user_id, created_at DESC);
