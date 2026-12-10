import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import * as cheerio from 'cheerio';
import { createExtractorFromFile } from 'node-unrar-js';
import { CACHE_ROOT } from './cache';

export interface ComicPageEntry {
  index: number;
  name: string;
  url: string;
}

export interface ComicManifest {
  md5: string;
  format: 'cbz' | 'cbr';
  pageCount: number;
  pages: ComicPageEntry[];
}

export interface TextBookChapter {
  title: string;
  pages: string[];
}

export interface TextBookResult {
  title: string;
  format: string;
  chapters: TextBookChapter[];
}

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp)$/i;
const CBR_EXTRACT_ROOT = path.join(CACHE_ROOT, 'cbr');
const cbrLocks = new Map<string, Promise<ComicPageEntry[]>>();

function imageContentType(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.bmp':
      return 'image/bmp';
    default:
      return 'image/jpeg';
  }
}

async function ensureCbrExtracted(filePath: string, md5: string): Promise<ComicPageEntry[]> {
  const cleanMd5 = md5.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const extractDir = path.join(CBR_EXTRACT_ROOT, cleanMd5);
  const manifestPath = path.join(extractDir, '_manifest.json');

  if (fs.existsSync(manifestPath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ComicPageEntry[];
      if (Array.isArray(saved) && saved.length > 0) {
        return saved;
      }
    } catch {
      // Re-extract below if manifest corrupted
    }
  }

  const existingLock = cbrLocks.get(cleanMd5);
  if (existingLock) return existingLock;

  const task = (async () => {
    fs.mkdirSync(extractDir, { recursive: true });

    const listExtractor = await createExtractorFromFile({ filepath: filePath, targetPath: extractDir });
    const fileList = listExtractor.getFileList();
    const imageHeaders = Array.from(fileList.fileHeaders)
      .filter((h) => !h.flags.directory && IMAGE_EXT_RE.test(h.name))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    if (imageHeaders.length === 0) {
      throw new Error('No readable image pages found inside CBR archive.');
    }

    const nameMap = new Map<string, string>();
    const pages: ComicPageEntry[] = [];
    imageHeaders.forEach((h, idx) => {
      const ext = path.extname(h.name).toLowerCase() || '.jpg';
      const safeRelName = `${String(idx).padStart(5, '0')}${ext}`;
      nameMap.set(h.name, safeRelName);
      pages.push({
        index: idx,
        name: path.basename(h.name),
        url: `/api/cbz/${encodeURIComponent(cleanMd5)}/page/${idx}`,
      });
    });

    const extractor = await createExtractorFromFile({
      filepath: filePath,
      targetPath: extractDir,
      filenameTransform: (filename: string) => nameMap.get(filename) || `_skip_${crypto.randomUUID()}`,
    });

    const extracted = extractor.extract({
      files: (header) => nameMap.has(header.name),
    });
    // Exhaust generator completely so WASM closes archive handle cleanly
    for (const _item of extracted.files) {
      // files written to extractDir by ExtractorFile
    }

    fs.writeFileSync(manifestPath, JSON.stringify(pages));
    return pages;
  })();

  cbrLocks.set(cleanMd5, task);
  try {
    return await task;
  } finally {
    cbrLocks.delete(cleanMd5);
  }
}

export async function parseComicArchiveManifest(
  filePath: string,
  ext: string,
  md5: string
): Promise<ComicManifest> {
  const cleanMd5 = md5.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const cleanExt = ext.toLowerCase();

  if (cleanExt === 'cbr') {
    const pages = await ensureCbrExtracted(filePath, cleanMd5);
    return {
      md5: cleanMd5,
      format: 'cbr',
      pageCount: pages.length,
      pages,
    };
  }

  const zip = new AdmZip(filePath);
  const imageEntries = zip
    .getEntries()
    .filter((e) => !e.isDirectory && IMAGE_EXT_RE.test(e.entryName))
    .sort((a, b) => a.entryName.localeCompare(b.entryName, undefined, { numeric: true }));

  if (imageEntries.length === 0) {
    throw new Error('No readable image pages found inside CBZ archive.');
  }

  return {
    md5: cleanMd5,
    format: 'cbz',
    pageCount: imageEntries.length,
    pages: imageEntries.map((e, idx) => ({
      index: idx,
      name: path.basename(e.entryName),
      url: `/api/cbz/${encodeURIComponent(cleanMd5)}/page/${idx}`,
    })),
  };
}

export async function extractComicPage(
  filePath: string,
  ext: string,
  md5: string,
  index: number
): Promise<{ buffer: Buffer; contentType: string } | null> {
  const cleanMd5 = md5.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const cleanExt = ext.toLowerCase();

  if (cleanExt === 'cbr') {
    const pages = await ensureCbrExtracted(filePath, cleanMd5);
    const page = pages[index];
    if (!page) return null;

    const extractDir = path.join(CBR_EXTRACT_ROOT, cleanMd5);
    const pageExt = path.extname(page.name).toLowerCase() || '.jpg';
    const targetFile = path.resolve(extractDir, `${String(index).padStart(5, '0')}${pageExt}`);
    if (!targetFile.startsWith(extractDir + path.sep) || !fs.existsSync(targetFile)) {
      return null;
    }
    return {
      buffer: fs.readFileSync(targetFile),
      contentType: imageContentType(page.name),
    };
  }

  const zip = new AdmZip(filePath);
  const imageEntries = zip
    .getEntries()
    .filter((e) => !e.isDirectory && IMAGE_EXT_RE.test(e.entryName))
    .sort((a, b) => a.entryName.localeCompare(b.entryName, undefined, { numeric: true }));

  const entry = imageEntries[index];
  if (!entry) return null;
  return {
    buffer: entry.getData(),
    contentType: imageContentType(entry.entryName),
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function paginateBlocks(blocks: string[], maxChars = 2200): string[] {
  const pages: string[] = [];
  let buf = '';
  let charCount = 0;

  for (const block of blocks) {
    const textLen = block.replace(/<[^>]+>/g, '').length;
    if (charCount > 0 && charCount + textLen > maxChars) {
      pages.push(buf);
      buf = block;
      charCount = textLen;
    } else {
      buf += block;
      charCount += textLen;
    }
  }
  if (buf) pages.push(buf);
  return pages.length > 0 ? pages : ['<p>No readable text in section.</p>'];
}

function splitPlainTextIntoChapters(rawText: string, fallbackTitle: string): TextBookChapter[] {
  const cleanText = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const rawParagraphs = cleanText
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (rawParagraphs.length === 0) {
    return [{ title: fallbackTitle, pages: ['<p>Empty text document.</p>'] }];
  }

  const chapters: TextBookChapter[] = [];
  let currentTitle = fallbackTitle || 'Section 1';
  let currentBlocks: string[] = [];
  let currentChars = 0;

  const isHeading = (p: string) =>
    p.length < 90 && /^(chapter|part|book|prologue|epilogue|section|\d+\.)\b/i.test(p);

  for (const para of rawParagraphs) {
    if ((isHeading(para) && currentBlocks.length > 3) || currentChars > 14_000) {
      chapters.push({
        title: currentTitle,
        pages: paginateBlocks(currentBlocks),
      });
      currentBlocks = [];
      currentChars = 0;
      currentTitle = isHeading(para) ? para : `Section ${chapters.length + 1}`;
    }

    if (isHeading(para) && currentBlocks.length === 0) {
      currentTitle = para;
      currentBlocks.push(`<h2>${escapeHtml(para)}</h2>`);
    } else {
      const safeHtml = escapeHtml(para).replace(/\n/g, '<br/>');
      currentBlocks.push(`<p>${safeHtml}</p>`);
    }
    currentChars += para.length;
  }

  if (currentBlocks.length > 0) {
    chapters.push({
      title: currentTitle,
      pages: paginateBlocks(currentBlocks),
    });
  }

  return chapters;
}

function parseFb2ToChapters(buf: Buffer, fallbackTitle: string): TextBookChapter[] {
  let xmlStr: string;
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    const zip = new AdmZip(buf);
    const fb2Entry =
      zip.getEntries().find((e) => !e.isDirectory && /\.fb2$/i.test(e.entryName)) ||
      zip.getEntries().find((e) => !e.isDirectory);
    if (!fb2Entry) throw new Error('Zipped FB2 archive has no readable entry.');
    xmlStr = fb2Entry.getData().toString('utf8');
  } else {
    xmlStr = buf.toString('utf8');
  }

  const $ = cheerio.load(xmlStr, { xmlMode: true });
  const chapters: TextBookChapter[] = [];

  const renderSection = (el: cheerio.Cheerio<any>, idx: number): TextBookChapter | null => {
    const blocks: string[] = [];
    const titleEl = el.children('title').first();
    const chTitle = titleEl.text().replace(/\s+/g, ' ').trim() || `Chapter ${idx + 1}`;
    if (titleEl.length > 0) {
      blocks.push(`<h2>${escapeHtml(chTitle)}</h2>`);
    }

    el.children().each((_, child) => {
      const tag = (child as { tagName?: string }).tagName?.toLowerCase() || '';
      if (tag === 'title' || tag === 'section') return;
      const node = $(child);
      if (tag === 'subtitle') {
        const t = node.text().trim();
        if (t) blocks.push(`<h3>${escapeHtml(t)}</h3>`);
      } else if (tag === 'epigraph' || tag === 'cite' || tag === 'poem') {
        const t = node.text().trim();
        if (t) blocks.push(`<blockquote>${escapeHtml(t).replace(/\n/g, '<br/>')}</blockquote>`);
      } else if (tag === 'empty-line') {
        blocks.push('<p>&nbsp;</p>');
      } else {
        const t = node.text().replace(/\s+/g, ' ').trim();
        if (t) blocks.push(`<p>${escapeHtml(t)}</p>`);
      }
    });

    if (blocks.length === 0) return null;
    return { title: chTitle, pages: paginateBlocks(blocks) };
  };

  $('body').first().find('section').each((idx, sec) => {
    const secNode = $(sec);
    // Only render leaf sections or sections with direct paragraphs
    if (secNode.children('p, subtitle, epigraph, poem').length > 0 || secNode.children('section').length === 0) {
      const ch = renderSection(secNode, idx);
      if (ch) chapters.push(ch);
    }
  });

  if (chapters.length === 0) {
    const text = $('body').text();
    return splitPlainTextIntoChapters(text, fallbackTitle);
  }
  return chapters;
}

function parseRtfToText(buf: Buffer): string {
  const input = buf.toString('latin1');
  const skipDestinations = new Set([
    'fonttbl',
    'colortbl',
    'stylesheet',
    'info',
    'pict',
    'object',
    'header',
    'footer',
    'headerl',
    'headerr',
    'headerf',
    'footerl',
    'footerr',
    'footerf',
    'footnote',
    'listtable',
    'listoverridetable',
    'rsidtbl',
    'xmlnstbl',
    'latentstyles',
    'themedata',
    'colorschememapping',
  ]);

  const stack: Array<{ uc: number; ignorable: boolean }> = [{ uc: 1, ignorable: false }];
  const out: string[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    const top = stack[stack.length - 1];

    if (ch === '{') {
      stack.push({ uc: top.uc, ignorable: top.ignorable });
      i += 1;
      continue;
    }
    if (ch === '}') {
      if (stack.length > 1) stack.pop();
      i += 1;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }

    if (ch === '\\') {
      i += 1;
      if (i >= input.length) break;
      const next = input[i];

      if (next === '*' ) {
        top.ignorable = true;
        i += 1;
        continue;
      }
      if (next === "'" && i + 2 < input.length) {
        const hex = input.slice(i + 1, i + 3);
        const code = parseInt(hex, 16);
        if (!top.ignorable && Number.isFinite(code)) {
          out.push(String.fromCharCode(code));
        }
        i += 3;
        continue;
      }
      if (next === '\\' || next === '{' || next === '}') {
        if (!top.ignorable) out.push(next);
        i += 1;
        continue;
      }
      if (next === '~') {
        if (!top.ignorable) out.push(' ');
        i += 1;
        continue;
      }
      if (next === '\n' || next === '\r') {
        if (!top.ignorable) out.push('\n\n');
        i += 1;
        continue;
      }

      // Control word
      const wordMatch = input.slice(i, i + 48).match(/^([a-zA-Z]+)(-?\d+)? ?/);
      if (wordMatch) {
        const word = wordMatch[1];
        const arg = wordMatch[2] ? parseInt(wordMatch[2], 10) : null;
        i += wordMatch[0].length;

        if (skipDestinations.has(word)) {
          top.ignorable = true;
          continue;
        }
        if (word === 'uc' && arg !== null) {
          top.uc = arg;
          continue;
        }
        if (word === 'u' && arg !== null) {
          const code = arg < 0 ? arg + 65536 : arg;
          if (!top.ignorable) out.push(String.fromCharCode(code));
          // Skip top.uc ANSI fallback chars
          let skipped = 0;
          while (skipped < top.uc && i < input.length) {
            if (input[i] === '\\' && input[i + 1] === "'") {
              i += 4;
            } else if (input[i] === '{' || input[i] === '}') {
              break;
            } else {
              i += 1;
            }
            skipped += 1;
          }
          continue;
        }
        if (!top.ignorable) {
          if (word === 'par' || word === 'sect' || word === 'page') {
            out.push('\n\n');
          } else if (word === 'line') {
            out.push('\n');
          } else if (word === 'tab') {
            out.push('    ');
          } else if (word === 'emdash') {
            out.push('—');
          } else if (word === 'endash') {
            out.push('–');
          } else if (word === 'lquote' || word === 'rquote') {
            out.push("'");
          } else if (word === 'ldblquote' || word === 'rdblquote') {
            out.push('"');
          }
        }
        continue;
      }
      i += 1;
      continue;
    }

    if (!top.ignorable) {
      out.push(ch);
    }
    i += 1;
  }

  return out.join('');
}

function decompressPalmDoc(buf: Buffer): Buffer {
  const out: number[] = [];
  let i = 0;
  while (i < buf.length) {
    const c = buf[i++];
    if (c === 0) {
      out.push(0);
    } else if (c >= 1 && c <= 8) {
      for (let j = 0; j < c && i < buf.length; j++) {
        out.push(buf[i++]);
      }
    } else if (c >= 0x09 && c <= 0x7f) {
      out.push(c);
    } else if (c >= 0x80 && c <= 0xbf) {
      if (i >= buf.length) break;
      const next = buf[i++];
      const combined = (c << 8) | next;
      const dist = (combined >> 3) & 0x7ff;
      const len = (combined & 0x07) + 3;
      if (dist > 0 && dist <= out.length) {
        for (let k = 0; k < len; k++) {
          out.push(out[out.length - dist]);
        }
      }
    } else {
      // 0xc0..0xff: space + (c ^ 0x80)
      out.push(0x20);
      out.push(c ^ 0x80);
    }
  }
  return Buffer.from(out);
}

function stripMobiTrailingEntries(rec: Buffer, extraFlags: number): Buffer {
  let end = rec.length;
  // Bit 1..15 multibyte flags
  for (let bit = 1; bit < 16; bit++) {
    if ((extraFlags & (1 << bit)) !== 0 && end > 0) {
      // Variable-width integer backward from end
      let size = 0;
      let shift = 0;
      while (end > 0) {
        const b = rec[--end];
        size |= (b & 0x7f) << shift;
        shift += 7;
        if ((b & 0x80) !== 0) break;
      }
      if (size > 0 && size <= end) {
        end -= size - 1;
      }
    }
  }
  if ((extraFlags & 1) !== 0 && end > 0) {
    const overlapCount = (rec[end - 1] & 0x03) + 1;
    end = Math.max(0, end - overlapCount);
  }
  return rec.subarray(0, end);
}

function parseMobiToChapters(buf: Buffer, fallbackTitle: string): TextBookChapter[] {
  if (buf.length < 96) {
    throw new Error('MOBI file too short.');
  }
  const numRecords = buf.readUInt16BE(76);
  if (numRecords < 2 || 78 + numRecords * 8 > buf.length) {
    throw new Error('Invalid PalmDB record header in MOBI file.');
  }

  const offsets: number[] = [];
  for (let r = 0; r < numRecords; r++) {
    offsets.push(buf.readUInt32BE(78 + r * 8));
  }
  offsets.push(buf.length);

  const rec0 = buf.subarray(offsets[0], offsets[1]);
  if (rec0.length < 16) throw new Error('Invalid MOBI record 0 header.');

  const compression = rec0.readUInt16BE(0);
  const textRecordCount = Math.min(numRecords - 1, rec0.readUInt16BE(8));
  const encodingCode = rec0.length >= 32 ? rec0.readUInt32BE(28) : 65001;
  const mobiHeaderLen = rec0.length >= 24 ? rec0.readUInt32BE(20) : 0;
  const extraFlags = mobiHeaderLen >= 228 && rec0.length >= 244 ? rec0.readUInt16BE(242) : 0;

  if (compression === 17480) {
    throw new Error('This AZW3/MOBI uses Huff/CDIC dictionary compression. Please use 1-Click Download to read in Kindle/Calibre.');
  }

  const chunks: Buffer[] = [];
  for (let i = 1; i <= textRecordCount; i++) {
    const start = offsets[i];
    const end = Math.min(buf.length, offsets[i + 1] ?? buf.length);
    if (start >= end) continue;
    let recBuf = buf.subarray(start, end);
    if (extraFlags !== 0) {
      recBuf = stripMobiTrailingEntries(recBuf, extraFlags);
    }
    if (compression === 2) {
      recBuf = decompressPalmDoc(recBuf);
    }
    chunks.push(recBuf);
  }

  const fullTextBuf = Buffer.concat(chunks);
  const decoded = fullTextBuf.toString(encodingCode === 1252 ? 'latin1' : 'utf8');

  // Strip raw HTML safely via cheerio
  const $ = cheerio.load(decoded);
  $('script, style, iframe, object, embed, form').remove();

  const sections = decoded.split(/<mbp:pagebreak\s*\/?>/i);
  const chapters: TextBookChapter[] = [];

  for (let idx = 0; idx < sections.length; idx++) {
    const secHtml = sections[idx];
    const $sec = cheerio.load(secHtml);
    $sec('script, style, iframe, object, embed, form').remove();
    const blocks: string[] = [];
    let chTitle =
      $sec('h1, h2, h3, b, strong').first().text().replace(/\s+/g, ' ').trim().slice(0, 80) ||
      `Section ${chapters.length + 1}`;

    $sec('h1, h2, h3, h4, p, blockquote, div').each((_, el) => {
      const node = $sec(el);
      if (node.find('p, div, h1, h2, h3').length > 0 && (el as { tagName?: string }).tagName === 'div') {
        return;
      }
      const txt = node.text().replace(/\s+/g, ' ').trim();
      if (!txt) return;
      const tag = (el as { tagName?: string }).tagName?.toLowerCase() || 'p';
      if (tag === 'h1' || tag === 'h2') {
        blocks.push(`<h2>${escapeHtml(txt)}</h2>`);
      } else if (tag === 'h3' || tag === 'h4') {
        blocks.push(`<h3>${escapeHtml(txt)}</h3>`);
      } else if (tag === 'blockquote') {
        blocks.push(`<blockquote>${escapeHtml(txt)}</blockquote>`);
      } else {
        blocks.push(`<p>${escapeHtml(txt)}</p>`);
      }
    });

    if (blocks.length === 0) {
      const fallbackTxt = $sec.root().text().replace(/\s+/g, ' ').trim();
      if (fallbackTxt) {
        blocks.push(`<p>${escapeHtml(fallbackTxt)}</p>`);
      }
    }

    if (blocks.length > 0) {
      if (chapters.length === 0 && chTitle === 'Section 1') {
        chTitle = fallbackTitle || 'Start';
      }
      chapters.push({
        title: chTitle,
        pages: paginateBlocks(blocks),
      });
    }
  }

  if (chapters.length === 0) {
    return splitPlainTextIntoChapters($.root().text(), fallbackTitle);
  }
  return chapters;
}

export async function extractTextBookChapters(
  filePath: string,
  ext: string,
  fallbackTitle = 'Edition'
): Promise<TextBookResult> {
  const cleanExt = ext.toLowerCase().trim();
  const buf = fs.readFileSync(filePath);

  if (cleanExt === 'fb2') {
    return {
      title: fallbackTitle,
      format: 'fb2',
      chapters: parseFb2ToChapters(buf, fallbackTitle),
    };
  }

  if (cleanExt === 'rtf') {
    const plain = parseRtfToText(buf);
    return {
      title: fallbackTitle,
      format: 'rtf',
      chapters: splitPlainTextIntoChapters(plain, fallbackTitle),
    };
  }

  if (cleanExt === 'mobi' || cleanExt === 'azw3') {
    return {
      title: fallbackTitle,
      format: cleanExt,
      chapters: parseMobiToChapters(buf, fallbackTitle),
    };
  }

  // Plain text / fallback
  const utf8 = buf.toString('utf8');
  return {
    title: fallbackTitle,
    format: cleanExt || 'txt',
    chapters: splitPlainTextIntoChapters(utf8, fallbackTitle),
  };
}
