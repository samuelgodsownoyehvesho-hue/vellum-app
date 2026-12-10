CREATE TABLE IF NOT EXISTS books (
  id TEXT NOT NULL,
  md5 TEXT PRIMARY KEY,
  edition_id TEXT,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  year TEXT NOT NULL DEFAULT '',
  publisher TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT 'English',
  lang_code TEXT NOT NULL DEFAULT 'en',
  dir TEXT NOT NULL DEFAULT 'ltr',
  pages INTEGER NOT NULL DEFAULT 0,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  formats_json TEXT NOT NULL DEFAULT '[]',
  primary_ext TEXT NOT NULL DEFAULT 'epub',
  cover_url TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'libgen',
  source_badge TEXT NOT NULL DEFAULT 'LibGen',
  availability TEXT NOT NULL DEFAULT 'available',
  quality INTEGER NOT NULL DEFAULT 50,
  description TEXT DEFAULT '',
  isbn TEXT DEFAULT '',
  external_url TEXT DEFAULT '',
  annas_url TEXT DEFAULT '',
  mirrors_json TEXT NOT NULL DEFAULT '[]',
  broken BOOLEAN NOT NULL DEFAULT FALSE,
  oversized BOOLEAN NOT NULL DEFAULT FALSE,
  cached BOOLEAN NOT NULL DEFAULT FALSE,
  cached_path TEXT,
  cached_ext TEXT,
  cached_bytes BIGINT NOT NULL DEFAULT 0,
  cover_cached_path TEXT,
  fail_count INTEGER NOT NULL DEFAULT 0,
  last_read_at BIGINT,
  last_accessed_at BIGINT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_books_md5 ON books(md5);

CREATE TABLE IF NOT EXISTS search_cache (
  cache_key TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS ingest_jobs (
  id TEXT PRIMARY KEY,
  md5 TEXT NOT NULL,
  ext TEXT NOT NULL,
  status TEXT NOT NULL,
  stage TEXT NOT NULL,
  progress INTEGER NOT NULL DEFAULT 0,
  total_bytes BIGINT NOT NULL DEFAULT 0,
  downloaded_bytes BIGINT NOT NULL DEFAULT 0,
  mirror TEXT,
  failover_from TEXT,
  error TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS mirror_stats (
  id SERIAL PRIMARY KEY,
  mirror TEXT NOT NULL,
  egress_mode TEXT NOT NULL,
  success INTEGER NOT NULL,
  status_code INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mirror_stats_created ON mirror_stats(created_at);

CREATE TABLE IF NOT EXISTS book_requests (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  isbn TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS cache_metrics (
  id INTEGER PRIMARY KEY,
  hits BIGINT NOT NULL DEFAULT 0,
  misses BIGINT NOT NULL DEFAULT 0
);

INSERT INTO cache_metrics (id, hits, misses) VALUES (1, 0, 0) ON CONFLICT (id) DO NOTHING;
