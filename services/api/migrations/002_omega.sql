-- SYNTHESIS Ω: max-config proof, billing source, reasoning-level verification,
-- Ω Search index, model discovery events, and the 12-mode rename (deep → max).

-- Per-call proof of what was actually submitted to the provider.
ALTER TABLE model_invocations ADD COLUMN requested_reasoning text;
ALTER TABLE model_invocations ADD COLUMN submitted_reasoning text;
ALTER TABLE model_invocations ADD COLUMN reasoning_parameter text;
ALTER TABLE model_invocations ADD COLUMN served_model text;
-- local | sponsored | user_key — who pays for this call.
ALTER TABLE model_invocations ADD COLUMN billing_source text;
CREATE INDEX invocations_billing_time_idx ON model_invocations(billing_source, created_at DESC);

-- Reasoning levels the provider API accepted / rejected in this deployment
-- (documented levels come from the catalog; this table records runtime evidence).
CREATE TABLE reasoning_support (
  provider_id  text NOT NULL,
  model_id     text NOT NULL,
  level        text NOT NULL,
  accepted     boolean NOT NULL,
  detail       text,
  observed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider_id, model_id, level)
);

-- Modes: "deep" became "Ω MAX".
UPDATE conversations SET mode = 'max' WHERE mode = 'deep';
UPDATE messages SET mode = 'max' WHERE mode = 'deep';
UPDATE runs SET mode = 'max' WHERE mode = 'deep';
UPDATE user_settings SET settings = jsonb_set(settings, '{defaultMode}', '"max"') WHERE settings->>'defaultMode' = 'deep';

-- ───────── Ω Search: an independent (small) web index ─────────
CREATE TABLE search_sites (
  host              text PRIMARY KEY,
  robots_txt        text,
  robots_status     int,
  robots_fetched_at timestamptz,
  crawl_delay_ms    int NOT NULL DEFAULT 1000,
  last_fetch_at     timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE search_documents (
  id            text PRIMARY KEY,
  url           text NOT NULL UNIQUE,
  host          text NOT NULL,
  path          text NOT NULL,
  title         text NOT NULL,
  description   text,
  content       text NOT NULL,
  lang          text,
  filetype      text NOT NULL DEFAULT 'html',
  published_at  timestamptz,
  fetched_at    timestamptz NOT NULL DEFAULT now(),
  content_hash  text NOT NULL,
  tokens        text[] NOT NULL DEFAULT '{}',
  title_tokens  text[] NOT NULL DEFAULT '{}',
  token_count   int NOT NULL DEFAULT 0,
  embedding     vector(384),
  inlinks       int NOT NULL DEFAULT 0,
  -- crawler | fixture (evaluation corpus) | submitted
  source        text NOT NULL DEFAULT 'crawler',
  collection    text NOT NULL DEFAULT 'web'
);
CREATE INDEX search_docs_tokens_idx ON search_documents USING gin (tokens);
CREATE INDEX search_docs_host_idx ON search_documents (host);
CREATE INDEX search_docs_collection_idx ON search_documents (collection);

CREATE TABLE search_links (
  from_id  text NOT NULL REFERENCES search_documents(id) ON DELETE CASCADE,
  to_url   text NOT NULL,
  anchor   text,
  PRIMARY KEY (from_id, to_url)
);
CREATE INDEX search_links_to_idx ON search_links (to_url);

CREATE TABLE crawl_jobs (
  id                    text PRIMARY KEY,
  user_id               text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seeds                 jsonb NOT NULL,
  status                text NOT NULL DEFAULT 'queued',
  max_pages             int NOT NULL,
  max_depth             int NOT NULL,
  same_host             boolean NOT NULL DEFAULT true,
  pages_indexed         int NOT NULL DEFAULT 0,
  pages_skipped_robots  int NOT NULL DEFAULT 0,
  pages_failed          int NOT NULL DEFAULT 0,
  log                   jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at            timestamptz NOT NULL DEFAULT now(),
  completed_at          timestamptz
);

-- Query metrics only: no query text is stored (privacy).
CREATE TABLE search_metrics (
  id          text PRIMARY KEY,
  mode        text NOT NULL,
  results     int NOT NULL,
  latency_ms  int NOT NULL,
  operators   text[] NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ───────── Model Discovery Service ─────────
CREATE TABLE model_discovery_events (
  id           text PRIMARY KEY,
  provider_id  text NOT NULL,
  model_id     text NOT NULL,
  kind         text NOT NULL,          -- added | removed
  detail       jsonb NOT NULL DEFAULT '{}'::jsonb,
  detected_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX discovery_time_idx ON model_discovery_events (detected_at DESC);
