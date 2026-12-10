import test from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import {
  doesSniffMatchExtension,
  isAllowedHost,
  isHotlinkRequestBlocked,
  isHtmlPayload,
  sniffMagicBytes,
  validateEpubBuffer,
  validateFileSize,
} from './validation';

test('sniffMagicBytes detects EPUB/ZIP, PDF, MOBI, RTF, FB2, CBR, HTML', () => {
  assert.equal(sniffMagicBytes(Buffer.from('PK\x03\x04rest')), 'zip');
  assert.equal(sniffMagicBytes(Buffer.from('%PDF-1.7\n')), 'pdf');
  assert.equal(sniffMagicBytes(Buffer.from('{\\rtf1\\ansi')), 'rtf');
  assert.equal(sniffMagicBytes(Buffer.from('<?xml version="1.0"?><FictionBook>')), 'fb2');
  assert.equal(sniffMagicBytes(Buffer.from('Rar!\x1a\x07\x00')), 'rar');
  assert.equal(sniffMagicBytes(Buffer.from('<!DOCTYPE html><html><body>Cloudflare</body></html>')), 'html');

  const mobiBuf = Buffer.alloc(128, 0);
  mobiBuf.write('BOOKMOBI', 60, 'ascii');
  assert.equal(sniffMagicBytes(mobiBuf), 'mobi');
});

test('isHtmlPayload rejects text/html responses even when HTTP 200', () => {
  assert.equal(isHtmlPayload(Buffer.from('<html><head><title>Just a moment...</title></head></html>'), 'application/epub+zip'), true);
  assert.equal(isHtmlPayload(Buffer.from('PK\x03\x04valid'), 'text/html'), true);
  assert.equal(isHtmlPayload(Buffer.from('PK\x03\x04valid'), 'application/epub+zip'), false);
});

test('doesSniffMatchExtension rejects mislabeled files', () => {
  assert.equal(doesSniffMatchExtension('zip', 'epub'), true);
  assert.equal(doesSniffMatchExtension('pdf', 'epub'), false);
  assert.equal(doesSniffMatchExtension('html', 'pdf'), false);
});

test('validateFileSize enforces MAX_FILE_MB and 20% tolerance', () => {
  assert.equal(validateFileSize(160_000, 160_524, 150).ok, true);
  assert.equal(validateFileSize(200 * 1024 * 1024, 200 * 1024 * 1024, 150).reason, 'oversized');
  assert.equal(validateFileSize(10_000, 1_000_000, 150).reason, 'size_mismatch');
});

test('validateEpubBuffer confirms META-INF/container.xml and spine items', () => {
  const zip = new AdmZip();
  zip.addFile(
    'META-INF/container.xml',
    Buffer.from(
      '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>'
    )
  );
  zip.addFile(
    'OEBPS/content.opf',
    Buffer.from('<package><spine><itemref idref="ch1"/></spine></package>')
  );
  const ok = validateEpubBuffer(zip.toBuffer());
  assert.equal(ok.ok, true);
  assert.equal(ok.spineCount, 1);

  const badZip = new AdmZip();
  badZip.addFile('hello.txt', Buffer.from('not an epub'));
  const bad = validateEpubBuffer(badZip.toBuffer());
  assert.equal(bad.ok, false);
});

test('isAllowedHost blocks SSRF private/loopback targets and allows trusted mirrors', () => {
  assert.equal(isAllowedHost('https://libgen.li/ads.php?md5=abc'), true);
  assert.equal(isAllowedHost('https://cdn3.booksdl.lc/get.php?md5=abc&key=123'), true);
  assert.equal(isAllowedHost('https://gutendex.com/books?search=test'), true);
  assert.equal(isAllowedHost('http://127.0.0.1:8080/secret'), false);
  assert.equal(isAllowedHost('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isAllowedHost('http://10.0.0.5/internal'), false);
  assert.equal(isAllowedHost('file:///etc/passwd'), false);
});

test('isHotlinkRequestBlocked allows preview Nginx proxy and iframe requests while blocking third-party hotlinks', () => {
  // Preview proxy overwrites Host to localhost:3000 while sending X-Forwarded-Host and iframe Sec-Fetch-Site=cross-site
  assert.equal(
    isHotlinkRequestBlocked({
      hasValidToken: false,
      hostHeader: 'localhost:3000',
      forwardedHostHeader: 'ais-dev-example.run.app',
      refererHeader: 'https://ais-dev-example.run.app/',
      secFetchSite: 'cross-site',
      secFetchDest: 'document',
    }),
    false
  );

  // APP_URL match even without X-Forwarded-Host
  assert.equal(
    isHotlinkRequestBlocked({
      hasValidToken: false,
      hostHeader: 'localhost:3000',
      refererHeader: 'https://ais-dev-example.run.app/read/abc',
      appUrl: 'https://ais-dev-example.run.app',
    }),
    false
  );

  // Valid signed token always allowed even with external referer
  assert.equal(
    isHotlinkRequestBlocked({
      hasValidToken: true,
      hostHeader: 'localhost:3000',
      refererHeader: 'https://thirdparty.example.com/',
    }),
    false
  );

  // AI Studio iframe container referers (aistudio.google.com, makersuite.google.com, corp.google.com)
  assert.equal(
    isHotlinkRequestBlocked({
      hasValidToken: false,
      hostHeader: 'localhost:3000',
      refererHeader: 'https://aistudio.google.com/',
      secFetchSite: 'cross-site',
      secFetchDest: 'document',
    }),
    false
  );

  assert.equal(
    isHotlinkRequestBlocked({
      hasValidToken: false,
      hostHeader: 'localhost:3000',
      originHeader: 'https://aistudio.google.com',
      secFetchSite: 'cross-site',
    }),
    false
  );

  // Direct browser download without referer
  assert.equal(
    isHotlinkRequestBlocked({
      hasValidToken: false,
      hostHeader: 'localhost:3000',
    }),
    false
  );

  // External unsigned hotlinker is blocked
  assert.equal(
    isHotlinkRequestBlocked({
      hasValidToken: false,
      hostHeader: 'localhost:3000',
      forwardedHostHeader: 'ais-dev-example.run.app',
      refererHeader: 'https://evil-leecher.example.com/books',
    }),
    true
  );
});


