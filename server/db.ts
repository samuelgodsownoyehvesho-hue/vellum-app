import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Pool } from 'pg';
import type { BookRecord, IngestJob } from '../src/lib/types';
import { logEvent } from './logger';

const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'library.db');
let sqliteDb: DatabaseSync | null = null;
let pgPool: Pool | null = null;

export function isPostgresMode(): boolean {
  return Boolean(pgPool);
}

export async function initDatabase(): Promise<void> {
  if (process.env.DATABASE_URL) {
    const candidatePool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 10,
      connectionTimeoutMillis: 2500,
    });
    candidatePool.on('error', (err) => {
      logEvent({ stage: 'db', outcome: 'error', message: `PG pool idle error: ${err.message}` });
    });
    try {
      // Ensure schema exists in PG as well (also provided in db/migrations/001_init.sql)
      await candidatePool.query(`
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
    `);
      pgPool = candidatePool;
    } catch (err) {
      logEvent({
        stage: 'db',
        outcome: 'warn',
        message: `PostgreSQL unreachable (${err instanceof Error ? err.message : String(err)}); falling back to SQLite WAL`,
      });
      pgPool = null;
      await candidatePool.end().catch(() => {});
    }
  }

  // Always initialize local SQLite store for embedded fast metadata & standalone mode
  try {
    sqliteDb = new DatabaseSync(DB_PATH);
    const integrity = sqliteDb.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check?: string }>;
    if (integrity.length === 0 || integrity[0].integrity_check !== 'ok') {
      throw new Error(`Integrity check failed: ${JSON.stringify(integrity)}`);
    }
  } catch (err) {
    logEvent({
      stage: 'db',
      outcome: 'error',
      message: `SQLite database file corrupted (${err instanceof Error ? err.message : String(err)}). Re-creating clean database...`,
    });
    try {
      if (sqliteDb) {
        sqliteDb.close();
      }
    } catch {
      // ignore
    }
    for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`]) {
      if (fs.existsSync(f)) {
        try {
          fs.unlinkSync(f);
        } catch {
          // ignore
        }
      }
    }
    sqliteDb = new DatabaseSync(DB_PATH);
  }
  sqliteDb.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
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
      size_bytes INTEGER NOT NULL DEFAULT 0,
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
      broken INTEGER NOT NULL DEFAULT 0,
      oversized INTEGER NOT NULL DEFAULT 0,
      cached INTEGER NOT NULL DEFAULT 0,
      cached_path TEXT,
      cached_ext TEXT,
      cached_bytes INTEGER NOT NULL DEFAULT 0,
      cover_cached_path TEXT,
      fail_count INTEGER NOT NULL DEFAULT 0,
      last_read_at INTEGER,
      last_accessed_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_books_md5 ON books(md5);

    CREATE TABLE IF NOT EXISTS search_cache (
      cache_key TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ingest_jobs (
      id TEXT PRIMARY KEY,
      md5 TEXT NOT NULL,
      ext TEXT NOT NULL,
      status TEXT NOT NULL,
      stage TEXT NOT NULL,
      progress INTEGER NOT NULL DEFAULT 0,
      total_bytes INTEGER NOT NULL DEFAULT 0,
      downloaded_bytes INTEGER NOT NULL DEFAULT 0,
      mirror TEXT,
      failover_from TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mirror_stats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mirror TEXT NOT NULL,
      egress_mode TEXT NOT NULL,
      success INTEGER NOT NULL,
      status_code INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mirror_stats_created ON mirror_stats(created_at);

    CREATE TABLE IF NOT EXISTS book_requests (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '',
      isbn TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cache_metrics (
      id INTEGER PRIMARY KEY,
      hits INTEGER NOT NULL DEFAULT 0,
      misses INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO cache_metrics (id, hits, misses) VALUES (1, 0, 0);
  `);

  if (!process.env.MAX_FILE_MB) {
    sqliteDb.exec(`
      UPDATE books
      SET oversized = 0,
          availability = CASE WHEN cached = 1 THEN 'cached' ELSE 'available' END
      WHERE oversized = 1;
    `);
  }

  logEvent({ stage: 'db', outcome: 'ok', message: pgPool ? 'PostgreSQL + SQLite initialized' : 'SQLite WAL initialized' });
}

function db(): DatabaseSync {
  if (!sqliteDb) {
    throw new Error('Database not initialized');
  }
  return sqliteDb;
}

export async function checkDbHealth(): Promise<boolean> {
  try {
    if (pgPool) {
      await pgPool.query('SELECT 1');
    }
    const row = db().prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
    return row?.ok === 1;
  } catch (err) {
    logEvent({ stage: 'db_health', outcome: 'error', message: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

export function upsertBook(record: BookRecord): void {
  const now = Date.now();
  const stmt = db().prepare(`
    INSERT INTO books (
      id, md5, edition_id, title, author, year, publisher, language, lang_code, dir,
      pages, size_bytes, formats_json, primary_ext, cover_url, source, source_badge,
      availability, quality, description, isbn, external_url, annas_url, mirrors_json,
      broken, oversized, cached, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?
    )
    ON CONFLICT(md5) DO UPDATE SET
      edition_id = COALESCE(excluded.edition_id, books.edition_id),
      title = CASE WHEN excluded.title != '' THEN excluded.title ELSE books.title END,
      author = CASE WHEN excluded.author != '' THEN excluded.author ELSE books.author END,
      year = CASE WHEN excluded.year != '' THEN excluded.year ELSE books.year END,
      publisher = CASE WHEN excluded.publisher != '' THEN excluded.publisher ELSE books.publisher END,
      language = CASE WHEN excluded.language != '' THEN excluded.language ELSE books.language END,
      lang_code = excluded.lang_code,
      dir = excluded.dir,
      pages = CASE WHEN excluded.pages > 0 THEN excluded.pages ELSE books.pages END,
      size_bytes = CASE WHEN excluded.size_bytes > 0 THEN excluded.size_bytes ELSE books.size_bytes END,
      formats_json = CASE WHEN excluded.formats_json != '[]' THEN excluded.formats_json ELSE books.formats_json END,
      primary_ext = excluded.primary_ext,
      cover_url = CASE WHEN excluded.cover_url != '' THEN excluded.cover_url ELSE books.cover_url END,
      source = excluded.source,
      source_badge = excluded.source_badge,
      availability = CASE WHEN books.broken = 1 THEN 'broken' WHEN books.oversized = 1 THEN 'oversized' WHEN books.cached = 1 THEN 'cached' ELSE excluded.availability END,
      quality = MAX(books.quality, excluded.quality),
      description = COALESCE(excluded.description, books.description),
      isbn = COALESCE(excluded.isbn, books.isbn),
      external_url = COALESCE(excluded.external_url, books.external_url),
      annas_url = excluded.annas_url,
      mirrors_json = excluded.mirrors_json,
      updated_at = excluded.updated_at
  `);

  stmt.run(
    record.id,
    record.md5,
    record.editionId || null,
    record.title,
    record.author,
    record.year,
    record.publisher,
    record.language,
    record.langCode,
    record.dir,
    record.pages,
    record.sizeBytes,
    JSON.stringify(record.formats),
    record.primaryExt,
    record.coverUrl,
    record.source,
    record.sourceBadge,
    record.availability,
    record.quality,
    record.description || '',
    record.isbn || '',
    record.externalUrl || '',
    record.annasUrl,
    JSON.stringify(record.mirrors),
    record.broken ? 1 : 0,
    record.oversized ? 1 : 0,
    record.cached ? 1 : 0,
    now,
    now
  );
}

export interface StoredBookRow {
  id: string;
  md5: string;
  edition_id: string | null;
  title: string;
  author: string;
  year: string;
  publisher: string;
  language: string;
  lang_code: string;
  dir: string;
  pages: number;
  size_bytes: number;
  formats_json: string;
  primary_ext: string;
  cover_url: string;
  source: string;
  source_badge: string;
  availability: string;
  quality: number;
  description: string;
  isbn: string;
  external_url: string;
  annas_url: string;
  mirrors_json: string;
  broken: number;
  oversized: number;
  cached: number;
  cached_path: string | null;
  cached_ext: string | null;
  cached_bytes: number;
  cover_cached_path: string | null;
  fail_count: number;
  last_read_at: number | null;
  last_accessed_at: number | null;
}

export function rowToBookRecord(row: StoredBookRow): BookRecord {
  let formats = [];
  let mirrors = [];
  try {
    formats = JSON.parse(row.formats_json || '[]');
  } catch {
    formats = [];
  }
  try {
    mirrors = JSON.parse(row.mirrors_json || '[]');
  } catch {
    mirrors = [];
  }
  return {
    id: row.id,
    md5: row.md5,
    editionId: row.edition_id || undefined,
    title: row.title,
    author: row.author,
    year: row.year,
    publisher: row.publisher,
    language: row.language,
    langCode: row.lang_code,
    dir: row.dir === 'rtl' ? 'rtl' : 'ltr',
    pages: row.pages,
    sizeBytes: row.size_bytes,
    formats,
    primaryExt: (row.primary_ext as BookRecord['primaryExt']) || 'epub',
    coverUrl: row.cover_url,
    source: (row.source as BookRecord['source']) || 'libgen',
    sourceBadge: row.source_badge,
    availability: (row.availability as BookRecord['availability']) || 'available',
    quality: row.quality,
    description: row.description || undefined,
    isbn: row.isbn || undefined,
    externalUrl: row.external_url || undefined,
    annasUrl: row.annas_url,
    mirrors,
    broken: Boolean(row.broken),
    oversized: Boolean(row.oversized),
    cached: Boolean(row.cached),
  };
}

export function getStoredBookRow(md5: string): StoredBookRow | null {
  const row = db().prepare('SELECT * FROM books WHERE md5 = ?').get(md5.toLowerCase()) as StoredBookRow | undefined;
  return row || null;
}

export function markBookCached(md5: string, cachedPath: string, cachedExt: string, cachedBytes: number): void {
  const now = Date.now();
  db()
    .prepare(
      `UPDATE books SET cached = 1, broken = 0, oversized = 0, availability = 'cached', cached_path = ?, cached_ext = ?, cached_bytes = ?, last_accessed_at = ?, updated_at = ? WHERE md5 = ?`
    )
    .run(cachedPath, cachedExt, cachedBytes, now, now, md5.toLowerCase());
}

export function markBookBroken(md5: string, reason?: string): void {
  const now = Date.now();
  db()
    .prepare(
      `UPDATE books SET broken = 1, availability = 'broken', fail_count = fail_count + 1, updated_at = ? WHERE md5 = ?`
    )
    .run(now, md5.toLowerCase());
  logEvent({ md5, stage: 'validate', outcome: 'fail', message: reason || 'Marked book broken' });
}

export function markBookOversized(md5: string): void {
  const now = Date.now();
  db()
    .prepare(
      `UPDATE books SET oversized = 1, availability = 'oversized', updated_at = ? WHERE md5 = ?`
    )
    .run(now, md5.toLowerCase());
}

export function recordBookFailAttempt(md5: string): number {
  const now = Date.now();
  db()
    .prepare(`UPDATE books SET fail_count = fail_count + 1, updated_at = ? WHERE md5 = ?`)
    .run(now, md5.toLowerCase());
  const row = db().prepare('SELECT fail_count FROM books WHERE md5 = ?').get(md5.toLowerCase()) as
    | { fail_count: number }
    | undefined;
  return row?.fail_count || 0;
}

export function touchBookRead(md5: string): void {
  const now = Date.now();
  db()
    .prepare(`UPDATE books SET last_read_at = ?, last_accessed_at = ?, updated_at = ? WHERE md5 = ?`)
    .run(now, now, now, md5.toLowerCase());
}

export function touchBookAccess(md5: string): void {
  const now = Date.now();
  db()
    .prepare(`UPDATE books SET last_accessed_at = ? WHERE md5 = ?`)
    .run(now, md5.toLowerCase());
}

export function setBookCoverCachedPath(md5: string, coverPath: string): void {
  db()
    .prepare(`UPDATE books SET cover_cached_path = ?, updated_at = ? WHERE md5 = ?`)
    .run(coverPath, Date.now(), md5.toLowerCase());
}

export function getSearchCache<T>(cacheKey: string): { payload: T; expired: boolean } | null {
  const row = db()
    .prepare('SELECT payload_json, expires_at FROM search_cache WHERE cache_key = ?')
    .get(cacheKey) as { payload_json: string; expires_at: number } | undefined;
  if (!row) return null;
  try {
    return {
      payload: JSON.parse(row.payload_json) as T,
      expired: Date.now() > row.expires_at,
    };
  } catch {
    return null;
  }
}

export function setSearchCache(cacheKey: string, payload: unknown, ttlMs: number): void {
  const now = Date.now();
  db()
    .prepare(
      `INSERT INTO search_cache (cache_key, payload_json, expires_at, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET payload_json = excluded.payload_json, expires_at = excluded.expires_at, updated_at = excluded.updated_at`
    )
    .run(cacheKey, JSON.stringify(payload), now + ttlMs, now);
}

export function recordCacheMetric(hit: boolean): void {
  if (hit) {
    db().prepare('UPDATE cache_metrics SET hits = hits + 1 WHERE id = 1').run();
  } else {
    db().prepare('UPDATE cache_metrics SET misses = misses + 1 WHERE id = 1').run();
  }
}

export function getCacheMetrics(): { hits: number; misses: number; ratio: number } {
  const row = db().prepare('SELECT hits, misses FROM cache_metrics WHERE id = 1').get() as
    | { hits: number; misses: number }
    | undefined;
  const hits = row?.hits || 0;
  const misses = row?.misses || 0;
  const total = hits + misses;
  return {
    hits,
    misses,
    ratio: total > 0 ? Number((hits / total).toFixed(4)) : 0,
  };
}

export function getCachedBooksForEviction(): Array<{
  md5: string;
  cached_path: string;
  cached_bytes: number;
  last_read_at: number | null;
  last_accessed_at: number | null;
}> {
  return db()
    .prepare(
      `SELECT md5, cached_path, cached_bytes, last_read_at, last_accessed_at
       FROM books WHERE cached = 1 AND cached_path IS NOT NULL
       ORDER BY COALESCE(last_accessed_at, 0) ASC`
    )
    .all() as Array<{
      md5: string;
      cached_path: string;
      cached_bytes: number;
      last_read_at: number | null;
      last_accessed_at: number | null;
    }>;
}

export function clearBookCached(md5: string): void {
  db()
    .prepare(
      `UPDATE books SET cached = 0, cached_path = NULL, cached_bytes = 0, availability = 'available', updated_at = ? WHERE md5 = ?`
    )
    .run(Date.now(), md5.toLowerCase());
}

export function getTotalCachedBytes(): number {
  const row = db().prepare('SELECT COALESCE(SUM(cached_bytes), 0) AS total FROM books WHERE cached = 1').get() as
    | { total: number }
    | undefined;
  return row?.total || 0;
}

export function recordMirrorStat(mirror: string, egressMode: string, success: boolean, statusCode: number): void {
  const now = Date.now();
  db()
    .prepare('INSERT INTO mirror_stats (mirror, egress_mode, success, status_code, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(mirror, egressMode, success ? 1 : 0, statusCode, now);
  // Prune > 7 days old lazily
  const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
  db().prepare('DELETE FROM mirror_stats WHERE created_at < ?').run(sevenDaysAgo);
}

export function getMirror7dStats(): Record<string, { total: number; successes: number; rate: number }> {
  try {
    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const rows = db()
      .prepare(
        `SELECT mirror, COUNT(*) AS total, SUM(success) AS successes
         FROM mirror_stats WHERE created_at >= ? GROUP BY mirror`
      )
      .all(sevenDaysAgo) as Array<{ mirror: string; total: number; successes: number }>;

    const out: Record<string, { total: number; successes: number; rate: number }> = {};
    for (const r of rows) {
      out[r.mirror] = {
        total: r.total,
        successes: r.successes,
        rate: r.total > 0 ? r.successes / r.total : 1,
      };
    }
    return out;
  } catch (err) {
    logEvent({
      stage: 'db',
      outcome: 'warn',
      message: `Failed to query mirror stats: ${err instanceof Error ? err.message : String(err)}`,
    });
    return {};
  }
}

export function upsertIngestJob(job: IngestJob): void {
  const now = Date.now();
  db()
    .prepare(
      `INSERT INTO ingest_jobs (id, md5, ext, status, stage, progress, total_bytes, downloaded_bytes, mirror, failover_from, error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         status = excluded.status,
         stage = excluded.stage,
         progress = excluded.progress,
         total_bytes = excluded.total_bytes,
         downloaded_bytes = excluded.downloaded_bytes,
         mirror = excluded.mirror,
         failover_from = COALESCE(excluded.failover_from, ingest_jobs.failover_from),
         error = excluded.error,
         updated_at = excluded.updated_at`
    )
    .run(
      job.id,
      job.md5,
      job.ext,
      job.status,
      job.stage,
      job.progress,
      job.totalBytes,
      job.downloadedBytes,
      job.mirror,
      job.failoverFrom || null,
      job.error || null,
      Date.parse(job.createdAt) || now,
      now
    );
}

export function getIngestJob(id: string): IngestJob | null {
  const row = db().prepare('SELECT * FROM ingest_jobs WHERE id = ?').get(id) as
    | {
        id: string;
        md5: string;
        ext: string;
        status: IngestJob['status'];
        stage: IngestJob['stage'];
        progress: number;
        total_bytes: number;
        downloaded_bytes: number;
        mirror: string | null;
        failover_from: string | null;
        error: string | null;
        created_at: number;
        updated_at: number;
      }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    md5: row.md5,
    ext: row.ext,
    status: row.status,
    stage: row.stage,
    progress: row.progress,
    totalBytes: row.total_bytes,
    downloadedBytes: row.downloaded_bytes,
    mirror: row.mirror,
    failoverFrom: row.failover_from,
    error: row.error,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export function findActiveIngestJobByMd5(md5: string): IngestJob | null {
  const row = db()
    .prepare(
      `SELECT * FROM ingest_jobs WHERE md5 = ? AND status IN ('queued', 'running') ORDER BY updated_at DESC LIMIT 1`
    )
    .get(md5.toLowerCase()) as
    | {
        id: string;
        md5: string;
        ext: string;
        status: IngestJob['status'];
        stage: IngestJob['stage'];
        progress: number;
        total_bytes: number;
        downloaded_bytes: number;
        mirror: string | null;
        failover_from: string | null;
        error: string | null;
        created_at: number;
        updated_at: number;
      }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    md5: row.md5,
    ext: row.ext,
    status: row.status,
    stage: row.stage,
    progress: row.progress,
    totalBytes: row.total_bytes,
    downloadedBytes: row.downloaded_bytes,
    mirror: row.mirror,
    failoverFrom: row.failover_from,
    error: row.error,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export function createBookRequest(req: { id: string; title: string; author: string; isbn: string; notes: string }): void {
  db()
    .prepare(
      'INSERT INTO book_requests (id, title, author, isbn, notes, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .run(req.id, req.title, req.author, req.isbn, req.notes, 'queued', Date.now());
}

export function listBookRequests(): Array<{
  id: string;
  title: string;
  author: string;
  isbn: string;
  notes: string;
  status: string;
  createdAt: string;
}> {
  const rows = db()
    .prepare('SELECT id, title, author, isbn, notes, status, created_at FROM book_requests ORDER BY created_at DESC LIMIT 25')
    .all() as Array<{
      id: string;
      title: string;
      author: string;
      isbn: string;
      notes: string;
      status: string;
      created_at: number;
    }>;
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    author: r.author,
    isbn: r.isbn,
    notes: r.notes,
    status: r.status,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}
