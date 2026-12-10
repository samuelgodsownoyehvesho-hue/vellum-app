/**
 * SHELF Cloudflare Worker — Edge CORS proxy, uncached download key resolver,
 * hard-cached cover proxy, and OPDS catalog endpoint.
 */

const ALLOWED_PROXY_HOSTS = new Set([
  'libgen.li',
  'libgen.xyz',
  'libgen.pw',
  'randombook.org',
  'covers.openlibrary.org',
]);

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
};

function isAllowedProxyTarget(rawUrl) {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_PROXY_HOSTS.has(host)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function buildFallbackPayload(idOrMd5, reason) {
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

function extractGetPhpUrl(html) {
  const match = html.match(/get\.php\?md5=([a-f0-9]{32})&(?:amp;)?key=([A-Za-z0-9_-]+)/i);
  if (!match) return null;
  return `https://libgen.li/get.php?md5=${match[1].toLowerCase()}&key=${match[2]}`;
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const pathname = url.pathname;

    // 1. GET /api/q?u=<encoded> — Allowlisted CORS proxy
    if (pathname === '/api/q') {
      const targetRaw = url.searchParams.get('u') || '';
      const target = isAllowedProxyTarget(targetRaw);
      if (!target) {
        return new Response(
          JSON.stringify({ error: 'Target URL is missing or host is not allowlisted' }),
          {
            status: 403,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
              ...CORS_HEADERS,
            },
          }
        );
      }

      try {
        const upstream = await fetch(target.toString(), {
          method: request.method === 'HEAD' ? 'HEAD' : 'GET',
          headers: {
            'User-Agent': DESKTOP_UA,
            Referer: 'https://libgen.li/',
            Accept: 'text/html,application/json,image/*,*/*;q=0.8',
          },
          redirect: 'follow',
        });

        const headers = new Headers(CORS_HEADERS);
        const contentType = upstream.headers.get('content-type');
        if (contentType) {
          headers.set('Content-Type', contentType);
        }
        headers.set('Cache-Control', 'no-store');

        return new Response(upstream.body, {
          status: upstream.status,
          headers,
        });
      } catch (err) {
        return new Response(
          JSON.stringify({ error: err instanceof Error ? err.message : 'Upstream fetch failed' }),
          {
            status: 502,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
              ...CORS_HEADERS,
            },
          }
        );
      }
    }

    // 2. GET /dl/<md5> — Uncached per-request download link resolver
    const dlMatch = pathname.match(/^\/dl\/([^/]+)$/);
    if (dlMatch) {
      const rawMd5 = decodeURIComponent(dlMatch[1]).trim();
      const noCacheHeaders = {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        Pragma: 'no-cache',
        ...CORS_HEADERS,
      };

      if (!/^[a-f0-9]{32}$/i.test(rawMd5)) {
        return new Response(JSON.stringify(buildFallbackPayload(rawMd5, 'invalid_md5')), {
          status: 200,
          headers: noCacheHeaders,
        });
      }

      const md5 = rawMd5.toLowerCase();
      const bust = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      try {
        const upstream = await fetch(`https://libgen.li/ads.php?md5=${md5}&_=${bust}`, {
          headers: {
            'User-Agent': DESKTOP_UA,
            Referer: 'https://libgen.li/',
            'Cache-Control': 'no-cache, no-store, max-age=0',
            Pragma: 'no-cache',
          },
          cf: { cacheTtl: 0, cacheEverything: false, scrapeShield: false },
        });

        if (!upstream.ok) {
          return new Response(
            JSON.stringify(buildFallbackPayload(md5, `upstream_${upstream.status}`)),
            { status: 200, headers: noCacheHeaders }
          );
        }

        const html = await upstream.text();
        const resolvedUrl = extractGetPhpUrl(html);
        if (!resolvedUrl) {
          return new Response(
            JSON.stringify(buildFallbackPayload(md5, 'link_not_found')),
            { status: 200, headers: noCacheHeaders }
          );
        }

        return new Response(
          JSON.stringify({
            url: resolvedUrl,
            md5,
            resolvedAt: new Date().toISOString(),
          }),
          { status: 200, headers: noCacheHeaders }
        );
      } catch {
        return new Response(JSON.stringify(buildFallbackPayload(md5, 'resolver_network_error')), {
          status: 200,
          headers: noCacheHeaders,
        });
      }
    }

    // 3. GET /cover/<prefix>/<file> — Hard-cached cover image proxy
    const coverMatch = pathname.match(/^\/cover\/([a-zA-Z0-9_-]{1,32})\/([a-zA-Z0-9._-]{1,128})$/);
    if (coverMatch) {
      const [, prefix, file] = coverMatch;
      if (file.includes('..') || !/\.(jpg|jpeg|png|webp|gif)$/i.test(file)) {
        return new Response('Invalid cover path', { status: 400, headers: CORS_HEADERS });
      }

      const upstream = await fetch(`https://libgen.li/covers/${prefix}/${file}`, {
        headers: {
          'User-Agent': DESKTOP_UA,
          Referer: 'https://libgen.li/',
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
        cf: { cacheEverything: true, cacheTtl: 31536000 },
      });

      if (!upstream.ok) {
        return new Response('Cover not found', {
          status: upstream.status === 404 ? 404 : 502,
          headers: { 'Cache-Control': 'no-store', ...CORS_HEADERS },
        });
      }

      const ct = upstream.headers.get('content-type') || 'image/jpeg';
      return new Response(upstream.body, {
        status: 200,
        headers: {
          'Content-Type': ct,
          'Cache-Control': 'public, max-age=31536000, immutable',
          ...CORS_HEADERS,
        },
      });
    }

    // 4. GET /opds — Reserved for Milestone 9
    if (pathname === '/opds') {
      return new Response('OPDS catalog endpoint scheduled for Milestone 9', {
        status: 501,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', ...CORS_HEADERS },
      });
    }

    return new Response('Not found', { status: 404, headers: CORS_HEADERS });
  },
};
