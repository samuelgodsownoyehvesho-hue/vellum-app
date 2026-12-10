import type { IngestJob } from '../lib/types';

export interface StartDownloadOptions {
  md5: string;
  ext: string;
  title?: string;
  onJobUpdate?: (job: IngestJob) => void;
  onToast?: (message: string, tone?: 'info' | 'warn' | 'error') => void;
  onRateLimited?: (seconds: number) => void;
  onBroken?: () => void;
}

export async function safeParseJsonResponse<T>(res: Response): Promise<{ ok: boolean; data: T | null; rawError?: string }> {
  const text = await res.text();
  const trimmed = text.trimStart();
  if (!trimmed || trimmed.startsWith('<')) {
    return {
      ok: false,
      data: null,
      rawError: res.ok
        ? 'Received unexpected HTML response from server'
        : `Server returned HTTP ${res.status} (gateway timeout or mirror error)`,
    };
  }
  try {
    return { ok: true, data: JSON.parse(trimmed) as T };
  } catch {
    return {
      ok: false,
      data: null,
      rawError: `Invalid JSON response (HTTP ${res.status})`,
    };
  }
}

function buildSafeDownloadFilename(title: string | undefined, ext: string): string {
  const base =
    (title || 'vellum-book')
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100) || 'vellum-book';
  const cleanExt = (ext || 'epub').toLowerCase().replace(/[^a-z0-9]/g, '') || 'epub';
  return `${base}.${cleanExt}`;
}

export function triggerAnchorDownload(signedFileUrl: string, title: string | undefined, ext: string): void {
  const sep = signedFileUrl.includes('?') ? '&' : '?';
  const a = document.createElement('a');
  a.href = `${signedFileUrl}${sep}dl=1`;
  a.download = buildSafeDownloadFilename(title, ext);
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * True 1-click fast download: prepares a signed stream URL immediately (~0.5s)
 * and initiates direct browser attachment download via pass-through mirror tee streaming.
 */
export async function startVerifiedDownload(options: StartDownloadOptions): Promise<void> {
  const { md5, ext, title, onToast } = options;
  const finalExt = (ext || 'epub').toLowerCase();
  const streamUrl = `/api/download/stream/${encodeURIComponent(md5)}?ext=${encodeURIComponent(finalExt)}`;
  triggerAnchorDownload(streamUrl, title, finalExt);
  onToast?.(`Downloading ${finalExt.toUpperCase()}...`, 'info');
}

let lastDownloadClickTs = 0;

export async function startShelfDownload(options: {
  md5: string;
  ext?: string;
  title?: string;
  bookId?: string;
  onSpinner?: (spinning: boolean) => void;
  onToast?: (message: string, tone?: 'info' | 'warn' | 'error') => void;
}): Promise<void> {
  const { md5, ext = 'epub', title, bookId, onSpinner, onToast } = options;
  const now = Date.now();
  if (now - lastDownloadClickTs < 2000) {
    onToast?.('Please wait a moment before downloading again.', 'info');
    return;
  }
  lastDownloadClickTs = now;
  onSpinner?.(true);

  // Hard 4s spinner maximum cap
  const spinnerTimer = setTimeout(() => {
    onSpinner?.(false);
  }, 4000);

  clearTimeout(spinnerTimer);
  onSpinner?.(false);

  const streamUrl = `/api/download/stream/${encodeURIComponent(md5)}?ext=${encodeURIComponent(ext)}`;
  onToast?.(`Downloading ${ext.toUpperCase()}...`, 'info');
  const a = document.createElement('a');
  a.href = streamUrl;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.download = buildSafeDownloadFilename(title, ext);
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * Non-blocking ingest helper used by in-browser readers: enqueues mirror ingest,
 * polls progress cleanly with text-first JSON parsing (never throws on HTML proxy timeouts),
 * and resolves once cached on server disk for instant page/range streaming.
 */
export async function ensureBookCached(options: {
  md5: string;
  ext: string;
  onProgress?: (job: IngestJob) => void;
  signal?: AbortSignal;
}): Promise<{ signedFileUrl: string; ext: string }> {
  const { md5, ext, onProgress, signal } = options;

  const startRes = await fetch('/api/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ md5, ext }),
    signal,
  });

  if (startRes.status === 429) {
    throw new Error('Rate limit reached. Please wait a few seconds and retry.');
  }

  const startParsed = await safeParseJsonResponse<{
    job?: IngestJob;
    signedFileUrl?: string;
    error?: string;
  }>(startRes);

  if (!startRes.ok || !startParsed.data?.job) {
    throw new Error(startParsed.data?.error || startParsed.rawError || `HTTP ${startRes.status}`);
  }

  let latest = startParsed.data.job;
  let signedUrl =
    startParsed.data.signedFileUrl ||
    `/api/file/${encodeURIComponent(md5)}.${encodeURIComponent(latest.ext || ext)}`;
  onProgress?.(latest);

  if (latest.status === 'completed') {
    return { signedFileUrl: signedUrl, ext: latest.ext || ext };
  }

  const startedAt = Date.now();
  while (!signal?.aborted) {
    await new Promise((r) => setTimeout(r, 500));
    if (signal?.aborted) break;

    // 10-minute overall safety cap for massive 500+ MB files
    if (Date.now() - startedAt > 10 * 60 * 1000) {
      throw new Error('Reader stream preparation timed out.');
    }

    const pollRes = await fetch(`/api/ingest/${encodeURIComponent(latest.id)}`, { signal });
    const pollParsed = await safeParseJsonResponse<{
      job?: IngestJob;
      signedFileUrl?: string;
      error?: string;
    }>(pollRes);

    if (!pollRes.ok || !pollParsed.data?.job) {
      throw new Error(pollParsed.data?.error || pollParsed.rawError || `Ingest status HTTP ${pollRes.status}`);
    }

    latest = pollParsed.data.job;
    if (pollParsed.data.signedFileUrl) {
      signedUrl = pollParsed.data.signedFileUrl;
    }
    onProgress?.(latest);

    if (latest.status === 'completed') {
      return { signedFileUrl: signedUrl, ext: latest.ext || ext };
    }
    if (latest.status === 'failed') {
      throw new Error(latest.error || 'Mirror ingestion failed.');
    }
  }

  throw new Error('Reader cancelled');
}
