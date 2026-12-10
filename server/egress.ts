import crypto from 'node:crypto';
import fs from 'node:fs';
import { ProxyAgent, fetch as undiciFetch, type Dispatcher } from 'undici';
import { isAllowedHost } from '../src/lib/validation';
import type { MirrorStatus } from '../src/lib/types';
import { getMirror7dStats, recordMirrorStat } from './db';
import { logEvent } from './logger';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const DEFAULT_MIRRORS = ['libgen.bz', 'libgen.la', 'libgen.gl', 'libgen.vg', 'libgen.li'];
const SIGNING_SECRET = process.env.SIGNING_SECRET || crypto.randomBytes(32).toString('hex');

interface MirrorRuntimeState {
  host: string;
  inFlight: number;
  consecutiveFailures: number;
  bannedUntil: number | null;
  lastError?: string;
}

const mirrorRuntime = new Map<string, MirrorRuntimeState>();
for (const host of DEFAULT_MIRRORS) {
  mirrorRuntime.set(host, {
    host,
    inFlight: 0,
    consecutiveFailures: 0,
    bannedUntil: null,
  });
}

let discoveredMirrors: string[] = [...DEFAULT_MIRRORS];
let lastMonitorRefresh = 0;
let startupSelfTestPassed = true;
let startupSelfTestError: string | null = null;
let cachedProxyAgent: ProxyAgent | null = null;
let cachedProxyUrl: string | undefined;

export function getEgressConfig(): { mode: 'direct' | 'proxy'; proxyUrl: string | null } {
  const mode = process.env.EGRESS_MODE === 'proxy' ? 'proxy' : 'direct';
  const proxyUrl = (process.env.PROXY_URL || '').trim() || null;
  return { mode, proxyUrl };
}

function getDispatcher(): Dispatcher | undefined {
  const { mode, proxyUrl } = getEgressConfig();
  if (mode === 'proxy') {
    if (!proxyUrl) {
      throw new Error('EGRESS_MODE=proxy requires PROXY_URL to be configured');
    }
    if (!cachedProxyAgent || cachedProxyUrl !== proxyUrl) {
      cachedProxyAgent = new ProxyAgent(proxyUrl);
      cachedProxyUrl = proxyUrl;
    }
    return cachedProxyAgent;
  }
  return undefined;
}

export async function refreshMirrorMonitor(): Promise<string[]> {
  const now = Date.now();
  if (now - lastMonitorRefresh < 15 * 60 * 1000 && discoveredMirrors.length > 0) {
    return discoveredMirrors;
  }
  lastMonitorRefresh = now;

  const monitorSources = ['https://libgen.help/monitor', 'https://open-slum.org/'];
  const healthyFound: string[] = [];

  for (const monUrl of monitorSources) {
    try {
      const resp = await egressFetch(monUrl, {
        originHost: new URL(monUrl).host,
        timeoutMs: 6000,
        recordStats: false,
      });
      if (!resp.ok) continue;
      const html = await resp.text();
      for (const candidate of DEFAULT_MIRRORS) {
        if (html.includes(candidate) && !healthyFound.includes(candidate)) {
          healthyFound.push(candidate);
        }
      }
      if (healthyFound.length > 0) break;
    } catch (err) {
      logEvent({
        stage: 'mirror_monitor',
        mirror: monUrl,
        outcome: 'warn',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Keep fastest binary mirrors (libgen.bz, libgen.la, libgen.gl) ahead of throttled mirrors
  const combined = Array.from(new Set([...DEFAULT_MIRRORS, ...healthyFound]));
  discoveredMirrors = combined;
  for (const host of combined) {
    if (!mirrorRuntime.has(host)) {
      mirrorRuntime.set(host, {
        host,
        inFlight: 0,
        consecutiveFailures: 0,
        bannedUntil: null,
      });
    }
  }
  return discoveredMirrors;
}

export function getOrderedMirrors(exclude: string[] = []): string[] {
  const now = Date.now();
  const stats = getMirror7dStats();
  const excludeSet = new Set(exclude);

  return discoveredMirrors
    .filter((host) => !excludeSet.has(host))
    .filter((host) => {
      const st = mirrorRuntime.get(host);
      if (!st) return true;
      if (st.bannedUntil && st.bannedUntil > now) return false;
      if (st.bannedUntil && st.bannedUntil <= now) {
        st.bannedUntil = null;
        st.consecutiveFailures = 0;
      }
      return true;
    })
    .sort((a, b) => {
      const sa = stats[a];
      const sb = stats[b];
      const demotedA = sa && sa.total >= 5 && sa.rate < 0.7 ? 1 : 0;
      const demotedB = sb && sb.total >= 5 && sb.rate < 0.7 ? 1 : 0;
      if (demotedA !== demotedB) return demotedA - demotedB;
      const fa = mirrorRuntime.get(a)?.consecutiveFailures || 0;
      const fb = mirrorRuntime.get(b)?.consecutiveFailures || 0;
      if (fa !== fb) return fa - fb;
      return discoveredMirrors.indexOf(a) - discoveredMirrors.indexOf(b);
    });
}

export function getMirrorStatuses(): MirrorStatus[] {
  const now = Date.now();
  const stats = getMirror7dStats();
  return discoveredMirrors.map((host) => {
    const rt = mirrorRuntime.get(host) || {
      host,
      inFlight: 0,
      consecutiveFailures: 0,
      bannedUntil: null,
    };
    const st = stats[host];
    const rate = st ? Number((st.rate * 100).toFixed(1)) : 100;
    const total = st ? st.total : 0;
    const demoted = Boolean(st && st.total >= 5 && st.rate < 0.7);
    const banned = Boolean(rt.bannedUntil && rt.bannedUntil > now);
    return {
      host,
      healthy: !banned && !demoted && rt.consecutiveFailures < 3,
      bannedUntil: banned ? rt.bannedUntil : null,
      consecutiveFailures: rt.consecutiveFailures,
      inFlight: rt.inFlight,
      successRate7d: rate,
      totalRequests7d: total,
      demoted,
      lastError: rt.lastError,
    };
  });
}

function recordMirrorOutcome(host: string, ok: boolean, statusCode: number, errMsg?: string): void {
  const { mode } = getEgressConfig();
  if (DEFAULT_MIRRORS.includes(host)) {
    recordMirrorStat(host, mode, ok, statusCode);
  }
  const rt = mirrorRuntime.get(host);
  if (!rt) return;

  if (ok) {
    rt.consecutiveFailures = 0;
    rt.bannedUntil = null;
    rt.lastError = undefined;
  } else {
    rt.consecutiveFailures += 1;
    rt.lastError = errMsg || `HTTP ${statusCode}`;
    if (rt.consecutiveFailures >= 3) {
      rt.bannedUntil = Date.now() + 10 * 60 * 1000; // 10-minute ban after 3 consecutive failures
      logEvent({
        mirror: host,
        stage: 'mirror_ban',
        outcome: 'warn',
        message: `Banned ${host} for 10 min after 3 consecutive failures (${rt.lastError})`,
      });
    }
  }
}

async function acquireMirrorSlot(host: string): Promise<void> {
  const rt = mirrorRuntime.get(host);
  if (!rt) return;
  const start = Date.now();
  while (rt.inFlight >= 2) {
    if (Date.now() - start > 15_000) {
      throw new Error(`Mirror ${host} concurrency slot timeout`);
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  rt.inFlight += 1;
}

function releaseMirrorSlot(host: string): void {
  const rt = mirrorRuntime.get(host);
  if (rt && rt.inFlight > 0) {
    rt.inFlight -= 1;
  }
}

export async function egressFetch(
  url: string,
  options: {
    method?: 'GET' | 'HEAD';
    originHost?: string;
    timeoutMs?: number;
    maxRetries?: number;
    recordStats?: boolean;
    md5?: string;
    stage?: string;
  } = {}
): Promise<Response> {
  const parsed = new URL(url);
  if (!isAllowedHost(url)) {
    throw new Error(`SSRF guard blocked disallowed host: ${parsed.hostname}`);
  }

  const host = options.originHost || parsed.hostname;
  const method = options.method || 'GET';
  const timeoutMs = options.timeoutMs ?? 12_000;
  const maxRetries = options.maxRetries ?? 2;
  const shouldRecord = options.recordStats !== false;
  const { mode } = getEgressConfig();

  let lastErr: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    await acquireMirrorSlot(host);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Request timeout')), timeoutMs);

    try {
      const dispatcher = getDispatcher();
      const resp = (await undiciFetch(url, {
        method,
        redirect: 'follow',
        signal: controller.signal,
        dispatcher,
        headers: {
          'User-Agent': BROWSER_UA,
          Referer: `https://${host}/`,
          Accept: 'text/html,application/xhtml+xml,application/json,application/octet-stream,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      })) as unknown as Response;

      clearTimeout(timer);

      // Verify final redirected URL is still allowlisted
      if (resp.url && !isAllowedHost(resp.url)) {
        throw new Error(`SSRF guard blocked redirect to disallowed host: ${resp.url}`);
      }

      if (resp.status === 429 || resp.status === 503 || resp.status === 524) {
        const msg = `Upstream ${resp.status}`;
        if (shouldRecord) recordMirrorOutcome(host, false, resp.status, msg);
        if (attempt < maxRetries) {
          const backoffMs = 400 * Math.pow(2, attempt) + Math.floor(Math.random() * 200);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
        return resp;
      }

      const ok = resp.status >= 200 && resp.status < 400;
      if (shouldRecord) {
        recordMirrorOutcome(host, ok, resp.status, ok ? undefined : `HTTP ${resp.status}`);
      }
      return resp;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err instanceof Error ? err : new Error(String(err));
      if (shouldRecord) {
        recordMirrorOutcome(host, false, 0, lastErr.message);
      }
      logEvent({
        md5: options.md5,
        mirror: host,
        stage: options.stage || 'egress_fetch',
        outcome: 'warn',
        egressMode: mode,
        attempt,
        message: lastErr.message,
      });
      if (attempt < maxRetries) {
        const backoffMs = 350 * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, backoffMs));
      }
    } finally {
      releaseMirrorSlot(host);
    }
  }

  throw lastErr || new Error(`Failed to fetch ${url}`);
}

/**
 * Streams a binary file to disk using a fast first-byte timeout (9s) and 20s *inactivity* timeout
 * reset on every chunk (never a total-duration timeout), so large 100 MB+ files complete cleanly.
 */
export async function streamBinaryToFile(
  url: string,
  options: {
    originHost: string;
    destPath: string;
    maxBytes: number;
    inactivityTimeoutMs?: number;
    firstByteTimeoutMs?: number;
    md5?: string;
    onProgress?: (downloadedBytes: number, totalBytes: number) => void;
  }
): Promise<{ bytesWritten: number; contentType: string | null; status: number }> {
  if (!isAllowedHost(url)) {
    throw new Error(`SSRF guard blocked host for binary stream: ${url}`);
  }

  const firstByteMs = options.firstByteTimeoutMs ?? 9_000;
  const inactivityMs = options.inactivityTimeoutMs ?? 20_000;
  const host = options.originHost;
  await acquireMirrorSlot(host);

  const controller = new AbortController();
  let inactivityTimer: NodeJS.Timeout | null = null;
  const resetTimer = (ms: number) => {
    if (inactivityTimer) clearTimeout(inactivityTimer);
    inactivityTimer = setTimeout(() => {
      controller.abort(new Error(`Inactivity timeout (${ms}ms without chunk)`));
    }, ms);
  };

  try {
    resetTimer(firstByteMs);
    const dispatcher = getDispatcher();
    const resp = (await undiciFetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      dispatcher,
      headers: {
        'User-Agent': BROWSER_UA,
        Referer: `https://${host}/`,
        Accept: '*/*',
      },
    })) as unknown as Response;

    if (resp.url && !isAllowedHost(resp.url)) {
      throw new Error(`SSRF guard blocked binary redirect: ${resp.url}`);
    }

    const contentType = resp.headers.get('content-type');
    if (resp.status !== 200) {
      recordMirrorOutcome(host, false, resp.status, `Binary HTTP ${resp.status}`);
      return { bytesWritten: 0, contentType, status: resp.status };
    }

    const contentLengthHeader = Number(resp.headers.get('content-length') || 0);
    if (contentLengthHeader > options.maxBytes) {
      controller.abort(new Error('OVERSIZED'));
      throw new Error('OVERSIZED');
    }

    if (!resp.body) {
      throw new Error('Empty response body');
    }

    const writeStream = fs.createWriteStream(options.destPath);
    const reader = resp.body.getReader();
    let downloaded = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        resetTimer(inactivityMs);
        if (value) {
          downloaded += value.byteLength;
          if (downloaded > options.maxBytes) {
            controller.abort(new Error('OVERSIZED'));
            throw new Error('OVERSIZED');
          }
          const canContinue = writeStream.write(Buffer.from(value));
          if (!canContinue) {
            await new Promise<void>((resolve) => writeStream.once('drain', resolve));
          }
          options.onProgress?.(downloaded, contentLengthHeader);
        }
      }
      await new Promise<void>((resolve, reject) => {
        writeStream.end(() => resolve());
        writeStream.on('error', reject);
      });
    } catch (err) {
      writeStream.destroy();
      if (fs.existsSync(options.destPath)) {
        fs.unlinkSync(options.destPath);
      }
      throw err;
    }

    recordMirrorOutcome(host, true, 200);
    return { bytesWritten: downloaded, contentType, status: 200 };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg !== 'OVERSIZED') {
      recordMirrorOutcome(host, false, 0, msg);
    }
    throw err;
  } finally {
    if (inactivityTimer) clearTimeout(inactivityTimer);
    releaseMirrorSlot(host);
  }
}

export interface OpenMirrorStreamResult {
  status: number;
  contentType: string | null;
  contentLength: number;
  initialHead: Buffer;
  done: boolean;
  readNext: () => Promise<{ done: boolean; value?: Uint8Array }>;
  resetInactivity: () => void;
  finish: (ok: boolean, errMsg?: string) => void;
}

/**
 * Opens an upstream mirror stream and buffers only the first ~512B-4KB chunk for magic-byte sniffing
 * before committing HTTP 200 headers to the client. Enables instant 1-click pass-through downloads.
 */
export async function openValidatedMirrorStream(
  url: string,
  options: {
    originHost: string;
    maxBytes: number;
    firstByteTimeoutMs?: number;
    inactivityTimeoutMs?: number;
  }
): Promise<OpenMirrorStreamResult> {
  if (!isAllowedHost(url)) {
    throw new Error(`SSRF guard blocked host for stream: ${url}`);
  }

  const firstByteMs = options.firstByteTimeoutMs ?? 9_000;
  const inactivityMs = options.inactivityTimeoutMs ?? 20_000;
  const host = options.originHost;
  await acquireMirrorSlot(host);

  const controller = new AbortController();
  let timer: NodeJS.Timeout | null = null;
  let released = false;

  const setTimer = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      controller.abort(new Error(`Stream inactivity timeout (${ms}ms)`));
    }, ms);
  };

  const cleanupSlot = (ok: boolean, errMsg?: string) => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!released) {
      released = true;
      recordMirrorOutcome(host, ok, ok ? 200 : 0, errMsg);
      releaseMirrorSlot(host);
    }
  };

  try {
    setTimer(firstByteMs);
    const dispatcher = getDispatcher();
    const resp = (await undiciFetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      dispatcher,
      headers: {
        'User-Agent': BROWSER_UA,
        Referer: `https://${host}/`,
        Accept: '*/*',
      },
    })) as unknown as Response;

    if (resp.url && !isAllowedHost(resp.url)) {
      throw new Error(`SSRF guard blocked redirect: ${resp.url}`);
    }

    const contentType = resp.headers.get('content-type');
    if (resp.status !== 200) {
      cleanupSlot(false, `Binary HTTP ${resp.status}`);
      throw new Error(`Upstream HTTP ${resp.status}`);
    }

    const contentLength = Number(resp.headers.get('content-length') || 0);
    if (contentLength > options.maxBytes) {
      controller.abort(new Error('OVERSIZED'));
      cleanupSlot(false, 'OVERSIZED');
      throw new Error('OVERSIZED');
    }

    if (!resp.body) {
      throw new Error('Empty upstream body');
    }

    const reader = resp.body.getReader();
    const headChunks: Buffer[] = [];
    let headSize = 0;
    let streamDone = false;

    while (headSize < 512) {
      const { done, value } = await reader.read();
      if (done) {
        streamDone = true;
        break;
      }
      setTimer(inactivityMs);
      if (value && value.byteLength > 0) {
        const b = Buffer.from(value);
        headChunks.push(b);
        headSize += b.length;
      }
    }

    const initialHead = Buffer.concat(headChunks);
    return {
      status: 200,
      contentType,
      contentLength,
      initialHead,
      done: streamDone,
      readNext: async () => {
        const res = await reader.read();
        if (!res.done) setTimer(inactivityMs);
        return res;
      },
      resetInactivity: () => setTimer(inactivityMs),
      finish: (ok: boolean, errMsg?: string) => {
        if (!ok) {
          try {
            controller.abort(new Error(errMsg || 'Stream aborted'));
            void reader.cancel();
          } catch {
            // ignore
          }
        }
        cleanupSlot(ok, errMsg);
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    cleanupSlot(false, msg);
    throw err;
  }
}

export async function runStartupSelfTest(): Promise<boolean> {
  try {
    await refreshMirrorMonitor();
    const mirrors = getOrderedMirrors();
    const primary = mirrors[0] || 'libgen.li';
    const resp = await egressFetch(`https://${primary}/json.php?object=f&ids=4429028`, {
      originHost: primary,
      timeoutMs: 8000,
      maxRetries: 1,
      stage: 'startup_self_test',
      md5: '434e394a19610f9ec10f0652c722efec',
    });
    if (!resp.ok) {
      throw new Error(`Startup self-test returned HTTP ${resp.status} from ${primary}`);
    }
    const text = await resp.text();
    if (!text.includes('434e394a19610f9ec10f0652c722efec')) {
      throw new Error(`Startup self-test returned unexpected payload from ${primary}`);
    }
    startupSelfTestPassed = true;
    startupSelfTestError = null;
    logEvent({
      mirror: primary,
      stage: 'startup_self_test',
      outcome: 'ok',
      message: 'Live mirror self-test passed',
    });
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    startupSelfTestPassed = false;
    startupSelfTestError = msg;
    logEvent({
      stage: 'startup_self_test',
      outcome: 'fail',
      message: `LOUD WARNING: Startup live egress self-test failed (${msg}). App will run in degraded mode or use fallback/cache.`,
    });
    return false;
  }
}

export function getSelfTestState(): { passed: boolean; error: string | null } {
  return { passed: startupSelfTestPassed, error: startupSelfTestError };
}

export function signFileToken(md5: string, ext: string, ttlSec = 1800): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const payload = `${md5.toLowerCase()}.${ext.toLowerCase()}.${exp}`;
  const sig = crypto.createHmac('sha256', SIGNING_SECRET).update(payload).digest('hex').slice(0, 24);
  return `${exp}.${sig}`;
}

export function verifyFileToken(md5: string, ext: string, token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const exp = Number(parts[0]);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const payload = `${md5.toLowerCase()}.${ext.toLowerCase()}.${exp}`;
  const expected = crypto.createHmac('sha256', SIGNING_SECRET).update(payload).digest('hex').slice(0, 24);
  return crypto.timingSafeEqual(Buffer.from(parts[1]), Buffer.from(expected));
}
