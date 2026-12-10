import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  doesSniffMatchExtension,
  isAllowedHost,
  isHtmlPayload,
  sniffMagicBytes,
  validateEpubBuffer,
  validateFileSize,
} from '../src/lib/validation';
import { normalizeFormat } from '../src/lib/quality';
import type { BookFormat, IngestJob } from '../src/lib/types';
import {
  enforceLruEviction,
  getMaxFileMb,
  safeResolveBookPath,
  safeResolveTempPath,
} from './cache';
import {
  findActiveIngestJobByMd5,
  getIngestJob,
  getStoredBookRow,
  markBookBroken,
  markBookCached,
  markBookOversized,
  recordCacheMetric,
  upsertIngestJob,
} from './db';
import { getOrderedMirrors, streamBinaryToFile } from './egress';
import { logEvent } from './logger';
import { getBookByMd5, resolveGetLink } from './sources';

const GLOBAL_MAX_CONCURRENT_JOBS = 4;
let activeGlobalJobs = 0;
const pendingQueue: Array<() => Promise<void>> = [];
const inFlightPromises = new Map<string, Promise<IngestJob>>();

function pumpQueue(): void {
  while (activeGlobalJobs < GLOBAL_MAX_CONCURRENT_JOBS && pendingQueue.length > 0) {
    const task = pendingQueue.shift();
    if (!task) break;
    activeGlobalJobs += 1;
    task().finally(() => {
      activeGlobalJobs -= 1;
      pumpQueue();
    });
  }
}

export function getQueueStats(): { active: number; queued: number; maxConcurrent: number } {
  return {
    active: activeGlobalJobs,
    queued: pendingQueue.length,
    maxConcurrent: GLOBAL_MAX_CONCURRENT_JOBS,
  };
}

export async function enqueueIngest(
  md5: string,
  requestedExt?: string
): Promise<{ job: IngestJob; promise: Promise<IngestJob> }> {
  const cleanMd5 = md5.toLowerCase().trim();
  const existingPromise = inFlightPromises.get(cleanMd5);
  const existingActive = findActiveIngestJobByMd5(cleanMd5);
  if (existingActive && existingPromise) {
    return { job: existingActive, promise: existingPromise };
  }

  let book = getStoredBookRow(cleanMd5);
  if (!book) {
    await getBookByMd5(cleanMd5, false);
    book = getStoredBookRow(cleanMd5);
  }

  const ext = normalizeFormat(requestedExt || book?.primary_ext || 'epub');
  const nowIso = new Date().toISOString();
  const job: IngestJob = {
    id: crypto.randomUUID(),
    md5: cleanMd5,
    ext,
    status: 'queued',
    stage: 'queued',
    progress: 0,
    totalBytes: book?.size_bytes || 0,
    downloadedBytes: 0,
    mirror: null,
    failoverFrom: null,
    error: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  upsertIngestJob(job);

  const promise = new Promise<IngestJob>((resolve) => {
    pendingQueue.push(async () => {
      const completed = await runIngestPipeline(job, ext);
      inFlightPromises.delete(cleanMd5);
      resolve(completed);
    });
    pumpQueue();
  });

  inFlightPromises.set(cleanMd5, promise);
  return { job, promise };
}

async function runIngestPipeline(job: IngestJob, ext: BookFormat): Promise<IngestJob> {
  const md5 = job.md5;
  const maxFileMb = getMaxFileMb();
  const maxBytes = maxFileMb * 1024 * 1024;
  const bookRow = getStoredBookRow(md5);
  const reportedSize = bookRow?.size_bytes || 0;

  // Pre-check reported filesize against MAX_FILE_MB
  if (reportedSize > maxBytes) {
    markBookOversized(md5);
    const failedJob: IngestJob = {
      ...job,
      status: 'failed',
      stage: 'failed',
      error: `File size (${Math.round(reportedSize / (1024 * 1024))} MB) exceeds MAX_FILE_MB (${maxFileMb} MB)`,
      updatedAt: new Date().toISOString(),
    };
    upsertIngestJob(failedJob);
    return failedJob;
  }

  // Handle Gutendex / Open Library direct URLs
  if (md5.startsWith('gutendex-') || md5.startsWith('ol-')) {
    return await runDirectFallbackIngest(job, ext, maxFileMb, maxBytes);
  }

  const triedMirrors: string[] = [];
  let lastFailMirror: string | null = null;
  let lastErrorMsg = 'Download failed on all mirrors';

function readFileHeadSync(filePath: string, maxBytes = 4096): Buffer {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

  // Retry across up to 3 mirrors (ordered by latency/reliability)
  for (let attempt = 0; attempt < 3; attempt++) {
    const candidates = getOrderedMirrors(triedMirrors);
    const mirror = candidates[0];
    if (!mirror) break;
    triedMirrors.push(mirror);

    const tempPath = safeResolveTempPath(`${job.id}-${attempt}`);
    try {
      job = {
        ...job,
        status: 'running',
        stage: 'fetch',
        mirror,
        failoverFrom: lastFailMirror,
        progress: 5,
        updatedAt: new Date().toISOString(),
      };
      upsertIngestJob(job);

      // Re-resolve ads.php freshly on EVERY attempt (never reuse stale key)
      const { getUrl } = await resolveGetLink(mirror, md5);
      if (!getUrl || !isAllowedHost(getUrl)) {
        throw new Error(`Could not resolve valid get.php link on ${mirror}`);
      }

      const streamRes = await streamBinaryToFile(getUrl, {
        originHost: mirror,
        destPath: tempPath,
        maxBytes,
        firstByteTimeoutMs: 9_000,
        inactivityTimeoutMs: 20_000,
        md5,
        onProgress: (downloadedBytes, totalBytes) => {
          const denom = totalBytes || reportedSize || 1;
          const pct = Math.min(82, Math.max(8, Math.round((downloadedBytes / denom) * 78) + 5));
          job = {
            ...job,
            downloadedBytes,
            totalBytes: totalBytes || reportedSize,
            progress: pct,
            updatedAt: new Date().toISOString(),
          };
          upsertIngestJob(job);
        },
      });

      if (streamRes.status !== 200) {
        throw new Error(`Upstream binary returned HTTP ${streamRes.status}`);
      }

      // Stage: sniff & validate head bytes (avoids reading 500MB comics into RAM)
      job = { ...job, stage: 'sniff', progress: 85, updatedAt: new Date().toISOString() };
      upsertIngestJob(job);

      const stat = fs.statSync(tempPath);
      const actualBytes = stat.size;
      const headBuf = readFileHeadSync(tempPath, 4096);

      if (isHtmlPayload(headBuf, streamRes.contentType)) {
        throw new Error('Rejected HTML payload (Cloudflare or error page returned HTTP 200)');
      }

      if (ext !== 'txt') {
        const sniffed = sniffMagicBytes(headBuf);
        if (!doesSniffMatchExtension(sniffed, ext)) {
          throw new Error(`Mislabeled file: declared ${ext}, sniffed ${sniffed}`);
        }
      }

      job = { ...job, stage: 'validate', progress: 90, updatedAt: new Date().toISOString() };
      upsertIngestJob(job);

      if (actualBytes <= 0) {
        throw new Error('Downloaded file was empty (0 bytes)');
      }
      if (actualBytes > maxBytes) {
        markBookOversized(md5);
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
        const oversizedJob: IngestJob = {
          ...job,
          status: 'failed',
          stage: 'failed',
          error: `File exceeds MAX_FILE_MB (${maxFileMb} MB)`,
          updatedAt: new Date().toISOString(),
        };
        upsertIngestJob(oversizedJob);
        return oversizedJob;
      }
      if (reportedSize > 10_000 && actualBytes < reportedSize * 0.35) {
        throw new Error(`Truncated download (${actualBytes} vs reported ${reportedSize} bytes)`);
      }

      if (ext === 'epub') {
        const fileBuf = fs.readFileSync(tempPath);
        const epubCheck = validateEpubBuffer(fileBuf);
        if (!epubCheck.ok) {
          throw new Error(`EPUB validation failed: ${epubCheck.reason}`);
        }
      }

      // Stage: metadata + cached
      job = { ...job, stage: 'metadata', progress: 95, updatedAt: new Date().toISOString() };
      upsertIngestJob(job);

      const destPath = safeResolveBookPath(md5, ext);
      fs.renameSync(tempPath, destPath);
      markBookCached(md5, destPath, ext, actualBytes);
      enforceLruEviction();
      recordCacheMetric(false);

      logEvent({
        md5,
        mirror,
        stage: 'cached',
        outcome: 'ok',
        bytes: actualBytes,
        ext,
      });

      const doneJob: IngestJob = {
        ...job,
        status: 'completed',
        stage: 'cached',
        progress: 100,
        downloadedBytes: actualBytes,
        totalBytes: actualBytes,
        updatedAt: new Date().toISOString(),
      };
      upsertIngestJob(doneJob);
      return doneJob;
    } catch (err) {
      if (fs.existsSync(tempPath)) {
        try {
          fs.unlinkSync(tempPath);
        } catch (unlinkErr) {
          logEvent({ md5, mirror, stage: 'cleanup', outcome: 'warn', message: String(unlinkErr) });
        }
      }

      lastErrorMsg = err instanceof Error ? err.message : String(err);
      if (lastErrorMsg === 'OVERSIZED') {
        markBookOversized(md5);
        const oversizedJob: IngestJob = {
          ...job,
          status: 'failed',
          stage: 'failed',
          error: `File exceeds MAX_FILE_MB (${maxFileMb} MB)`,
          updatedAt: new Date().toISOString(),
        };
        upsertIngestJob(oversizedJob);
        return oversizedJob;
      }

      lastFailMirror = mirror;
      logEvent({
        md5,
        mirror,
        stage: 'ingest_attempt',
        outcome: 'fail',
        attempt,
        message: lastErrorMsg,
      });
    }
  }

  // Both attempts failed -> mark broken and hide download CTA
  markBookBroken(md5, lastErrorMsg);
  const failedJob: IngestJob = {
    ...job,
    status: 'failed',
    stage: 'failed',
    error: lastErrorMsg,
    updatedAt: new Date().toISOString(),
  };
  upsertIngestJob(failedJob);
  return failedJob;
}

async function runDirectFallbackIngest(
  job: IngestJob,
  ext: BookFormat,
  maxFileMb: number,
  maxBytes: number
): Promise<IngestJob> {
  const row = getStoredBookRow(job.md5);
  const formats = row ? (JSON.parse(row.formats_json || '[]') as Array<{ directUrl?: string; ext: string }>) : [];
  const directUrl = formats.find((f) => f.ext === ext)?.directUrl || formats[0]?.directUrl;
  if (!directUrl || !isAllowedHost(directUrl)) {
    markBookBroken(job.md5, 'No valid fallback download URL');
    const failed: IngestJob = { ...job, status: 'failed', stage: 'failed', error: 'Unavailable fallback URL', updatedAt: new Date().toISOString() };
    upsertIngestJob(failed);
    return failed;
  }

  const tempPath = safeResolveTempPath(job.id);
  try {
    const originHost = new URL(directUrl).hostname;
    job = { ...job, status: 'running', stage: 'fetch', mirror: originHost, progress: 10, updatedAt: new Date().toISOString() };
    upsertIngestJob(job);

    const streamRes = await streamBinaryToFile(directUrl, {
      originHost,
      destPath: tempPath,
      maxBytes,
      inactivityTimeoutMs: 20_000,
      md5: job.md5,
      onProgress: (downloadedBytes, totalBytes) => {
        const pct = totalBytes ? Math.min(85, Math.round((downloadedBytes / totalBytes) * 80) + 5) : 50;
        job = { ...job, downloadedBytes, totalBytes, progress: pct, updatedAt: new Date().toISOString() };
        upsertIngestJob(job);
      },
    });

    const buf = fs.readFileSync(tempPath);
    if (streamRes.status !== 200 || isHtmlPayload(buf, streamRes.contentType)) {
      throw new Error('Invalid fallback response');
    }
    const sniffed = sniffMagicBytes(buf);
    if (!doesSniffMatchExtension(sniffed, ext)) {
      throw new Error(`Fallback format mismatch: expected ${ext}, got ${sniffed}`);
    }
    if (ext === 'epub') {
      const epubCheck = validateEpubBuffer(buf);
      if (!epubCheck.ok) throw new Error(epubCheck.reason || 'Invalid EPUB');
    }
    const destPath = safeResolveBookPath(job.md5, ext);
    fs.renameSync(tempPath, destPath);
    markBookCached(job.md5, destPath, ext, buf.length);
    enforceLruEviction();
    const done: IngestJob = {
      ...job,
      status: 'completed',
      stage: 'cached',
      progress: 100,
      downloadedBytes: buf.length,
      totalBytes: buf.length,
      updatedAt: new Date().toISOString(),
    };
    upsertIngestJob(done);
    return done;
  } catch (err) {
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    const msg = err instanceof Error ? err.message : String(err);
    markBookBroken(job.md5, msg);
    const failed: IngestJob = { ...job, status: 'failed', stage: 'failed', error: msg, updatedAt: new Date().toISOString() };
    upsertIngestJob(failed);
    return failed;
  }
}

export function getJobStatus(id: string): IngestJob | null {
  return getIngestJob(id);
}
