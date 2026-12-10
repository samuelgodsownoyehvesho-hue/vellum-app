import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import {
  extractComicPage,
  extractTextBookChapters,
  parseComicArchiveManifest,
} from './readers';

test('parseComicArchiveManifest and extractComicPage handle CBZ natural sort order', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vellum-cbz-test-'));
  const cbzPath = path.join(tmpDir, 'test.cbz');
  try {
    const zip = new AdmZip();
    zip.addFile('chapter1/page10.jpg', Buffer.from('img10'));
    zip.addFile('chapter1/page2.jpg', Buffer.from('img2'));
    zip.addFile('chapter1/page1.png', Buffer.from('img1'));
    zip.writeZip(cbzPath);

    const manifest = await parseComicArchiveManifest(cbzPath, 'cbz', 'testmd5cbz');
    assert.equal(manifest.format, 'cbz');
    assert.equal(manifest.pageCount, 3);
    assert.deepEqual(
      manifest.pages.map((p) => p.name),
      ['page1.png', 'page2.jpg', 'page10.jpg']
    );

    const page0 = await extractComicPage(cbzPath, 'cbz', 'testmd5cbz', 0);
    assert.ok(page0);
    assert.equal(page0.contentType, 'image/png');
    assert.equal(page0.buffer.toString('utf8'), 'img1');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('extractTextBookChapters parses FB2, RTF, and TXT and escapes untrusted script tags', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vellum-text-test-'));
  try {
    const fb2Path = path.join(tmpDir, 'book.fb2');
    fs.writeFileSync(
      fb2Path,
      `<?xml version="1.0" encoding="utf-8"?>
<FictionBook>
  <body>
    <section>
      <title><p>Prologue</p></title>
      <p>Hello &lt;script&gt;alert(1)&lt;/script&gt; world.</p>
    </section>
  </body>
</FictionBook>`
    );

    const fb2Res = await extractTextBookChapters(fb2Path, 'fb2', 'Test FB2');
    assert.equal(fb2Res.chapters.length, 1);
    assert.equal(fb2Res.chapters[0].title, 'Prologue');
    assert.ok(!fb2Res.chapters[0].pages[0].includes('<script>'));
    assert.ok(fb2Res.chapters[0].pages[0].includes('&lt;script&gt;'));

    const rtfPath = path.join(tmpDir, 'doc.rtf');
    fs.writeFileSync(
      rtfPath,
      '{\\rtf1\\ansi{\\fonttbl\\f0 Times;}\\pard Chapter 1\\par First paragraph with \\u8212?dash.\\par}'
    );
    const rtfRes = await extractTextBookChapters(rtfPath, 'rtf', 'Test RTF');
    assert.equal(rtfRes.chapters.length, 1);
    assert.ok(rtfRes.chapters[0].pages[0].includes('First paragraph'));

    const txtPath = path.join(tmpDir, 'plain.txt');
    fs.writeFileSync(txtPath, 'Chapter 1\n\nSome clean text <img onerror=alert(1)> here.');
    const txtRes = await extractTextBookChapters(txtPath, 'txt', 'Test TXT');
    assert.equal(txtRes.chapters.length, 1);
    assert.ok(!txtRes.chapters[0].pages[0].includes('<img'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
