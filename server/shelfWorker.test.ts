import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDlFallbackPayload,
  isShelfWorkerAllowedUrl,
  isValidCoverPathParts,
  parseAdsGetUrl,
} from './shelfWorker';

test('isShelfWorkerAllowedUrl allows only the five allowlisted hosts', () => {
  assert.ok(isShelfWorkerAllowedUrl('https://libgen.li/index.php?req=dune'));
  assert.ok(isShelfWorkerAllowedUrl('https://libgen.xyz/book/434e394a19610f9ec10f0652c722efec'));
  assert.ok(isShelfWorkerAllowedUrl('https://libgen.pw/book/434e394a19610f9ec10f0652c722efec'));
  assert.ok(isShelfWorkerAllowedUrl('https://randombook.org/book/434e394a19610f9ec10f0652c722efec'));
  assert.ok(isShelfWorkerAllowedUrl('https://covers.openlibrary.org/b/id/8231856-M.jpg'));

  assert.equal(isShelfWorkerAllowedUrl('https://evil.example.com/payload'), null);
  assert.equal(isShelfWorkerAllowedUrl('http://127.0.0.1:3000/api/health'), null);
  assert.equal(isShelfWorkerAllowedUrl('http://169.254.169.254/latest/meta-data'), null);
  assert.equal(isShelfWorkerAllowedUrl('https://user:pass@libgen.li/index.php'), null);
  assert.equal(isShelfWorkerAllowedUrl('file:///etc/passwd'), null);
});

test('parseAdsGetUrl extracts get.php URL with raw ampersand or &amp;', () => {
  const rawHtml = `<a href="get.php?md5=434e394a19610f9ec10f0652c722efec&key=ABC123xyz">GET</a>`;
  assert.equal(
    parseAdsGetUrl(rawHtml),
    'https://libgen.li/get.php?md5=434e394a19610f9ec10f0652c722efec&key=ABC123xyz'
  );

  const escapedHtml = `<a href="https://libgen.li/get.php?md5=434E394A19610F9EC10F0652C722EFEC&amp;key=Z9_test-1">GET</a>`;
  assert.equal(
    parseAdsGetUrl(escapedHtml),
    'https://libgen.li/get.php?md5=434e394a19610f9ec10f0652c722efec&key=Z9_test-1'
  );

  assert.equal(parseAdsGetUrl('<html><body>Rate limited</body></html>'), null);
});

test('buildDlFallbackPayload returns three mirror links and ads.php link', () => {
  const payload = buildDlFallbackPayload('bogus', 'invalid_md5');
  assert.deepEqual(payload.fallback, [
    'https://libgen.xyz/book/bogus',
    'https://libgen.pw/book/bogus',
    'https://randombook.org/book/bogus',
  ]);
  assert.equal(payload.adsUrl, 'https://libgen.li/ads.php?md5=bogus');
});

test('isValidCoverPathParts blocks directory traversal and non-image extensions', () => {
  assert.equal(isValidCoverPathParts('6541000', '5bb1e367a73856dc457691310e7b074f.jpg'), true);
  assert.equal(isValidCoverPathParts('6541000', '../secret.jpg'), false);
  assert.equal(isValidCoverPathParts('6541000', 'shell.php'), false);
  assert.equal(isValidCoverPathParts('..', 'cover.jpg'), false);
});
