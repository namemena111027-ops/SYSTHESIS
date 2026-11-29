-- Ω Search ranking data: per-document term frequencies (BM25) and stored relevance evaluations.
ALTER TABLE search_documents ADD COLUMN term_freqs jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE search_documents ADD COLUMN canonical_url text;
ALTER TABLE search_documents ADD COLUMN noindex boolean NOT NULL DEFAULT false;
CREATE INDEX search_docs_hash_idx ON search_documents (content_hash);

CREATE TABLE search_evaluations (
  id          text PRIMARY KEY,
  user_id     text REFERENCES users(id) ON DELETE SET NULL,
  corpus      text NOT NULL,
  queries     int NOT NULL,
  documents   int NOT NULL,
  results     jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
