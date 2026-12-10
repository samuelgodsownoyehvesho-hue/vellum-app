import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMirrorLinksForMd5,
  computeKeylessCoverUrl,
  extractIsbn13,
  parseSearchIndexHtml,
} from './crawler';

test('extractIsbn13 extracts hyphenated or plain 13-digit ISBNs', () => {
  assert.equal(extractIsbn13('ISBN 978-0-14-312774-1 Penguin'), '9780143127741');
  assert.equal(extractIsbn13('No isbn here'), '');
});

test('computeKeylessCoverUrl derives floor(id/1000)*1000 cover path cleanly', () => {
  assert.equal(
    computeKeylessCoverUrl({
      md5: '5bb1e367a73856dc457691310e7b074f',
      coverExists: '1',
      libgenId: '6541063',
    }),
    '/cover/6541000/5bb1e367a73856dc457691310e7b074f.jpg'
  );
  assert.equal(
    computeKeylessCoverUrl({
      md5: 'e0d1e178d828288622b7ee6b8dc4dfbe',
      coverExists: '1',
      comicsId: '913537',
    }),
    '/cover/913000/e0d1e178d828288622b7ee6b8dc4dfbe.jpg'
  );
  assert.equal(
    computeKeylessCoverUrl({
      md5: '00000000000000000000000000000000',
      coverExists: '0',
      libgenId: '12345',
    }),
    ''
  );
});

test('buildMirrorLinksForMd5 emits 5 mirror links per md5', () => {
  const md5 = '434e394a19610f9ec10f0652c722efec';
  const rows = buildMirrorLinksForMd5(md5);
  assert.equal(rows.length, 5);
  assert.equal(rows[0].host, 'libgen.li');
  assert.equal(rows[0].url, `https://libgen.li/ads.php?md5=${md5}`);
});

test('parseSearchIndexHtml extracts file IDs, edition IDs, ISBN13, and series titles', () => {
  const sampleHtml = `
    <table id="tablelibgen"><tbody>
      <tr>
        <td><a href="series.php?id=10">Cosmere</a> <a href="edition.php?id=555">Mistborn</a> 978-0-441-10402-4 <a href="file.php?id=123456">file</a></td>
        <td>Brandon Sanderson</td>
        <td>Tor Books</td>
        <td>2006</td>
        <td>English</td>
        <td>541</td>
        <td>5 MB</td>
        <td>epub</td>
      </tr>
    </tbody></table>
  `;
  const parsed = parseSearchIndexHtml(sampleHtml);
  assert.deepEqual(parsed.ids, ['123456']);
  const hint = parsed.hints.get('123456');
  assert.equal(hint?.editionId, '555');
  assert.equal(hint?.title, 'Cosmere: Mistborn');
  assert.equal(hint?.isbn13, '9780441104024');
  assert.equal(hint?.ext, 'epub');
});
