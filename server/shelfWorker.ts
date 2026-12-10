import type { Express, Request, Response } from 'express';
import { fetch as undiciFetch } from 'undici';
import { getOrderedMirrors } from './egress';

export const SHELF_PROXY_ALLOWLIST = new Set<string>([
  'libgen.li',
  'libgen.xyz',
  'libgen.pw',
  'randombook.org',
  'covers.openlibrary.org',
]);

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function isShelfWorkerAllowedUrl(rawUrl: string): URL | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    if (!SHELF_PROXY_ALLOWLIST.has(parsed.hostname.toLowerCase())) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function parseAdsGetUrl(html: string, baseHost = 'libgen.li'): string | null {
  // Scrape the per-request get.php link (with its fresh key) from ads.php HTML.
  // Supports both relative (get.php?md5=...&key=...) and absolute
  // (https://host/get.php?md5=...&key=...) forms, with raw or &amp;-escaped ampersands.
  const match = html.match(
    /(?:https?:\/\/([^"'\s<>\/]+)\/?)?[^"'\s<>]*get\.php\?md5=([a-f0-9]{32})(?:&amp;|&)?key=([A-Za-z0-9_-]+)/i
  );
  if (!match) return null;
  const host = match[1] || baseHost;
  const md5 = match[2].toLowerCase();
  const key = match[3];
  return `https://${host}/get.php?md5=${md5}&key=${key}`;
}

export function buildDlFallbackPayload(idOrMd5: string, reason?: string) {
  const safeId = encodeURIComponent(idOrMd5);
  return {
    fallback: [
      `https://libgen.xyz/book/${safeId}`,
      `https://libgen.pw/book/${safeId}`,
      `https://randombook.org/book/${safeId}`,
    ],
    adsUrl: `https://libgen.li/ads.php?md5=${safeId}`,
    reason: reason || 'no_direct_key',
  };
}

export function isValidCoverPathParts(prefix: string, file: string): boolean {
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(prefix)) return false;
  if (file.includes('..')) return false;
  if (!/^[a-zA-Z0-9._-]{1,128}\.(?:jpg|jpeg|png|webp|gif)$/i.test(file)) return false;
  return true;
}

export function mountShelfWorkerRoutes(app: Express): void {
  // 1. GET /api/q?u=<encoded> — Allowlisted CORS proxy
  app.get('/api/q', async (req: Request, res: Response) => {
    const rawTarget = typeof req.query.u === 'string' ? req.query.u : '';
    const target = isShelfWorkerAllowedUrl(rawTarget);

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');

    if (!target) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(403).json({
        error: 'Target URL is missing or host is not allowlisted',
      });
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      const upstream = await undiciFetch(target.toString(), {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': DESKTOP_UA,
          Referer: 'https://libgen.li/',
          Accept: 'text/html,application/json,image/*,*/*;q=0.8',
        },
      });
      clearTimeout(timer);

      // Re-validate final URL after redirects so open redirects cannot bypass the allowlist
      if (upstream.url && !isShelfWorkerAllowedUrl(upstream.url)) {
        return res.status(403).json({ error: 'Redirect target host is not allowlisted' });
      }

      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      const bodyBuf = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'no-store');
      return res.status(upstream.status).send(bodyBuf);
    } catch (err) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(502).json({
        error: err instanceof Error ? err.message : 'Upstream proxy request failed',
      });
    }
  });

  // 2. GET /dl/:md5 — Uncached per-request download link resolver
  app.get('/dl/:md5', async (req: Request, res: Response) => {
    const rawMd5 = String(req.params.md5 || '').trim();
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');

    if (!/^[a-f0-9]{32}$/i.test(rawMd5)) {
      return res.status(200).json(buildDlFallbackPayload(rawMd5, 'invalid_md5'));
    }

    const md5 = rawMd5.toLowerCase();
    const mirrors = getOrderedMirrors();
    const candidateMirrors = mirrors.length > 0 ? mirrors : ['libgen.bz', 'libgen.la', 'libgen.gl', 'libgen.vg', 'libgen.li'];

    for (const mirror of candidateMirrors) {
      const bust = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12_000);
        const upstream = await undiciFetch(`https://${mirror}/ads.php?md5=${md5}&_=${bust}`, {
          method: 'GET',
          redirect: 'follow',
          signal: controller.signal,
          headers: {
            'User-Agent': DESKTOP_UA,
            Referer: `https://${mirror}/`,
            'Cache-Control': 'no-cache, no-store, max-age=0',
            Pragma: 'no-cache',
          },
        });
        clearTimeout(timer);

        if (!upstream.ok) continue;

        const html = await upstream.text();
        const resolvedUrl = parseAdsGetUrl(html, mirror);
        if (!resolvedUrl) continue;

        return res.status(200).json({
          url: resolvedUrl,
          md5,
          resolvedAt: new Date().toISOString(),
        });
      } catch {
        // try next mirror
      }
    }

    return res.status(200).json(buildDlFallbackPayload(md5, 'resolver_network_error'));
  });

  // 3. GET /cover/:prefix/:file — Hard-cached cover proxy
  app.get('/cover/:prefix/:file', async (req: Request, res: Response) => {
    const prefix = String(req.params.prefix || '');
    const file = String(req.params.file || '');
    res.setHeader('Access-Control-Allow-Origin', '*');

    if (!isValidCoverPathParts(prefix, file)) {
      return res.status(400).send('Invalid cover path');
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      const upstream = await undiciFetch(`https://libgen.li/covers/${prefix}/${file}`, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': DESKTOP_UA,
          Referer: 'https://libgen.li/',
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
      });
      clearTimeout(timer);

      if (!upstream.ok) {
        res.setHeader('Cache-Control', 'no-store');
        return res.status(upstream.status === 404 ? 404 : 502).send('Cover not found');
      }

      const ct = upstream.headers.get('content-type') || 'image/jpeg';
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', ct);
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return res.status(200).send(buf);
    } catch {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(502).send('Failed to fetch cover');
    }
  });
}
