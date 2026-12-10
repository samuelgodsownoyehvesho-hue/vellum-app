import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import AdmZip from 'adm-zip';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import compression from 'compression';
import sharp from 'sharp';
import { createServer as createViteServer } from 'vite';
import { normalizeFormat, sanitizeFilename } from './src/lib/quality';
import type { BookFormat, SystemStatus } from './src/lib/types';
import { isAllowedHost, isHotlinkRequestBlocked } from './src/lib/validation';
import {
  ensureCacheDirs,
  getStorageStats,
  safeResolveCoverPath,
} from './server/cache';
import {
  checkDbHealth,
  createBookRequest,
  getStoredBookRow,
  markBookCached,
  initDatabase,
  listBookRequests,
  recordCacheMetric,
  setBookCoverCachedPath,
  touchBookAccess,
  touchBookRead,
} from './server/db';
import {
  egressFetch,
  getEgressConfig,
  getMirrorStatuses,
  getOrderedMirrors,
  getSelfTestState,
  runStartupSelfTest,
  signFileToken,
  verifyFileToken,
} from './server/egress';
import { logEvent } from './server/logger';
import { enqueueIngest, getJobStatus, getQueueStats } from './server/queue';
import { createRateLimiter } from './server/ratelimit';
import {
  getBookByMd5,
  getCategoriesCatalog,
  resolveGetLink,
  searchBooks,
  warmCategoryRails,
} from './server/sources';
import { mountShelfWorkerRoutes } from './server/shelfWorker';
import { mountShelfApi } from './server/shelfApi';

dotenv.config();

const isProd = process.env.NODE_ENV === 'production';
const envPort = process.env.PORT;
const defaultPort = Number(process.env.DEFAULT_APP_PORT || 3000);
const isContainerNginxPort =
  envPort === '8080' &&
  (process.env.NGINX_PORT === '8080' ||
    Boolean(process.env.CONTROL_PLANE_PORT) ||
    process.env.DEFAULT_APP_PORT === '3000');
const PORT = isContainerNginxPort ? defaultPort : Number(envPort || defaultPort);

const MIME_MAP: Record<string, string> = {
  epub: 'application/epub+zip',
  pdf: 'application/pdf',
  mobi: 'application/x-mobipocket-ebook',
  azw3: 'application/vnd.amazon.ebook',
  cbz: 'application/vnd.comicbook+zip',
  cbr: 'application/vnd.comicbook-rar',
  fb2: 'application/x-fictionbook+xml',
  rtf: 'application/rtf',
  txt: 'text/plain; charset=utf-8',
  djvu: 'image/vnd.djvu',
  other: 'application/octet-stream',
};

function isHotlinkBlocked(req: Request, md5: string, ext: string): boolean {
  const token = typeof req.query.st === 'string' ? req.query.st : '';
  const hasValidToken = Boolean(token && verifyFileToken(md5, ext, token));
  return isHotlinkRequestBlocked({
    hasValidToken,
    hostHeader: typeof req.headers.host === 'string' ? req.headers.host : undefined,
    forwardedHostHeader:
      typeof req.headers['x-forwarded-host'] === 'string' ? req.headers['x-forwarded-host'] : undefined,
    hostname: req.hostname,
    refererHeader: typeof req.headers.referer === 'string' ? req.headers.referer : undefined,
    originHeader: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
    secFetchSite:
      typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'] : undefined,
    secFetchDest:
      typeof req.headers['sec-fetch-dest'] === 'string' ? req.headers['sec-fetch-dest'] : undefined,
    appUrl: process.env.APP_URL,
    allowedHostsEnv: process.env.NG_ALLOWED_HOSTS,
  });
}

async function startServer() {
  ensureCacheDirs();
  await initDatabase();

  const app = express();
  app.set('trust proxy', true);
  app.use(
    compression({
      // Never compress binary file downloads / streams: compression adds CPU overhead
      // and can stall large transfers, yielding KB/s throughput on PDFs/EPUBs/ZIPs.
      filter: (req, res) => {
        const p = req.path || '';
        if (
          p.startsWith('/api/file/') ||
          p.startsWith('/api/download/') ||
          p.startsWith('/api/cbz/') ||
          p.startsWith('/api/cover/')
        ) {
          return false;
        }
        const ct = String(res.getHeader('Content-Type') || '');
        if (ct.includes('application/pdf') || ct.includes('epub') || ct.includes('zip') || ct.includes('octet-stream')) {
          return false;
        }
        return compression.filter(req, res);
      },
    })
  );
  app.use(express.json({ limit: '1mb' }));

  const searchLimiter = createRateLimiter({
    name: 'search',
    maxRequests: 30,
    windowMs: 60_000,
  });

  const downloadLimiter = createRateLimiter({
    name: 'download',
    maxRequests: 10,
    windowMs: 60_000,
  });

  // Search endpoint (30/min per IP, 15m cache)
  app.get('/api/search', searchLimiter, async (req: Request, res: Response) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const category = typeof req.query.category === 'string' ? req.query.category : undefined;
      const format = typeof req.query.format === 'string' ? req.query.format : undefined;
      const page = typeof req.query.page === 'string' ? parseInt(req.query.page, 10) : 1;

      const data = await searchBooks({ query: q, category, format, page });
      res.json(data);
    } catch (err) {
      logEvent({
        stage: 'api_search',
        outcome: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
      res.status(502).json({ error: 'Search upstream temporarily unavailable' });
    }
  });

  // Curated category rails (30m cached + background refreshed)
  app.get('/api/categories', async (_req: Request, res: Response) => {
    try {
      const rails = await getCategoriesCatalog();
      res.json({ categories: rails });
    } catch (err) {
      logEvent({
        stage: 'api_categories',
        outcome: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
      res.status(500).json({ error: 'Failed to load category rails' });
    }
  });

  // Single book record + formats + mirrors + pre-flight availability
  app.get('/api/book/:md5', async (req: Request, res: Response) => {
    try {
      const md5 = String(req.params.md5 || '').trim().toLowerCase();
      const preflight = req.query.preflight !== '0';
      const record = await getBookByMd5(md5, preflight);
      if (!record) {
        return res.status(404).json({ error: 'Book record not found' });
      }
      const token = signFileToken(record.md5, record.primaryExt);
      let directFallbackUrl: string | undefined;
      if (record.source === 'libgen' && record.mirrors[0]) {
        // Only expose client fallback URL if explicitly requested on hard server block
        if (req.query.clientFallback === '1') {
          try {
            const resolved = await resolveGetLink(record.mirrors[0], record.md5);
            if (resolved.getUrl) directFallbackUrl = resolved.getUrl;
          } catch (err) {
            logEvent({ md5, stage: 'client_fallback_resolve', outcome: 'warn', message: String(err) });
          }
        }
      }

      res.json({
        record,
        formats: record.formats,
        mirrors: record.mirrors,
        signedFileUrl: `/api/file/${record.md5}.${record.primaryExt}?st=${token}`,
        directFallbackUrl,
      });
    } catch (err) {
      logEvent({
        md5: String(req.params.md5 || ''),
        stage: 'api_book',
        outcome: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
      res.status(500).json({ error: 'Failed to load book details' });
    }
  });

  // Enqueue background ingest job (used for UI progress % + mirror failover toast)
  app.post('/api/ingest', downloadLimiter, async (req: Request, res: Response) => {
    try {
      const md5 = typeof req.body?.md5 === 'string' ? req.body.md5.trim().toLowerCase() : '';
      const ext = typeof req.body?.ext === 'string' ? req.body.ext.trim().toLowerCase() : undefined;
      if (!md5) {
        return res.status(400).json({ error: 'Missing md5 parameter' });
      }
      const existing = getStoredBookRow(md5);
      if (existing?.cached && existing.cached_path && fs.existsSync(existing.cached_path)) {
        const cachedExt = normalizeFormat(existing.cached_ext || ext || 'epub');
        const token = signFileToken(md5, cachedExt);
        return res.json({
          job: {
            id: `cached-${md5}`,
            md5,
            ext: cachedExt,
            status: 'completed',
            stage: 'cached',
            progress: 100,
            totalBytes: existing.cached_bytes,
            downloadedBytes: existing.cached_bytes,
            mirror: 'cache',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          signedFileUrl: `/api/file/${md5}.${cachedExt}?st=${token}`,
        });
      }
      if (existing?.broken) {
        return res.status(410).json({ error: 'File previously failed validation and is marked broken.' });
      }
      if (existing?.oversized) {
        return res.status(413).json({ error: 'File exceeds maximum configured size limit.' });
      }

      const { job } = await enqueueIngest(md5, ext);
      const token = signFileToken(job.md5, job.ext);
      res.status(202).json({
        job,
        signedFileUrl: `/api/file/${job.md5}.${job.ext}?st=${token}`,
      });
    } catch (err) {
      logEvent({
        stage: 'api_ingest',
        outcome: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
      res.status(500).json({ error: 'Failed to enqueue ingest job' });
    }
  });

  app.get('/api/ingest/:id', (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    if (id.startsWith('cached-')) {
      const md5 = id.slice('cached-'.length);
      const row = getStoredBookRow(md5);
      if (row?.cached) {
        const cachedExt = normalizeFormat(row.cached_ext || row.primary_ext);
        const token = signFileToken(md5, cachedExt);
        return res.json({
          job: {
            id,
            md5,
            ext: cachedExt,
            status: 'completed',
            stage: 'cached',
            progress: 100,
            totalBytes: row.cached_bytes,
            downloadedBytes: row.cached_bytes,
            mirror: 'cache',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          signedFileUrl: `/api/file/${md5}.${cachedExt}?st=${token}`,
        });
      }
    }
    const job = getJobStatus(id);
    if (!job) {
      return res.status(404).json({ error: 'Ingest job not found' });
    }
    const token = signFileToken(job.md5, job.ext);
    res.json({
      job,
      signedFileUrl: `/api/file/${job.md5}.${job.ext}?st=${token}`,
    });
  });

  // File streaming endpoint with 206 Range support & RFC 5987 filename sanitization
  const handleFileStream = async (req: Request, res: Response) => {
    const rawParam = String(req.params.fileParam || '').trim();
    const dotIdx = rawParam.lastIndexOf('.');
    const md5 = (dotIdx > 0 ? rawParam.slice(0, dotIdx) : rawParam).toLowerCase();
    const requestedExt = dotIdx > 0 ? normalizeFormat(rawParam.slice(dotIdx + 1)) : undefined;

    if (!md5) {
      return res.status(400).json({ error: 'Invalid file identifier' });
    }

    const row = getStoredBookRow(md5);
    const extForCheck = requestedExt || (row?.primary_ext as BookFormat) || 'epub';
    if (isHotlinkBlocked(req, md5, extForCheck)) {
      return res.status(403).json({ error: 'Hotlinking forbidden. Obtain a signed stream URL from this origin.' });
    }

    // Only enforce 10/min rate limit on non-range requests or uncached downloads
    const isRange = Boolean(req.headers.range);
    const alreadyCached = Boolean(row?.cached && row.cached_path && fs.existsSync(row.cached_path));
    if (!isRange || !alreadyCached) {
      await new Promise<void>((resolve, reject) => {
        downloadLimiter(req, res, (err?: unknown) => {
          if (err) reject(err);
          else resolve();
        });
      }).catch(() => undefined);
      if (res.headersSent) return;
    }

    if (row?.broken) {
      return res.status(410).json({ error: 'File failed integrity validation and is unavailable.' });
    }
    if (row?.oversized) {
      return res.status(413).json({ error: 'File exceeds MAX_FILE_MB limit.' });
    }

    let filePath = row?.cached_path || '';
    let finalExt = (row?.cached_ext as BookFormat) || requestedExt || (row?.primary_ext as BookFormat) || 'epub';

    if (alreadyCached) {
      recordCacheMetric(true);
    } else {
      const { promise } = await enqueueIngest(md5, requestedExt);
      const resultJob = await promise;
      if (resultJob.status !== 'completed') {
        const updatedRow = getStoredBookRow(md5);
        if (updatedRow?.oversized) {
          return res.status(413).json({ error: resultJob.error || 'File exceeds MAX_FILE_MB limit.' });
        }
        return res.status(502).json({
          error: resultJob.error || 'File validation failed across mirrors.',
          broken: Boolean(updatedRow?.broken),
        });
      }
      const freshRow = getStoredBookRow(md5);
      if (!freshRow?.cached_path || !fs.existsSync(freshRow.cached_path)) {
        return res.status(404).json({ error: 'Cached file missing after ingest' });
      }
      filePath = freshRow.cached_path;
      finalExt = (freshRow.cached_ext as BookFormat) || finalExt;
    }

    const latestRow = getStoredBookRow(md5);
    const isAttachment = req.query.dl === '1';
    if (isAttachment) {
      touchBookAccess(md5);
    } else {
      touchBookRead(md5);
    }

    const stat = fs.statSync(filePath);
    const total = stat.size;
    const contentType = MIME_MAP[finalExt] || MIME_MAP.other;
    const { contentDispositionAttachment, contentDispositionInline } = sanitizeFilename(
      latestRow?.title || 'book',
      latestRow?.author,
      finalExt
    );

    req.setTimeout(0);
    res.setTimeout(0);

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', contentType);
    res.setHeader(
      'Content-Disposition',
      isAttachment ? contentDispositionAttachment : contentDispositionInline
    );
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
      if (!match) {
        return res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
      }
      const startRaw = match[1] ? parseInt(match[1], 10) : 0;
      const endRaw = match[2] ? parseInt(match[2], 10) : total - 1;
      if (!Number.isFinite(startRaw) || !Number.isFinite(endRaw)) {
        return res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
      }
      const start = Math.max(0, startRaw);
      const end = Math.min(total - 1, endRaw >= startRaw ? endRaw : total - 1);
      if (start >= total || start > end || start < 0 || end < 0) {
        return res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(end - start + 1));
      if (req.method === 'HEAD') {
        return res.end();
      }
      const rangeStream = fs.createReadStream(filePath, { start, end });
      rangeStream.on('error', (err) => {
        logEvent({ md5, stage: 'file_stream_range', outcome: 'error', message: String(err) });
        if (!res.headersSent) res.status(500).end();
        else res.destroy();
      });
      req.on('close', () => {
        if (!res.writableEnded) rangeStream.destroy();
      });
      rangeStream.pipe(res);
      return;
    }

    res.status(200);
    res.setHeader('Content-Length', String(total));
    if (req.method === 'HEAD') {
      return res.end();
    }
    const fileStream = fs.createReadStream(filePath);
    fileStream.on('error', (err) => {
      logEvent({ md5, stage: 'file_stream', outcome: 'error', message: String(err) });
      if (!res.headersSent) res.status(500).end();
      else res.destroy();
    });
    req.on('close', () => {
      if (!res.writableEnded) fileStream.destroy();
    });
    fileStream.pipe(res);
  };

  app.get('/api/file/:fileParam', handleFileStream);
  app.head('/api/file/:fileParam', handleFileStream);

  // CBZ image-reader endpoints (Catch #16)
  app.get('/api/cbz/:md5/manifest', async (req: Request, res: Response) => {
    try {
      const md5 = String(req.params.md5 || '').toLowerCase();
      let row = getStoredBookRow(md5);
      if (!row?.cached_path || !fs.existsSync(row.cached_path)) {
        const { promise } = await enqueueIngest(md5, 'cbz');
        const job = await promise;
        if (job.status !== 'completed') {
          return res.status(502).json({ error: job.error || 'Failed to load comic archive' });
        }
        row = getStoredBookRow(md5);
      }
      if (!row?.cached_path) return res.status(404).json({ error: 'Archive not found' });
      if ((row.cached_ext || row.primary_ext) !== 'cbz') {
        return res.status(415).json({ error: 'Archive requires external CBR reader app; download file to read.' });
      }
      touchBookRead(md5);

      const zip = new AdmZip(row.cached_path);
      const imageEntries = zip
        .getEntries()
        .filter((e) => !e.isDirectory && /\.(jpe?g|png|webp|gif)$/i.test(e.entryName))
        .sort((a, b) => a.entryName.localeCompare(b.entryName, undefined, { numeric: true }));

      res.json({
        md5,
        pageCount: imageEntries.length,
        pages: imageEntries.map((e, idx) => ({
          index: idx,
          name: path.basename(e.entryName),
          url: `/api/cbz/${md5}/page/${idx}`,
        })),
      });
    } catch (err) {
      logEvent({
        md5: String(req.params.md5 || ''),
        stage: 'cbz_manifest',
        outcome: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
      res.status(500).json({ error: 'Failed to inspect comic archive' });
    }
  });

  app.get('/api/cbz/:md5/page/:index', (req: Request, res: Response) => {
    try {
      const md5 = String(req.params.md5 || '').toLowerCase();
      const idx = parseInt(String(req.params.index || '0'), 10);
      const row = getStoredBookRow(md5);
      if (!row?.cached_path || !fs.existsSync(row.cached_path)) {
        return res.status(404).json({ error: 'Archive not cached' });
      }
      const zip = new AdmZip(row.cached_path);
      const imageEntries = zip
        .getEntries()
        .filter((e) => !e.isDirectory && /\.(jpe?g|png|webp|gif)$/i.test(e.entryName))
        .sort((a, b) => a.entryName.localeCompare(b.entryName, undefined, { numeric: true }));

      const entry = imageEntries[idx];
      if (!entry) return res.status(404).json({ error: 'Page index out of bounds' });

      const ext = path.extname(entry.entryName).toLowerCase();
      const ct =
        ext === '.png'
          ? 'image/png'
          : ext === '.webp'
          ? 'image/webp'
          : ext === '.gif'
          ? 'image/gif'
          : 'image/jpeg';
      res.setHeader('Content-Type', ct);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(entry.getData());
    } catch (err) {
      logEvent({
        md5: String(req.params.md5 || ''),
        stage: 'cbz_page',
        outcome: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
      res.status(500).json({ error: 'Failed to extract comic page' });
    }
  });

  // Proxied cover thumbnail endpoint (30-day immutable cache)
  app.get('/api/cover/:md5', async (req: Request, res: Response) => {
    try {
      const md5 = String(req.params.md5 || '').toLowerCase().trim();
      const coverPath = safeResolveCoverPath(md5);

      if (fs.existsSync(coverPath)) {
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
        return res.sendFile(coverPath);
      }

      const srcParam = typeof req.query.src === 'string' ? req.query.src : '';
      const candidateUrls: string[] = [];

      if (srcParam && isAllowedHost(srcParam)) {
        candidateUrls.push(srcParam);
      } else if (/^[a-f0-9]{32}$/.test(md5)) {
        const mirrors = getOrderedMirrors();
        const primary = mirrors[0] || 'libgen.li';
        // Try resolving exact cover path from ads.php first
        try {
          const ads = await resolveGetLink(primary, md5);
          if (ads.coverPath && isAllowedHost(ads.coverPath)) {
            candidateUrls.push(ads.coverPath);
          }
        } catch (err) {
          logEvent({ md5, mirror: primary, stage: 'cover_ads', outcome: 'warn', message: String(err) });
        }
        // Standard LibGen cover bucket fallback if ads.php didn't yield one
        const row = getStoredBookRow(md5);
        if (row?.id && /^\d+$/.test(row.id)) {
          const bucket = Math.floor(parseInt(row.id, 10) / 1000) * 1000;
          candidateUrls.push(`https://${primary}/covers/${bucket}/${md5}.jpg`);
          candidateUrls.push(`https://${primary}/fictioncovers/${bucket}/${md5}.jpg`);
        }
      }

      for (const url of candidateUrls) {
        try {
          const host = new URL(url).hostname;
          const resp = await egressFetch(url, {
            originHost: host,
            timeoutMs: 6000,
            maxRetries: 0,
            recordStats: false,
            md5,
            stage: 'cover_fetch',
          });
          if (!resp.ok) continue;
          const buf = Buffer.from(await resp.arrayBuffer());
          // Store thumbnails only (reject oversized full-res > 1.2 MB or tiny HTML stubs < 400 B)
          if (buf.length < 400 || buf.length > 1_200_000) continue;
          const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
          const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e;
          const isWebp = buf.slice(0, 4).toString('ascii') === 'RIFF';
          if (!isJpeg && !isPng && !isWebp) continue;

          fs.writeFileSync(coverPath, buf);
          setBookCoverCachedPath(md5, coverPath);
          res.setHeader('Content-Type', isPng ? 'image/png' : isWebp ? 'image/webp' : 'image/jpeg');
          res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
          return res.send(buf);
        } catch (err) {
          logEvent({ md5, stage: 'cover_fetch', outcome: 'warn', message: String(err) });
        }
      }

      const fallbackRow = getStoredBookRow(md5);
      const safeEscape = (s: string) =>
        s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] || ch));
      const svgTitle = safeEscape((fallbackRow?.title || 'Vellum Edition').slice(0, 48));
      const svgAuthor = safeEscape((fallbackRow?.author || 'Archive').slice(0, 36));
      const svgExt = safeEscape((fallbackRow?.primary_ext || 'BOOK').toUpperCase());
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 480" width="320" height="480">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1b1829"/>
      <stop offset="55%" stop-color="#10121c"/>
      <stop offset="100%" stop-color="#1c1512"/>
    </linearGradient>
  </defs>
  <rect width="320" height="480" fill="url(#bg)"/>
  <rect x="18" y="18" width="284" height="444" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="1"/>
  <text x="32" y="54" fill="#fcd34d" font-family="monospace" font-size="13" letter-spacing="2">${svgExt}</text>
  <foreignObject x="32" y="210" width="256" height="170">
    <div xmlns="http://www.w3.org/1999/xhtml" style="color:#f4f4f5;font-family:Georgia,serif;font-size:22px;line-height:1.25;font-weight:600;overflow:hidden;">${svgTitle}</div>
  </foreignObject>
  <text x="32" y="424" fill="#a1a1aa" font-family="system-ui,sans-serif" font-size="14">${svgAuthor}</text>
</svg>`;
      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.send(svg);
    } catch (err) {
      logEvent({
        md5: String(req.params.md5 || ''),
        stage: 'api_cover',
        outcome: 'warn',
        message: err instanceof Error ? err.message : String(err),
      });
      return res.status(404).end();
    }
  });

  // On-demand comic (CBZ) image recompression tool
  app.post('/api/compress/:md5', async (req: Request, res: Response) => {
    try {
      const md5 = String(req.params.md5 || '').trim().toLowerCase();
      const row = getStoredBookRow(md5);
      if (!row?.cached || !row.cached_path || !fs.existsSync(row.cached_path)) {
        return res.status(404).json({ error: 'Book is not cached; ingest it first.' });
      }
      const ext = normalizeFormat(row.cached_ext || row.primary_ext);
      if (ext !== 'cbz') {
        return res.status(415).json({ error: 'Compression is currently supported for CBZ comic archives only.' });
      }

      const originalBytes = row.cached_bytes || fs.statSync(row.cached_path).size;
      const zip = new AdmZip(row.cached_path);
      const newZip = new AdmZip();
      let processed = 0;
      let skipped = 0;

      for (const entry of zip.getEntries()) {
        if (entry.isDirectory) continue;
        const name = entry.entryName;
        const lower = name.toLowerCase();
        const isImage = /\.(jpe?g|png|webp|gif)$/i.test(lower);
        if (!isImage) {
          newZip.addFile(name, entry.getData());
          continue;
        }
        const buf = entry.getData();
        try {
          let pipeline = sharp(buf);
          if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
            pipeline = pipeline.jpeg({ quality: 70, mozjpeg: true });
          } else if (lower.endsWith('.png')) {
            pipeline = pipeline.png({ compressionLevel: 9, palette: true });
          } else if (lower.endsWith('.webp')) {
            pipeline = pipeline.webp({ quality: 70 });
          }
          const out = await pipeline.toBuffer();
          newZip.addFile(name, out.length < buf.length ? out : buf);
          processed += 1;
        } catch {
          newZip.addFile(name, buf);
          skipped += 1;
        }
      }

      const tmpPath = `${row.cached_path}.compressed.tmp`;
      newZip.writeZip(tmpPath);
      const newStat = fs.statSync(tmpPath);
      fs.renameSync(tmpPath, row.cached_path);
      markBookCached(md5, row.cached_path, ext, newStat.size);

      res.json({
        ok: true,
        originalBytes,
        compressedBytes: newStat.size,
        savedBytes: Math.max(0, originalBytes - newStat.size),
        processedImages: processed,
        skippedImages: skipped,
      });
    } catch (err) {
      logEvent({
        md5: String(req.params.md5 || ''),
        stage: 'compress',
        outcome: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
      res.status(500).json({ error: 'Compression failed.' });
    }
  });

  // One-click direct download stream (browser headers, mirror failover)
  app.get('/api/download/stream/:md5', async (req: Request, res: Response) => {
    const md5 = String(req.params.md5 || '').trim().toLowerCase();
    const ext = String(req.query.ext || 'epub').toLowerCase().replace(/[^a-z0-9]/g, '') || 'epub';

    // Fast path: if already cached on disk, redirect to the local file streamer (no mirror hop).
    const cachedRow = getStoredBookRow(md5);
    if (cachedRow?.cached && cachedRow.cached_path && fs.existsSync(cachedRow.cached_path)) {
      const cachedExt = normalizeFormat(cachedRow.cached_ext || ext);
      const token = signFileToken(md5, cachedExt);
      return res.redirect(302, `/api/file/${md5}.${cachedExt}?st=${token}&dl=1`);
    }
    const browserHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    };

    const mirrors = getOrderedMirrors();
    for (const mirror of mirrors) {
      try {
        const adsUrl = `https://${mirror}/ads.php?md5=${md5}`;
        const adsRes = await fetch(adsUrl, { headers: browserHeaders });
        if (!adsRes.ok) continue;
        const html = await adsRes.text();
        const match = html.match(/get\.php\?md5=[a-f0-9]{32}(?:&amp;|&)?key=[A-Za-z0-9_-]+/i);
        if (!match) continue;
        let getLink = match[0].replace(/&amp;/g, '&');
        if (!/^https?:\/\//i.test(getLink)) {
          getLink = `https://${mirror}/${getLink.replace(/^\/+/, '')}`;
        }

        const fileRes = await fetch(getLink, { headers: browserHeaders });
        if (!fileRes.ok || !fileRes.body) continue;

        const ct = fileRes.headers.get('content-type') || 'application/octet-stream';
        res.setHeader('Content-Type', ct);
        const len = fileRes.headers.get('content-length');
        if (len) res.setHeader('Content-Length', len);
        res.setHeader('Content-Disposition', `attachment; filename="book.${ext}"`);

        const { Readable } = await import('node:stream');
        const nodeStream = Readable.fromWeb(fileRes.body as any);
        nodeStream.on('error', () => { try { res.destroy(); } catch {} });
        req.on('close', () => { try { nodeStream.destroy(); } catch {} });
        nodeStream.pipe(res);
        return;
      } catch {
        continue;
      }
    }

    res.status(502).json({ error: 'All mirrors failed to provide the file.' });
  });

  // Request-a-Book endpoint
  app.get('/api/requests', (_req: Request, res: Response) => {
    res.json({ requests: listBookRequests() });
  });

  app.post('/api/requests', (req: Request, res: Response) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const author = typeof req.body?.author === 'string' ? req.body.author.trim() : '';
    const isbn = typeof req.body?.isbn === 'string' ? req.body.isbn.trim() : '';
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim() : '';
    if (!title || title.length < 2) {
      return res.status(400).json({ error: 'Book title is required.' });
    }
    const id = crypto.randomUUID();
    createBookRequest({
      id,
      title: title.slice(0, 200),
      author: author.slice(0, 140),
      isbn: isbn.slice(0, 32),
      notes: notes.slice(0, 500),
    });
    res.status(201).json({
      request: { id, title, author, isbn, notes, status: 'queued', createdAt: new Date().toISOString() },
    });
  });

  // Health endpoint
  app.get('/api/health', async (_req: Request, res: Response) => {
    const dbOk = await checkDbHealth();
    const queue = getQueueStats();
    const storage = getStorageStats();
    const mirrors = getMirrorStatuses();
    const activeMirror = mirrors.find((m) => m.healthy)?.host || null;
    const selfTest = getSelfTestState();

    res.status(dbOk ? 200 : 503).json({
      ok: dbOk,
      db: dbOk ? 'ok' : 'error',
      queue,
      mirror: activeMirror ? { host: activeMirror, healthy: true } : { host: null, healthy: false },
      startupSelfTest: selfTest,
      cacheHitRatio: storage.cacheHitRatio,
      storage,
    });
  });

  // Public degraded-mode banner state
  app.get('/api/status', (_req: Request, res: Response) => {
    const { mode, proxyUrl } = getEgressConfig();
    const mirrors = getMirrorStatuses();
    const healthyMirrors = mirrors.filter((m) => m.healthy);
    const selfTest = getSelfTestState();
    const storage = getStorageStats();

    let degraded = false;
    let degradedReason: string | null = null;

    if (mode === 'proxy' && !proxyUrl) {
      degraded = true;
      degradedReason = 'Proxy egress is enabled without a PROXY_URL.';
    } else if (!selfTest.passed && healthyMirrors.length === 0) {
      degraded = true;
      degradedReason = `Upstream mirrors unreachable (${selfTest.error || 'egress blocked'}). Showing cached library and legal fallbacks.`;
    } else if (healthyMirrors.length === 0) {
      degraded = true;
      degradedReason = 'All primary mirrors are temporarily rate-limited or demoted. Fallback catalogs remain active.';
    } else if (!selfTest.passed) {
      degraded = true;
      degradedReason =
        mode === 'proxy'
          ? `Proxy egress (${selfTest.error || 'connection failed'}) is degraded. Verify PROXY_URL.`
          : `Primary mirror self-test reported issues (${selfTest.error || 'warning'}). Failover mirrors active.`;
    } else if (mirrors.some((m) => !m.healthy)) {
      degraded = true;
      const downList = mirrors
        .filter((m) => !m.healthy)
        .map((m) => m.host)
        .join(', ');
      degradedReason = `Mirror failover active (${downList} temporarily demoted).`;
    }

    const payload: SystemStatus = {
      degraded,
      degradedReason,
      egressMode: mode,
      proxyConfigured: Boolean(proxyUrl),
      activeMirror: healthyMirrors[0]?.host || null,
      mirrors,
      cacheBytes: storage.cacheBytes,
      cacheCapBytes: storage.cacheCapBytes,
      cacheUsagePct: storage.cacheUsagePct,
      storageAlert: storage.storageAlert,
      cacheHitRatio: storage.cacheHitRatio,
      startupSelfTestPassed: selfTest.passed,
      updatedAt: new Date().toISOString(),
    };

    res.json(payload);
  });

  // Serve PDF.js WASM decoders (OpenJPEG/JBIG2/QCMS), cmaps, ICCs, and standard fonts
  const pdfjsBase = path.resolve(process.cwd(), 'node_modules', 'pdfjs-dist');
  for (const sub of ['wasm', 'cmaps', 'standard_fonts', 'iccs']) {
    const dir = path.join(pdfjsBase, sub);
    if (fs.existsSync(dir)) {
      app.use(
        `/pdfjs-assets/${sub}`,
        express.static(dir, {
          maxAge: '7d',
          setHeaders: (res, filePath) => {
            if (filePath.endsWith('.wasm')) {
              res.setHeader('Content-Type', 'application/wasm');
            }
          },
        })
      );
    }
  }

  // Serve polyfilled PDF.js worker containing Map.prototype.getOrInsertComputed
  const polyfilledWorkerPath = path.resolve(process.cwd(), 'public', 'pdf.worker.polyfilled.mjs');
  app.get(['/pdf.worker.polyfilled.mjs', '/pdfjs-worker.mjs'], (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=604800');
    if (fs.existsSync(polyfilledWorkerPath)) {
      res.sendFile(polyfilledWorkerPath);
    } else {
      const origWorker = fs.readFileSync(path.resolve(process.cwd(), 'node_modules', 'pdfjs-dist', 'build', 'pdf.worker.min.mjs'), 'utf8');
      const poly = `if(typeof Map!=='undefined'){if(!Map.prototype.getOrInsertComputed){Object.defineProperty(Map.prototype,'getOrInsertComputed',{value:function(k,f){if(this.has(k))return this.get(k);const v=f(k);this.set(k,v);return v;},writable:true,configurable:true});}if(!Map.prototype.getOrInsert){Object.defineProperty(Map.prototype,'getOrInsert',{value:function(k,d){if(this.has(k))return this.get(k);this.set(k,d);return d;},writable:true,configurable:true});}}`;
      res.send(poly + '\n' + origWorker);
    }
  });

  // SHELF Milestone 1 Worker routes (/api/q, /dl/:md5, /cover/:prefix/:file)
  mountShelfWorkerRoutes(app);

  // SHELF Postgres catalog, search, reader progress, saved list, admin & OPDS routes
  mountShelfApi(app);

  // Mount Vite dev middleware or production static assets
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.get(/\.(js|mjs|css|html|svg)$/, (req: Request, res: Response, next) => {
      const ae = String(req.headers['accept-encoding'] || '');
      if (!ae.includes('gzip')) return next();
      const rel = req.path === '/' ? '/index.html' : req.path;
      const target = path.resolve(distDir, rel.replace(/^\/+/, ''));
      if (!target.startsWith(distDir) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        return next();
      }
      const ext = path.extname(target).toLowerCase();
      const ct =
        ext === '.js' || ext === '.mjs'
          ? 'application/javascript; charset=utf-8'
          : ext === '.css'
          ? 'text/css; charset=utf-8'
          : ext === '.svg'
          ? 'image/svg+xml'
          : 'text/html; charset=utf-8';
      res.setHeader('Content-Type', ct);
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      if (rel.startsWith('/assets/')) {
        res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
      }
      fs.createReadStream(target).pipe(zlib.createGzip()).pipe(res);
    });
    app.use('/assets', express.static(path.join(distDir, 'assets'), { maxAge: '30d', immutable: true }));
    app.use(express.static(distDir, { maxAge: '1h' }));
    app.get('*', (req: Request, res: Response) => {
      const htmlPath = path.join(distDir, 'index.html');
      if (String(req.headers['accept-encoding'] || '').includes('gzip')) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        return fs.createReadStream(htmlPath).pipe(zlib.createGzip()).pipe(res);
      }
      res.sendFile(htmlPath);
    });
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    logEvent({
      stage: 'startup',
      outcome: 'ok',
      message: `Vellum server listening on http://0.0.0.0:${PORT} (egress=${getEgressConfig().mode})`,
    });
    // Non-blocking startup self-test & warm curated category rails
    void runStartupSelfTest()
      .then(() => warmCategoryRails())
      .catch((err) => {
        logEvent({
          stage: 'startup_warmup',
          outcome: 'warn',
          message: err instanceof Error ? err.message : String(err),
        });
      });
  });

  httpServer.on('error', (err) => {
    logEvent({
      stage: 'listen',
      outcome: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  });
}

startServer().catch((err) => {
  logEvent({
    stage: 'fatal',
    outcome: 'error',
    message: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
