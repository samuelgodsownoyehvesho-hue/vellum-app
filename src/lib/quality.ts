import type { BookFormat, BookRecord, FormatOption } from './types';

export const SPAM_TITLE_PATTERNS = [
  /\blitmir\b/i,
  /\bz-?lib\b/i,
  /\blibgen\b/i,
  /\bflibusta\b/i,
  /\[(pdf|epub|mobi|azw3|fb2)\]/i,
  /\(\d+\)\s*$/,
  /^\s*$/,
];

export function normalizeQuery(raw: string): string {
  if (!raw) return '';
  let q = raw.trim();
  // Strip hyphens from ISBN-10 / ISBN-13 patterns (e.g. 978-0-14-132490-6 -> 9780141324906)
  q = q.replace(/\b(\d{3})-(\d{1,5})-(\d{1,7})-(\d{1,7})-(\d|X)\b/gi, '$1$2$3$4$5');
  q = q.replace(/\b(\d{1,5})-(\d{1,7})-(\d{1,7})-(\d|X)\b/gi, '$1$2$3$4');
  // Collapse fancy quotes / punctuation that break search indexes
  q = q
    .replace(/[“”„‟]/g, '"')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[:;!?()[\]{}<>|\\/~`@#$%^&*+=_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return q;
}

export function loosenQuery(raw: string): string {
  const norm = normalizeQuery(raw);
  if (!norm) return '';
  const words = norm
    .replace(/['",.-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length > 1);
  if (words.length <= 2) return words.join(' ');
  // Drop short stop words and keep up to 4 most meaningful terms
  const stops = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'of', 'in', 'on', 'at', 'to', 'by', 'an', 'or', 'as']);
  const meaningful = words.filter((w) => !stops.has(w.toLowerCase()));
  const chosen = meaningful.length >= 2 ? meaningful : words;
  return chosen.slice(0, 4).join(' ');
}

export function normalizeFormat(ext: string | undefined | null): BookFormat {
  const clean = (ext || '').trim().toLowerCase().replace(/^\./, '');
  switch (clean) {
    case 'epub':
      return 'epub';
    case 'pdf':
      return 'pdf';
    case 'mobi':
      return 'mobi';
    case 'azw3':
    case 'azw':
      return 'azw3';
    case 'cbz':
      return 'cbz';
    case 'cbr':
      return 'cbr';
    case 'fb2':
      return 'fb2';
    case 'rtf':
      return 'rtf';
    case 'txt':
      return 'txt';
    case 'djvu':
      return 'djvu';
    default:
      return 'other';
  }
}

export function computeQualityScore(input: {
  title: string;
  author?: string;
  sizeBytes: number;
  pages: number;
  ext: BookFormat;
  coverExists?: boolean;
  year?: string;
  hasDuplicateMd5Metadata?: boolean;
}): number {
  let score = 50;
  const size = Number(input.sizeBytes) || 0;
  const pages = Number(input.pages) || 0;
  const title = (input.title || '').trim();

  if (size <= 0) {
    return 0;
  }

  // Penalise tiny stub/corrupt files (< 100 KB)
  if (size < 100 * 1024) {
    score -= 42;
  } else if (size < 250 * 1024) {
    score -= 10;
  } else {
    // Log scale reward for substantive books (0.25MB -> ~15MB)
    const mb = size / (1024 * 1024);
    score += Math.min(20, Math.round(Math.log10(Math.max(mb, 0.1) * 10) * 10));
  }

  // Weight pages and filesize together
  if (pages <= 0) {
    score -= 12;
  } else if (pages < 10) {
    score -= 18;
  } else {
    score += Math.min(18, Math.round(pages / 25));
  }

  // Penalise spammy / retitled / ALL CAPS titles
  if (title.length > 12 && title === title.toUpperCase() && /[A-Z]/.test(title)) {
    score -= 18;
  }
  for (const rx of SPAM_TITLE_PATTERNS) {
    if (rx.test(title)) {
      score -= 15;
    }
  }
  if (!input.author || input.author.trim().length < 2 || /unknown/i.test(input.author)) {
    score -= 8;
  }
  if (input.hasDuplicateMd5Metadata) {
    score -= 10;
  }

  // Format readability preference
  if (input.ext === 'epub') score += 14;
  else if (input.ext === 'pdf') score += 10;
  else if (input.ext === 'cbz' || input.ext === 'cbr') score += 9;
  else if (input.ext === 'mobi' || input.ext === 'azw3') score += 4;
  else if (input.ext === 'other' || input.ext === 'djvu') score -= 6;

  if (input.coverExists) score += 6;
  if (input.year && /^\d{4}$/.test(input.year.trim())) score += 4;

  return Math.max(0, Math.min(100, Math.round(score)));
}

const RTL_LANG_MAP: Record<string, { code: string; dir: 'rtl' | 'ltr' }> = {
  arabic: { code: 'ar', dir: 'rtl' },
  ar: { code: 'ar', dir: 'rtl' },
  ara: { code: 'ar', dir: 'rtl' },
  hebrew: { code: 'he', dir: 'rtl' },
  he: { code: 'he', dir: 'rtl' },
  iw: { code: 'he', dir: 'rtl' },
  heb: { code: 'he', dir: 'rtl' },
  persian: { code: 'fa', dir: 'rtl' },
  farsi: { code: 'fa', dir: 'rtl' },
  fa: { code: 'fa', dir: 'rtl' },
  fas: { code: 'fa', dir: 'rtl' },
  urdu: { code: 'ur', dir: 'rtl' },
  ur: { code: 'ur', dir: 'rtl' },
  urd: { code: 'ur', dir: 'rtl' },
  yiddish: { code: 'yi', dir: 'rtl' },
  yi: { code: 'yi', dir: 'rtl' },
  pashto: { code: 'ps', dir: 'rtl' },
  ps: { code: 'ps', dir: 'rtl' },
};

const LTR_LANG_MAP: Record<string, string> = {
  english: 'en',
  en: 'en',
  eng: 'en',
  spanish: 'es',
  es: 'es',
  spa: 'es',
  french: 'fr',
  fr: 'fr',
  fre: 'fr',
  fra: 'fr',
  german: 'de',
  de: 'de',
  ger: 'de',
  deu: 'de',
  russian: 'ru',
  ru: 'ru',
  rus: 'ru',
  italian: 'it',
  it: 'it',
  ita: 'it',
  portuguese: 'pt',
  pt: 'pt',
  por: 'pt',
  japanese: 'ja',
  ja: 'ja',
  jpn: 'ja',
  chinese: 'zh',
  zh: 'zh',
  chi: 'zh',
  zho: 'zh',
  korean: 'ko',
  ko: 'ko',
  kor: 'ko',
  dutch: 'nl',
  nl: 'nl',
  polish: 'pl',
  pl: 'pl',
  turkish: 'tr',
  tr: 'tr',
};

export function detectRtlAndLang(langRaw: string | undefined | null): {
  langCode: string;
  dir: 'ltr' | 'rtl';
} {
  const clean = (langRaw || 'en').trim().toLowerCase().split(/[,;/\s]+/)[0] || 'en';
  if (RTL_LANG_MAP[clean]) {
    return {
      langCode: RTL_LANG_MAP[clean].code,
      dir: RTL_LANG_MAP[clean].dir,
    };
  }
  if (LTR_LANG_MAP[clean]) {
    return { langCode: LTR_LANG_MAP[clean], dir: 'ltr' };
  }
  if (/^[a-z]{2}(-[a-z]{2})?$/i.test(clean)) {
    return { langCode: clean.toLowerCase(), dir: 'ltr' };
  }
  return { langCode: 'en', dir: 'ltr' };
}

export function sanitizeFilename(
  title: string,
  author: string | undefined,
  ext: string
): { filename: string; contentDispositionInline: string; contentDispositionAttachment: string } {
  const stripUnsafe = (s: string) =>
    s
      .replace(/\.\.[\\/]/g, '')
      .replace(/[/\\]/g, ' ')
      .replace(/[\x00-\x1f\x7f]/g, '')
      .replace(/["'`<>:|?*]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

  const cleanTitle = stripUnsafe(title || 'book') || 'book';
  const cleanAuthor = stripUnsafe(author || '');
  const cleanExt = (ext || 'bin').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';

  const base = cleanAuthor ? `${cleanTitle} - ${cleanAuthor}` : cleanTitle;
  const truncated = base.slice(0, 120).trim() || 'book';
  const utf8Name = `${truncated}.${cleanExt}`;
  const asciiFallback =
    utf8Name
      .normalize('NFKD')
      .replace(/[^\x20-\x7e]/g, '')
      .replace(/["\\]/g, '')
      .trim() || `book.${cleanExt}`;

  const encoded = encodeURIComponent(utf8Name)
    .replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

  return {
    filename: utf8Name,
    contentDispositionInline: `inline; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`,
    contentDispositionAttachment: `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`,
  };
}

function canonicalTitleKey(title: string, author: string): string {
  const normTitle = (title || '')
    .toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9\u0400-\u04ff\u0600-\u06ff]+/g, ' ')
    .trim();
  const normAuthor = (author || '')
    .toLowerCase()
    .split(/[,&;]+/)[0]
    .replace(/[^a-z0-9\u0400-\u04ff\u0600-\u06ff]+/g, ' ')
    .trim();
  return `${normTitle}::${normAuthor}`;
}

const FORMAT_READABILITY_RANK: Record<BookFormat, number> = {
  epub: 10,
  pdf: 9,
  cbz: 8,
  cbr: 7,
  fb2: 5,
  mobi: 4,
  azw3: 3,
  rtf: 2,
  txt: 1,
  djvu: 1,
  other: 0,
};

export function groupRecordsByTitle(records: BookRecord[]): BookRecord[] {
  const groups = new Map<string, BookRecord[]>();
  for (const rec of records) {
    const key =
      rec.source === 'libgen' && rec.editionId && rec.editionId !== '0'
        ? `ed:${rec.editionId}`
        : `ta:${canonicalTitleKey(rec.title, rec.author)}:${rec.source}`;
    const list = groups.get(key) || [];
    list.push(rec);
    groups.set(key, list);
  }

  const merged: BookRecord[] = [];
  for (const list of groups.values()) {
    // Deduplicate identical md5s inside group
    const byMd5 = new Map<string, BookRecord>();
    for (const item of list) {
      const existing = byMd5.get(item.md5);
      if (!existing || item.quality > existing.quality) {
        byMd5.set(item.md5, item);
      }
    }
    const unique = Array.from(byMd5.values());
    unique.sort((a, b) => {
      const qDiff = b.quality - a.quality;
      if (Math.abs(qDiff) > 5) return qDiff;
      const rDiff =
        (FORMAT_READABILITY_RANK[b.primaryExt] || 0) -
        (FORMAT_READABILITY_RANK[a.primaryExt] || 0);
      if (rDiff !== 0) return rDiff;
      return b.sizeBytes - a.sizeBytes;
    });

    const primary = { ...unique[0] };
    const formatMap = new Map<BookFormat, FormatOption>();
    for (const item of unique) {
      for (const f of item.formats) {
        const cur = formatMap.get(f.ext);
        if (!cur || f.quality > cur.quality) {
          formatMap.set(f.ext, f);
        }
      }
    }
    primary.formats = Array.from(formatMap.values()).sort(
      (a, b) =>
        (FORMAT_READABILITY_RANK[b.ext] || 0) - (FORMAT_READABILITY_RANK[a.ext] || 0) ||
        b.quality - a.quality
    );
    merged.push(primary);
  }

  merged.sort((a, b) => b.quality - a.quality || b.sizeBytes - a.sizeBytes);
  return merged;
}
