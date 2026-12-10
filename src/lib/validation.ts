import AdmZip from 'adm-zip';
import type { BookFormat } from './types';

export type SniffedKind = 'zip' | 'pdf' | 'mobi' | 'rtf' | 'fb2' | 'rar' | 'html' | 'unknown';

export const ALLOWED_REMOTE_HOSTS = new Set<string>([
  'libgen.li',
  'libgen.bz',
  'libgen.gl',
  'libgen.la',
  'libgen.vg',
  'libgen.help',
  'booksdl.lc',
  'booksdl.org',
  'library.lol',
  'download.library.lol',
  'open-slum.org',
  'en.annas-archive.gl',
  'annas-archive.gl',
  'gutendex.com',
  'www.gutenberg.org',
  'gutenberg.org',
  'openlibrary.org',
  'covers.openlibrary.org',
  'archive.org',
]);

export function isAllowedHost(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      return false;
    }
    const host = u.hostname.toLowerCase();
    // Block loopback, link-local, RFC1918 private IPs
    if (
      host === 'localhost' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    if (ALLOWED_REMOTE_HOSTS.has(host)) return true;
    // Allow official CDN & archive subdomains
    if (
      host.endsWith('.archive.org') ||
      host.endsWith('.gutenberg.org') ||
      host.endsWith('.booksdl.lc') ||
      host.endsWith('.booksdl.org') ||
      host.endsWith('.library.lol') ||
      host.endsWith('.libgen.li') ||
      host.endsWith('.libgen.bz') ||
      host.endsWith('.libgen.gl') ||
      host.endsWith('.libgen.la') ||
      host.endsWith('.libgen.vg')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isHtmlPayload(buffer: Uint8Array, contentType?: string | null): boolean {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) {
    // Wait: check if it's actually an HTML wrapper rather than fb2/epub
    const head = Buffer.from(buffer.slice(0, 1024)).toString('utf8').trimStart().toLowerCase();
    if (
      head.startsWith('<!doctype html') ||
      head.startsWith('<html') ||
      head.includes('<head>') ||
      head.includes('just a moment') ||
      head.includes('cf-browser-verification')
    ) {
      return true;
    }
    if (ct.includes('text/html')) return true;
  }

  const head = Buffer.from(buffer.slice(0, 1024)).toString('utf8').trimStart().toLowerCase();
  if (
    head.startsWith('<!doctype html') ||
    head.startsWith('<html') ||
    head.startsWith('<head') ||
    (head.includes('<title>') && head.includes('</html>')) ||
    head.includes('cf-browser-verification') ||
    head.includes('enable javascript and cookies to continue')
  ) {
    return true;
  }
  return false;
}

export function sniffMagicBytes(buffer: Uint8Array): SniffedKind {
  if (!buffer || buffer.length < 4) return 'unknown';

  if (isHtmlPayload(buffer)) {
    return 'html';
  }

  // PK\x03\x04 (ZIP -> EPUB / CBZ)
  if (
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    ((buffer[2] === 0x03 && buffer[3] === 0x04) ||
      (buffer[2] === 0x05 && buffer[3] === 0x06) ||
      (buffer[2] === 0x01 && buffer[3] === 0x02))
  ) {
    return 'zip';
  }

  // %PDF
  if (buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46) {
    return 'pdf';
  }

  // Rar!\x1a\x07 (CBR)
  if (
    buffer.length >= 6 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x61 &&
    buffer[2] === 0x72 &&
    buffer[3] === 0x21 &&
    buffer[4] === 0x1a &&
    buffer[5] === 0x07
  ) {
    return 'rar';
  }

  // {\rtf
  if (
    buffer.length >= 5 &&
    buffer[0] === 0x7b &&
    buffer[1] === 0x5c &&
    buffer[2] === 0x72 &&
    buffer[3] === 0x74 &&
    buffer[4] === 0x66
  ) {
    return 'rtf';
  }

  // BOOKMOBI (usually at offset 60 in PalmDOC header)
  const headerAscii = Buffer.from(buffer.slice(0, Math.min(256, buffer.length))).toString('latin1');
  if (headerAscii.includes('BOOKMOBI') || headerAscii.includes('TEXtREAd')) {
    return 'mobi';
  }

  // <FictionBook
  const xmlHead = Buffer.from(buffer.slice(0, Math.min(1024, buffer.length))).toString('utf8');
  if (/<FictionBook\b/i.test(xmlHead)) {
    return 'fb2';
  }

  return 'unknown';
}

export function doesSniffMatchExtension(sniffed: SniffedKind, ext: BookFormat): boolean {
  switch (ext) {
    case 'epub':
    case 'cbz':
      return sniffed === 'zip';
    case 'pdf':
      return sniffed === 'pdf';
    case 'mobi':
    case 'azw3':
      return sniffed === 'mobi';
    case 'rtf':
      return sniffed === 'rtf';
    case 'fb2':
      return sniffed === 'fb2' || sniffed === 'zip';
    case 'cbr':
      return sniffed === 'rar';
    default:
      return sniffed !== 'html' && sniffed !== 'unknown';
  }
}

export function validateFileSize(
  actualBytes: number,
  reportedBytes: number,
  maxFileMb: number
): { ok: boolean; reason?: 'oversized' | 'size_mismatch' | 'empty' } {
  if (actualBytes <= 0) {
    return { ok: false, reason: 'empty' };
  }
  const maxBytes = maxFileMb * 1024 * 1024;
  if (actualBytes > maxBytes) {
    return { ok: false, reason: 'oversized' };
  }
  if (reportedBytes > 0) {
    const ratioDiff = Math.abs(actualBytes - reportedBytes) / reportedBytes;
    if (ratioDiff > 0.2) {
      return { ok: false, reason: 'size_mismatch' };
    }
  }
  return { ok: true };
}

export interface EpubValidationResult {
  ok: boolean;
  reason?: string;
  entryCount?: number;
  uncompressedBytes?: number;
  spineCount?: number;
}

const MAX_EPUB_ENTRIES = 5000;
const MAX_EPUB_UNCOMPRESSED_BYTES = 500 * 1024 * 1024; // 500 MB zip-bomb cap

export function validateEpubBuffer(buffer: Buffer): EpubValidationResult {
  try {
    const zip = new AdmZip(buffer);
    const entries = zip.getEntries();
    if (entries.length === 0) {
      return { ok: false, reason: 'Empty zip archive' };
    }
    if (entries.length > MAX_EPUB_ENTRIES) {
      return { ok: false, reason: `Zip bomb guard: entry count ${entries.length} exceeds ${MAX_EPUB_ENTRIES}` };
    }

    let totalUncompressed = 0;
    for (const entry of entries) {
      const sz = entry.header?.size || 0;
      totalUncompressed += sz;
      if (totalUncompressed > MAX_EPUB_UNCOMPRESSED_BYTES) {
        return { ok: false, reason: 'Zip bomb guard: uncompressed size exceeds 500 MB' };
      }
    }

    const containerEntry = entries.find(
      (e) => e.entryName.toLowerCase() === 'meta-inf/container.xml'
    );
    if (!containerEntry) {
      return { ok: false, reason: 'Missing META-INF/container.xml' };
    }

    const containerXml = containerEntry.getData().toString('utf8');
    const fullPathMatch = containerXml.match(/full-path\s*=\s*["']([^"']+)["']/i);
    const opfPath = fullPathMatch ? fullPathMatch[1] : null;

    const opfEntry = opfPath
      ? entries.find((e) => e.entryName === opfPath || e.entryName.toLowerCase() === opfPath.toLowerCase())
      : entries.find((e) => e.entryName.toLowerCase().endsWith('.opf'));

    if (!opfEntry) {
      return { ok: false, reason: 'Missing OPF package document' };
    }

    const opfXml = opfEntry.getData().toString('utf8');
    const spineMatches = opfXml.match(/<(?:\w+:)?itemref\b[^>]*>/gi) || [];
    if (spineMatches.length === 0) {
      return { ok: false, reason: 'OPF spine contains zero items' };
    }

    return {
      ok: true,
      entryCount: entries.length,
      uncompressedBytes: totalUncompressed,
      spineCount: spineMatches.length,
    };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'Invalid EPUB archive',
    };
  }
}

export interface HotlinkCheckParams {
  hasValidToken: boolean;
  hostHeader?: string;
  forwardedHostHeader?: string;
  hostname?: string;
  refererHeader?: string;
  originHeader?: string;
  secFetchSite?: string;
  secFetchDest?: string;
  appUrl?: string;
  allowedHostsEnv?: string;
}

function addHostVariants(target: Set<string>, rawHost: string | undefined): void {
  if (!rawHost) return;
  for (const part of rawHost.split(',')) {
    const trimmed = part.trim().toLowerCase();
    if (!trimmed) continue;
    target.add(trimmed);
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx > 0 && !trimmed.startsWith('[')) {
      target.add(trimmed.slice(0, colonIdx));
    }
  }
}

function parseUrlHosts(rawUrl: string): { host: string; hostname: string } | null {
  try {
    const u = new URL(rawUrl);
    return {
      host: u.host.toLowerCase(),
      hostname: u.hostname.toLowerCase(),
    };
  } catch {
    return null;
  }
}

export function isAllowedPlatformOrigin(hostOrUrl: string): boolean {
  if (!hostOrUrl) return false;
  try {
    const raw = hostOrUrl.includes('://') ? new URL(hostOrUrl).hostname : hostOrUrl;
    const hostname = raw.trim().toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '0.0.0.0' ||
      hostname === '::1' ||
      hostname.endsWith('.google.com') ||
      hostname.endsWith('.google') ||
      hostname.endsWith('.corp.google.com') ||
      hostname.endsWith('.run.app')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isHotlinkRequestBlocked(params: HotlinkCheckParams): boolean {
  if (params.hasValidToken) {
    return false;
  }

  if (params.refererHeader) {
    const ref = parseUrlHosts(params.refererHeader);
    if (!ref) return true;
    if (isAllowedPlatformOrigin(ref.host) || isAllowedPlatformOrigin(ref.hostname)) {
      return false;
    }
    const allowedHosts = new Set<string>(['localhost', '127.0.0.1']);
    addHostVariants(allowedHosts, params.hostHeader);
    addHostVariants(allowedHosts, params.forwardedHostHeader);
    addHostVariants(allowedHosts, params.hostname);
    addHostVariants(allowedHosts, params.allowedHostsEnv);
    if (params.appUrl) {
      const parsedApp = parseUrlHosts(params.appUrl);
      if (parsedApp) {
        allowedHosts.add(parsedApp.host);
        allowedHosts.add(parsedApp.hostname);
      }
    }
    if (allowedHosts.has(ref.host) || allowedHosts.has(ref.hostname)) {
      return false;
    }
    return true;
  }

  if (params.originHeader && params.originHeader !== 'null') {
    const orig = parseUrlHosts(params.originHeader);
    if (!orig) return true;
    if (isAllowedPlatformOrigin(orig.host) || isAllowedPlatformOrigin(orig.hostname)) {
      return false;
    }
    const allowedHosts = new Set<string>(['localhost', '127.0.0.1']);
    addHostVariants(allowedHosts, params.hostHeader);
    addHostVariants(allowedHosts, params.forwardedHostHeader);
    addHostVariants(allowedHosts, params.hostname);
    addHostVariants(allowedHosts, params.allowedHostsEnv);
    if (params.appUrl) {
      const parsedApp = parseUrlHosts(params.appUrl);
      if (parsedApp) {
        allowedHosts.add(parsedApp.host);
        allowedHosts.add(parsedApp.hostname);
      }
    }
    if (allowedHosts.has(orig.host) || allowedHosts.has(orig.hostname)) {
      return false;
    }
    return true;
  }

  return false;
}


