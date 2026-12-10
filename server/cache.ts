import fs from 'node:fs';
import path from 'node:path';
import {
  clearBookCached,
  getCacheMetrics,
  getCachedBooksForEviction,
  getTotalCachedBytes,
} from './db';
import { logEvent } from './logger';

export const CACHE_ROOT = path.resolve(process.env.CACHE_DIR || './data/cache');
export const BOOKS_CACHE_DIR = path.join(CACHE_ROOT, 'books');
export const COVERS_CACHE_DIR = path.join(CACHE_ROOT, 'covers');
export const TMP_CACHE_DIR = path.join(CACHE_ROOT, 'tmp');

export function ensureCacheDirs(): void {
  for (const dir of [CACHE_ROOT, BOOKS_CACHE_DIR, COVERS_CACHE_DIR, TMP_CACHE_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  try {
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const entry of fs.readdirSync(TMP_CACHE_DIR)) {
      if (!entry.endsWith('.part')) continue;
      const p = path.join(TMP_CACHE_DIR, entry);
      try {
        const st = fs.statSync(p);
        if (st.mtimeMs < cutoff) {
          fs.unlinkSync(p);
        }
      } catch {
        // Ignore files already deleted concurrently
      }
    }
  } catch {
    // Ignore cleanup errors on startup
  }
}

export function getMaxFileMb(): number {
  const parsed = Number(process.env.MAX_FILE_MB || 10000);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 10000;
}

export function getCacheMaxBytes(): number {
  const gb = Number(process.env.CACHE_MAX_GB || 100);
  const safeGb = Number.isFinite(gb) && gb > 0 ? gb : 100;
  return Math.floor(safeGb * 1024 * 1024 * 1024);
}

export function safeResolveBookPath(md5: string, ext: string): string {
  ensureCacheDirs();
  const cleanMd5 = md5.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const cleanExt = ext.toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
  if (!cleanMd5) throw new Error('Invalid md5');
  const resolved = path.resolve(BOOKS_CACHE_DIR, `${cleanMd5}.${cleanExt}`);
  if (!resolved.startsWith(BOOKS_CACHE_DIR + path.sep)) {
    throw new Error('Path traversal blocked');
  }
  return resolved;
}

export function safeResolveCoverPath(md5: string): string {
  ensureCacheDirs();
  const cleanMd5 = md5.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!cleanMd5) throw new Error('Invalid cover id');
  const resolved = path.resolve(COVERS_CACHE_DIR, `${cleanMd5}.jpg`);
  if (!resolved.startsWith(COVERS_CACHE_DIR + path.sep)) {
    throw new Error('Path traversal blocked');
  }
  return resolved;
}

export function safeResolveTempPath(id: string): string {
  ensureCacheDirs();
  const cleanId = id.replace(/[^a-zA-Z0-9_-]/g, '');
  const resolved = path.resolve(TMP_CACHE_DIR, `${cleanId}.part`);
  if (!resolved.startsWith(TMP_CACHE_DIR + path.sep)) {
    throw new Error('Path traversal blocked');
  }
  return resolved;
}

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export function enforceLruEviction(): { evictedCount: number; freedBytes: number } {
  const capBytes = getCacheMaxBytes();
  let currentBytes = getTotalCachedBytes();
  if (currentBytes <= capBytes) {
    return { evictedCount: 0, freedBytes: 0 };
  }

  const now = Date.now();
  const candidates = getCachedBooksForEviction();
  let evictedCount = 0;
  let freedBytes = 0;

  for (const item of candidates) {
    if (currentBytes <= capBytes * 0.85) break;
    // Never evict a file with an active read in the last 24h
    if (item.last_read_at && now - item.last_read_at < TWENTY_FOUR_HOURS_MS) {
      continue;
    }

    try {
      if (item.cached_path && fs.existsSync(item.cached_path)) {
        fs.unlinkSync(item.cached_path);
      }
      clearBookCached(item.md5);
      currentBytes -= item.cached_bytes;
      freedBytes += item.cached_bytes;
      evictedCount += 1;
      logEvent({
        md5: item.md5,
        stage: 'eviction',
        outcome: 'info',
        message: `Evicted ${item.cached_bytes} bytes via LRU`,
      });
    } catch (err) {
      logEvent({
        md5: item.md5,
        stage: 'eviction',
        outcome: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { evictedCount, freedBytes };
}

export function getStorageStats() {
  const cacheBytes = getTotalCachedBytes();
  const cacheCapBytes = getCacheMaxBytes();
  const cacheUsagePct = cacheCapBytes > 0 ? Number(((cacheBytes / cacheCapBytes) * 100).toFixed(2)) : 0;
  const storageAlert = cacheUsagePct >= 80;
  const metrics = getCacheMetrics();

  if (storageAlert) {
    logEvent({
      stage: 'storage_alert',
      outcome: 'warn',
      message: `Cache utilization at ${cacheUsagePct}% (exceeds 80% threshold)`,
    });
  }

  return {
    cacheBytes,
    cacheCapBytes,
    cacheUsagePct,
    storageAlert,
    cacheHitRatio: metrics.ratio,
    cacheHits: metrics.hits,
    cacheMisses: metrics.misses,
  };
}
