import * as cheerio from 'cheerio';
import {
  computeQualityScore,
  detectRtlAndLang,
  groupRecordsByTitle,
  loosenQuery,
  normalizeFormat,
  normalizeQuery,
} from '../src/lib/quality';
import {
  CATEGORIES,
  type BookFormat,
  type BookRecord,
  type FormatOption,
} from '../src/lib/types';
import {
  getSearchCache,
  getStoredBookRow,
  recordBookFailAttempt,
  rowToBookRecord,
  setSearchCache,
  upsertBook,
} from './db';
import { egressFetch, getOrderedMirrors, refreshMirrorMonitor } from './egress';
import { logEvent } from './logger';

interface LibgenFileJson {
  md5?: string;
  pages?: string;
  archive_files_pic_count?: string;
  archive_files_count?: string;
  time_added?: string;
  cover_exists?: string;
  filesize?: string;
  extension?: string;
  locator?: string;
  broken?: string;
  libgen_topic?: string;
  editions?: Record<string, { e_id?: string }>;
}

interface LibgenEditionJson {
  title?: string;
  series_name?: string;
  author?: string;
  publisher?: string;
  year?: string;
  pages?: string;
  cover_url?: string;
  cover_exists?: string;
  files?: Record<string, { f_id?: string; md5?: string }>;
}

interface RowScrapeHint {
  fileId: string;
  editionId?: string;
  md5?: string;
  title?: string;
  author?: string;
  publisher?: string;
  year?: string;
  language?: string;
  pages?: number;
  ext?: string;
}

const SEARCH_CACHE_TTL_MS = 15 * 60 * 1000; // 15 min
const CATEGORY_CACHE_TTL_MS = 30 * 60 * 1000; // 30 min

export async function resolveGetLink(
  mirror: string,
  md5: string
): Promise<{
  getUrl: string | null;
  coverPath: string | null;
  title?: string;
  author?: string;
  publisher?: string;
  year?: string;
}> {
  const adsUrl = `https://${mirror}/ads.php?md5=${encodeURIComponent(md5)}`;
  const resp = await egressFetch(adsUrl, {
    originHost: mirror,
    timeoutMs: 10_000,
    maxRetries: 1,
    md5,
    stage: 'resolve_ads',
  });

  if (!resp.ok) {
    throw new Error(`ads.php returned HTTP ${resp.status} on ${mirror}`);
  }
  const html = await resp.text();
  if (html.toLowerCase().includes('cf-browser-verification') || html.toLowerCase().includes('just a moment')) {
    throw new Error(`Cloudflare challenge on ${mirror}/ads.php`);
  }

  const $ = cheerio.load(html);
  let getHref: string | null = null;
  $('a[href*="get.php"]').each((_, el) => {
    const href = $(el).attr('href');
    if (href && href.includes('key=')) {
      getHref = href;
      return false;
    }
  });

  if (!getHref) {
    const match = html.match(/get\.php\?md5=[a-f0-9]+&(?:amp;)?key=[A-Za-z0-9_-]+/i);
    if (match) {
      getHref = match[0].replace(/&amp;/g, '&');
    }
  }

  const getUrl = getHref
    ? getHref.startsWith('http')
      ? getHref
      : `https://${mirror}/${getHref.replace(/^\//, '')}`
    : null;

  let coverPath: string | null = null;
  $('img[src*="cover"]').each((_, el) => {
    const src = $(el).attr('src');
    if (src && !src.includes('no_cover') && !src.includes('logo')) {
      coverPath = src.startsWith('http') ? src : `https://${mirror}/${src.replace(/^\//, '')}`;
      return false;
    }
  });

  // Extract BibTeX / metadata lines from ads.php as reliable fallback
  const bibtexText = $('textarea').text() || html;
  const titleMatch = bibtexText.match(/title\s*=\s*\{([^}]+)\}/i);
  const authorMatch = bibtexText.match(/author\s*=\s*\{([^}]+)\}/i);
  const pubMatch = bibtexText.match(/publisher\s*=\s*\{([^}]+)\}/i);
  const yearMatch = bibtexText.match(/year\s*=\s*\{([^}]+)\}/i);

  return {
    getUrl,
    coverPath,
    title: titleMatch?.[1]?.trim(),
    author: authorMatch?.[1]?.trim(),
    publisher: pubMatch?.[1]?.trim(),
    year: yearMatch?.[1]?.trim(),
  };
}

export async function preflightGetCheck(mirror: string, md5: string): Promise<boolean> {
  try {
    const { getUrl } = await resolveGetLink(mirror, md5);
    if (!getUrl) return false;
    const headResp = await egressFetch(getUrl, {
      method: 'HEAD',
      originHost: mirror,
      timeoutMs: 8000,
      maxRetries: 0,
      md5,
      stage: 'preflight_head',
    });
    const ct = (headResp.headers.get('content-type') || '').toLowerCase();
    if (headResp.status === 200 && !ct.includes('text/html')) {
      return true;
    }
    if (headResp.status === 405) {
      // Some mirrors disallow HEAD; treat ads.php key presence as reachable
      return true;
    }
    return false;
  } catch (err) {
    logEvent({
      md5,
      mirror,
      stage: 'preflight_head',
      outcome: 'warn',
      message: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

async function hydrateLibgenRecords(
  mirror: string,
  ids: string[],
  hints: Map<string, RowScrapeHint>
): Promise<BookRecord[]> {
  if (ids.length === 0) return [];
  const batchIds = ids.slice(0, 60);
  const fResp = await egressFetch(
    `https://${mirror}/json.php?object=f&ids=${encodeURIComponent(batchIds.join(','))}`,
    {
      originHost: mirror,
      timeoutMs: 12_000,
      maxRetries: 1,
      stage: 'hydrate_f',
    }
  );
  if (!fResp.ok) {
    throw new Error(`json.php?object=f returned HTTP ${fResp.status}`);
  }
  const fText = await fResp.text();
  if (fText.trimStart().startsWith('<')) {
    throw new Error(`Expected JSON from ${mirror}/json.php, got HTML`);
  }
  const fData = JSON.parse(fText) as Record<string, LibgenFileJson>;

  // Collect edition IDs for structured edition hydration
  const editionIds = new Set<string>();
  for (const [fId, fObj] of Object.entries(fData)) {
    if (fObj.editions) {
      for (const ed of Object.values(fObj.editions)) {
        if (ed.e_id && ed.e_id !== '0') editionIds.add(String(ed.e_id));
      }
    } else if (hints.get(fId)?.editionId) {
      editionIds.add(hints.get(fId)!.editionId!);
    }
  }

  let eData: Record<string, LibgenEditionJson> = {};
  if (editionIds.size > 0) {
    try {
      const eIdsList = Array.from(editionIds).slice(0, 60);
      const eResp = await egressFetch(
        `https://${mirror}/json.php?object=e&ids=${encodeURIComponent(eIdsList.join(','))}`,
        {
          originHost: mirror,
          timeoutMs: 10_000,
          maxRetries: 1,
          stage: 'hydrate_e',
        }
      );
      if (eResp.ok) {
        const eText = await eResp.text();
        if (!eText.trimStart().startsWith('<')) {
          eData = JSON.parse(eText) as Record<string, LibgenEditionJson>;
        }
      }
    } catch (err) {
      logEvent({
        mirror,
        stage: 'hydrate_e',
        outcome: 'warn',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Track duplicate md5 metadata collisions
  const md5Counts = new Map<string, number>();
  for (const fObj of Object.values(fData)) {
    if (fObj.md5) {
      const m = fObj.md5.toLowerCase();
      md5Counts.set(m, (md5Counts.get(m) || 0) + 1);
    }
  }

  const records: BookRecord[] = [];
  for (const [fId, fObj] of Object.entries(fData)) {
    const md5 = (fObj.md5 || '').toLowerCase().trim();
    if (!md5 || !/^[a-f0-9]{32}$/.test(md5)) continue;
    if (fObj.broken === 'Y') continue;

    const hint = hints.get(fId);
    const eId =
      (fObj.editions && Object.values(fObj.editions)[0]?.e_id) ||
      hint?.editionId ||
      undefined;
    const ed = eId ? eData[String(eId)] : undefined;

    const seriesPart = ed?.series_name?.trim();
    const rawEdTitle = ed?.title?.trim();
    const combinedEdTitle =
      seriesPart && rawEdTitle && !rawEdTitle.toLowerCase().includes(seriesPart.toLowerCase())
        ? `${seriesPart} ${rawEdTitle}`
        : rawEdTitle || seriesPart;
    const title = (combinedEdTitle || hint?.title || fObj.locator?.split(/[\\/]/).pop()?.replace(/\.\w+$/, '') || 'Untitled').trim();
    const author = (ed?.author || hint?.author || 'Unknown Author').trim();
    const publisher = (ed?.publisher || hint?.publisher || '').trim();
    const year = (ed?.year || hint?.year || '').trim();
    const language = (hint?.language || 'English').trim();
    const { langCode, dir } = detectRtlAndLang(language);
    const ext = normalizeFormat(fObj.extension || hint?.ext);
    const sizeBytes = Number(fObj.filesize) || 0;
    const pages =
      Number(fObj.pages) ||
      Number(fObj.archive_files_pic_count) ||
      Number(fObj.archive_files_count) ||
      Number(ed?.pages) ||
      hint?.pages ||
      0;
    const coverExists = fObj.cover_exists === '1' || ed?.cover_exists === '1' || Boolean(ed?.cover_url);

    const quality = computeQualityScore({
      title,
      author,
      sizeBytes,
      pages,
      ext,
      coverExists,
      year,
      hasDuplicateMd5Metadata: (md5Counts.get(md5) || 0) > 1,
    });

    const existing = getStoredBookRow(md5);
    const isBroken = Boolean(existing?.broken);
    const isOversized = Boolean(existing?.oversized);
    const isCached = Boolean(existing?.cached);

    const availability = isBroken
      ? 'broken'
      : isOversized
      ? 'oversized'
      : isCached
      ? 'cached'
      : sizeBytes > 0
      ? 'available'
      : 'unavailable';

    const formatOption: FormatOption = {
      md5,
      ext,
      sizeBytes,
      pages,
      availability,
      quality,
    };

    const rec: BookRecord = {
      id: fId,
      md5,
      editionId: eId ? String(eId) : undefined,
      title,
      author,
      year,
      publisher,
      language,
      langCode,
      dir,
      pages,
      sizeBytes,
      formats: [formatOption],
      primaryExt: ext,
      coverUrl: coverExists ? `/api/cover/${md5}` : '',
      source: 'libgen',
      sourceBadge: 'LibGen',
      availability,
      quality,
      annasUrl: `https://en.annas-archive.gl/md5/${md5}`,
      mirrors: getOrderedMirrors(),
      broken: isBroken,
      oversized: isOversized,
      cached: isCached,
    };

    upsertBook(rec);
    records.push(rec);
  }

  return records;
}

async function searchLibgenMirror(
  mirror: string,
  query: string,
  page = 1,
  topic?: 'c' | 'l' | 'f'
): Promise<BookRecord[]> {
  const topicParam = topic ? `&topics%5B%5D=${encodeURIComponent(topic)}` : '';
  const url = `https://${mirror}/index.php?req=${encodeURIComponent(query)}&page=${page}${topicParam}`;
  const resp = await egressFetch(url, {
    originHost: mirror,
    timeoutMs: 12_000,
    maxRetries: 1,
    stage: 'search_index',
  });
  if (!resp.ok) {
    throw new Error(`Search index returned HTTP ${resp.status} on ${mirror}`);
  }
  const html = await resp.text();
  if (html.toLowerCase().includes('cf-browser-verification') || html.toLowerCase().includes('just a moment')) {
    throw new Error(`Cloudflare challenge on ${mirror}/index.php`);
  }

  const $ = cheerio.load(html);
  const hints = new Map<string, RowScrapeHint>();
  const orderedIds: string[] = [];

  // 1. Parse table rows for supplemental author/language/title/series hints (books + comics/manga)
  $('#tablelibgen tbody tr').each((_, tr) => {
    const tds = $(tr).find('td');
    if (tds.length < 7) return;
    const fileLink = $(tr).find('a[href*="file.php?id="]').attr('href') || '';
    const fileIdMatch = fileLink.match(/id=(\d+)/);
    if (!fileIdMatch) return;
    const fileId = fileIdMatch[1];
    if (!orderedIds.includes(fileId)) orderedIds.push(fileId);

    const edLink = $(tr).find('a[href*="edition.php?id="]').attr('href') || '';
    const edIdMatch = edLink.match(/id=(\d+)/);
    const md5Link =
      $(tr).find('a[href*="ads.php?md5="]').attr('href') ||
      $(tr).find('a[href*="get.php?md5="]').attr('href') ||
      '';
    const md5Match = md5Link.match(/md5=([a-f0-9]{32})/i);

    const seriesTitle = $(tds[0]).find('a[href*="series.php"]').first().text().trim();
    const editionTitle =
      $(tds[0]).find('a[href*="edition.php"]').first().text().trim() ||
      $(tds[0]).find('b').first().text().trim();
    const combinedTitle =
      seriesTitle && editionTitle && !editionTitle.toLowerCase().includes(seriesTitle.toLowerCase())
        ? `${seriesTitle} ${editionTitle}`
        : editionTitle || seriesTitle || $(tds[0]).text().trim().split('\n')[0]?.trim() || '';

    const authorText = $(tds[1]).text().trim();
    const pubText = $(tds[2]).text().trim();
    const yearText = $(tds[3]).text().trim();
    const langText = $(tds[4]).text().trim();
    const pagesNum = parseInt($(tds[5]).text().trim(), 10) || 0;
    const extText = $(tds[7]).text().trim();

    hints.set(fileId, {
      fileId,
      editionId: edIdMatch?.[1],
      md5: md5Match?.[1]?.toLowerCase(),
      title: combinedTitle,
      author: authorText,
      publisher: pubText,
      year: yearText,
      language: langText,
      pages: pagesNum,
      ext: extText,
    });
  });

  // 2. Also inspect the page's JSON export link (`json.php?object=f&ids=...`) to ensure we didn't miss any IDs
  const jsonHref = $('a[href*="json.php?object=f&ids="]').attr('href') || '';
  const idsParamMatch = jsonHref.match(/ids=([0-9,]+)/);
  if (idsParamMatch) {
    for (const id of idsParamMatch[1].split(',')) {
      const trimmed = id.trim();
      if (trimmed && !orderedIds.includes(trimmed)) {
        orderedIds.push(trimmed);
      }
    }
  }

  return hydrateLibgenRecords(mirror, orderedIds, hints);
}

export async function searchGutendex(query: string): Promise<BookRecord[]> {
  try {
    const resp = await egressFetch(
      `https://gutendex.com/books?search=${encodeURIComponent(query)}`,
      {
        originHost: 'gutendex.com',
        timeoutMs: 9000,
        maxRetries: 0,
        recordStats: false,
        stage: 'fallback_gutendex',
      }
    );
    if (!resp.ok) return [];
    const data = (await resp.json()) as {
      results?: Array<{
        id: number;
        title: string;
        authors: Array<{ name: string }>;
        languages: string[];
        formats: Record<string, string>;
        download_count: number;
      }>;
    };

    const records: BookRecord[] = [];
    for (const item of (data.results || []).slice(0, 12)) {
      const epubUrl = item.formats['application/epub+zip'];
      const coverUrl = item.formats['image/jpeg'] || '';
      if (!epubUrl) continue;

      const md5 = `gutendex-${item.id}`;
      const author = item.authors.map((a) => a.name).join(', ') || 'Public Domain Author';
      const lang = item.languages[0] || 'en';
      const { langCode, dir } = detectRtlAndLang(lang);
      const quality = computeQualityScore({
        title: item.title,
        author,
        sizeBytes: 650_000,
        pages: 220,
        ext: 'epub',
        coverExists: Boolean(coverUrl),
      });

      const rec: BookRecord = {
        id: String(item.id),
        md5,
        title: item.title,
        author,
        year: 'Public Domain',
        publisher: 'Project Gutenberg',
        language: lang.toUpperCase(),
        langCode,
        dir,
        pages: 220,
        sizeBytes: 650_000,
        formats: [
          {
            md5,
            ext: 'epub',
            sizeBytes: 650_000,
            pages: 220,
            availability: 'available',
            quality,
            directUrl: epubUrl,
          },
        ],
        primaryExt: 'epub',
        coverUrl: coverUrl ? `/api/cover/${md5}?src=${encodeURIComponent(coverUrl)}` : '',
        source: 'gutendex',
        sourceBadge: 'Gutendex · Public Domain',
        availability: 'available',
        quality,
        externalUrl: `https://www.gutenberg.org/ebooks/${item.id}`,
        annasUrl: `https://en.annas-archive.gl/search?q=${encodeURIComponent(item.title)}`,
        mirrors: ['gutendex.com'],
        broken: false,
        oversized: false,
        cached: false,
      };
      upsertBook(rec);
      records.push(rec);
    }
    return records;
  } catch (err) {
    logEvent({
      stage: 'fallback_gutendex',
      mirror: 'gutendex.com',
      outcome: 'warn',
      message: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

export async function searchOpenLibrary(query: string): Promise<BookRecord[]> {
  try {
    const resp = await egressFetch(
      `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=10`,
      {
        originHost: 'openlibrary.org',
        timeoutMs: 6500,
        maxRetries: 0,
        recordStats: false,
        stage: 'fallback_openlibrary',
      }
    );
    if (!resp.ok) return [];
    const data = (await resp.json()) as {
      docs?: Array<{
        key: string;
        title: string;
        author_name?: string[];
        first_publish_year?: number;
        publisher?: string[];
        language?: string[];
        number_of_pages_median?: number;
        cover_i?: number;
        ia?: string[];
        ebook_access?: string;
        isbn?: string[];
      }>;
    };

    const records: BookRecord[] = [];
    for (const doc of (data.docs || []).slice(0, 10)) {
      const olKey = doc.key.replace(/^\/works\//, '');
      const md5 = `ol-${olKey.toLowerCase()}`;
      const author = doc.author_name?.[0] || 'Unknown Author';
      const lang = doc.language?.[0] || 'en';
      const { langCode, dir } = detectRtlAndLang(lang);
      // Only include Open Library items that actually have a direct downloadable public PDF
      const iaId = doc.ia?.[0];
      const isBorrowableOrPublic = doc.ebook_access === 'public' && Boolean(iaId);
      if (!isBorrowableOrPublic) continue;
      const directPdf = `https://archive.org/download/${iaId}/${iaId}.pdf`;
      const coverSrc = doc.cover_i
        ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg`
        : '';

      const quality = computeQualityScore({
        title: doc.title,
        author,
        sizeBytes: 1_200_000,
        pages: doc.number_of_pages_median || 200,
        ext: 'pdf',
        coverExists: Boolean(doc.cover_i),
        year: doc.first_publish_year ? String(doc.first_publish_year) : '',
      });

      const rec: BookRecord = {
        id: olKey,
        md5,
        title: doc.title,
        author,
        year: doc.first_publish_year ? String(doc.first_publish_year) : '',
        publisher: doc.publisher?.[0] || 'Open Library',
        language: lang.toUpperCase(),
        langCode,
        dir,
        pages: doc.number_of_pages_median || 0,
        sizeBytes: 1_200_000,
        formats: [
          {
            md5,
            ext: 'pdf',
            sizeBytes: 1_200_000,
            pages: doc.number_of_pages_median || 200,
            availability: 'available',
            quality,
            directUrl: directPdf,
          },
        ],
        primaryExt: 'pdf',
        coverUrl: coverSrc ? `/api/cover/${md5}?src=${encodeURIComponent(coverSrc)}` : '',
        source: 'openlibrary',
        sourceBadge: 'Open Library',
        availability: 'available',
        quality,
        isbn: doc.isbn?.[0],
        externalUrl: `https://openlibrary.org${doc.key}`,
        annasUrl: `https://en.annas-archive.gl/search?q=${encodeURIComponent(doc.title)}`,
        mirrors: ['openlibrary.org'],
        broken: false,
        oversized: false,
        cached: false,
      };
      upsertBook(rec);
      records.push(rec);
    }
    return records;
  } catch (err) {
    logEvent({
      stage: 'fallback_openlibrary',
      mirror: 'openlibrary.org',
      outcome: 'warn',
      message: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

function detectComicOrMangaIntent(
  query: string,
  formatFilter: string | null,
  categoryTopic?: 'c' | 'l' | 'f'
): 'c' | 'l' | 'f' | undefined {
  if (categoryTopic) return categoryTopic;
  if (formatFilter === 'cbz' || formatFilter === 'cbr') return 'c';
  const q = query.toLowerCase();
  const keywords = [
    'manga',
    'comic',
    'graphic novel',
    'one piece',
    'berserk',
    'chainsaw man',
    'naruto',
    'bleach',
    'vagabond',
    'vinland saga',
    'jujutsu kaisen',
    'attack on titan',
    'demon slayer',
    'dragon ball',
    'batman',
    'spider-man',
    'spiderman',
    'watchmen',
    'sandman',
    'cbz',
    'cbr',
  ];
  if (keywords.some((kw) => q.includes(kw))) return 'c';
  return undefined;
}

export async function searchBooks(params: {
  query: string;
  category?: string;
  format?: string;
  page?: number;
}): Promise<{
  results: BookRecord[];
  normalizedQuery: string;
  loosened: boolean;
  fromCache: boolean;
  fallbackUsed: boolean;
}> {
  const rawQuery = params.query || '';
  const cat = params.category ? CATEGORIES.find((c) => c.id === params.category) : undefined;
  const effectiveRaw = rawQuery.trim() || cat?.query || 'fiction';
  const normalized = normalizeQuery(effectiveRaw);
  const page = Math.max(1, Number(params.page) || 1);
  const formatFilter = params.format ? normalizeFormat(params.format) : null;
  const topic = detectComicOrMangaIntent(normalized, formatFilter, cat?.topic);

  const cacheKey = `search:${normalized.toLowerCase()}:c=${cat?.id || ''}:t=${topic || 'all'}:f=${formatFilter || 'all'}:p=${page}`;
  const cached = getSearchCache<{
    results: BookRecord[];
    normalizedQuery: string;
    loosened: boolean;
    fallbackUsed: boolean;
  }>(cacheKey);

  if (cached && !cached.expired) {
    return { ...cached.payload, fromCache: true };
  }

  await refreshMirrorMonitor();
  const mirrors = getOrderedMirrors();

  const runSearchOnce = async (q: string, searchTopic?: 'c' | 'l' | 'f'): Promise<BookRecord[]> => {
    for (const mirror of mirrors) {
      try {
        return await searchLibgenMirror(mirror, q, page, searchTopic);
      } catch (err) {
        logEvent({
          mirror,
          stage: 'search_failover',
          outcome: 'warn',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return [];
  };

  let libgenResults: BookRecord[] = [];
  let loosened = false;

  // If browsing a curated multi-query category (e.g. Manga Library) on page 1, combine top series queries
  // Run in pairs (concurrency 2) to match the 2-slot per-mirror cap and prevent slot timeouts
  if (cat?.queries && cat.queries.length > 0 && page === 1) {
    const queryBatch = cat.queries.slice(0, 4);
    const seenMd5 = new Set<string>();
    for (let i = 0; i < queryBatch.length; i += 2) {
      const pair = queryBatch.slice(i, i + 2);
      const settled = await Promise.allSettled(pair.map((q) => runSearchOnce(q, topic)));
      for (const item of settled) {
        if (item.status !== 'fulfilled') continue;
        for (const rec of item.value) {
          if (seenMd5.has(rec.md5)) continue;
          seenMd5.add(rec.md5);
          libgenResults.push(rec);
        }
      }
    }
  } else {
    libgenResults = await runSearchOnce(normalized, topic);
    if (libgenResults.length === 0 && topic === 'c') {
      // Fall back to general LibGen topic search if comics topic returned nothing
      libgenResults = await runSearchOnce(normalized);
    }
    if (libgenResults.length === 0) {
      const loose = loosenQuery(normalized);
      if (loose && loose.toLowerCase() !== normalized.toLowerCase()) {
        libgenResults = await runSearchOnce(loose, topic);
        if (libgenResults.length > 0) {
          loosened = true;
        }
      }
    }
  }

  let fallbackUsed = false;
  let fallbackResults: BookRecord[] = [];
  if (libgenResults.length < 5 || cat?.id === 'classics') {
    fallbackUsed = true;
    const [gut, ol] = await Promise.all([
      searchGutendex(normalized),
      searchOpenLibrary(normalized),
    ]);
    fallbackResults = [...gut, ...ol];
  }

  // Group LibGen records by title/edition so multi-format copies combine into one card
  const groupedLibgen = groupRecordsByTitle(libgenResults);
  let combined = [...groupedLibgen, ...fallbackResults];

  if (formatFilter && formatFilter !== 'other') {
    combined = combined.filter(
      (b) => b.primaryExt === formatFilter || b.formats.some((f) => f.ext === formatFilter)
    );
  }

  // Filter out non-downloadable metadata stubs whenever downloadable items exist
  const downloadableOnly = combined.filter((b) => b.availability !== 'external' && b.formats.length > 0);
  if (downloadableOnly.length > 0) {
    combined = downloadableOnly;
  }

  // Always preserve any broken/oversized state from DB and hide broken download CTAs
  combined = combined.map((b) => {
    const row = getStoredBookRow(b.md5);
    if (!row) return b;
    return {
      ...b,
      broken: Boolean(row.broken),
      oversized: Boolean(row.oversized),
      cached: Boolean(row.cached),
      availability: row.broken
        ? 'broken'
        : row.oversized
        ? 'oversized'
        : row.cached
        ? 'cached'
        : b.availability,
    };
  });

  const payload = {
    results: combined,
    normalizedQuery: normalized,
    loosened,
    fallbackUsed,
  };

  setSearchCache(
    cacheKey,
    payload,
    combined.length > 0 ? SEARCH_CACHE_TTL_MS : 30_000
  );
  return { ...payload, fromCache: false };
}

export async function getBookByMd5(md5: string, preflight = true): Promise<BookRecord | null> {
  const cleanMd5 = md5.toLowerCase().trim();
  const existingRow = getStoredBookRow(cleanMd5);

  if (cleanMd5.startsWith('gutendex-') || cleanMd5.startsWith('ol-')) {
    return existingRow ? rowToBookRecord(existingRow) : null;
  }

  if (!/^[a-f0-9]{32}$/.test(cleanMd5)) {
    return existingRow ? rowToBookRecord(existingRow) : null;
  }

  const mirrors = getOrderedMirrors();
  for (const mirror of mirrors) {
    try {
      const fResp = await egressFetch(
        `https://${mirror}/json.php?object=f&md5=${encodeURIComponent(cleanMd5)}`,
        {
          originHost: mirror,
          timeoutMs: 10_000,
          maxRetries: 1,
          md5: cleanMd5,
          stage: 'book_lookup_f',
        }
      );
      if (!fResp.ok) continue;
      const fText = await fResp.text();
      if (fText.trimStart().startsWith('<')) continue;
      const fMap = JSON.parse(fText) as Record<string, LibgenFileJson>;
      const entry = Object.entries(fMap)[0];
      if (!entry) continue;

      const [fId, fObj] = entry;
      const eId = fObj.editions ? Object.values(fObj.editions)[0]?.e_id : undefined;

      let ed: LibgenEditionJson | undefined;
      if (eId) {
        try {
          const eResp = await egressFetch(
            `https://${mirror}/json.php?object=e&ids=${encodeURIComponent(eId)}`,
            {
              originHost: mirror,
              timeoutMs: 8000,
              maxRetries: 1,
              md5: cleanMd5,
              stage: 'book_lookup_e',
            }
          );
          if (eResp.ok) {
            const eText = await eResp.text();
            if (!eText.trimStart().startsWith('<')) {
              const eMap = JSON.parse(eText) as Record<string, LibgenEditionJson>;
              ed = eMap[String(eId)];
            }
          }
        } catch (err) {
          logEvent({ md5: cleanMd5, mirror, stage: 'book_lookup_e', outcome: 'warn', message: String(err) });
        }
      }

      // Enrich with ads.php metadata (author, publisher, coverPath) if missing from edition JSON
      let adsMeta: Awaited<ReturnType<typeof resolveGetLink>> | null = null;
      try {
        adsMeta = await resolveGetLink(mirror, cleanMd5);
      } catch (err) {
        logEvent({ md5: cleanMd5, mirror, stage: 'book_lookup_ads', outcome: 'warn', message: String(err) });
      }

      const title = (ed?.title || adsMeta?.title || existingRow?.title || 'Untitled').trim();
      const author = (ed?.author || adsMeta?.author || existingRow?.author || 'Unknown Author').trim();
      const publisher = (ed?.publisher || adsMeta?.publisher || existingRow?.publisher || '').trim();
      const year = (ed?.year || adsMeta?.year || existingRow?.year || '').trim();
      const language = existingRow?.language || 'English';
      const { langCode, dir } = detectRtlAndLang(language);
      const ext = normalizeFormat(fObj.extension || existingRow?.primary_ext);
      const sizeBytes = Number(fObj.filesize) || existingRow?.size_bytes || 0;
      const pages = Number(fObj.pages) || Number(ed?.pages) || existingRow?.pages || 0;
      const coverExists = fObj.cover_exists === '1' || Boolean(adsMeta?.coverPath);

      const quality = computeQualityScore({
        title,
        author,
        sizeBytes,
        pages,
        ext,
        coverExists,
        year,
      });

      // Fast return without flaky HEAD rejections on valid LibGen mirrors
      const availability: BookRecord['availability'] = existingRow?.broken
        ? 'broken'
        : existingRow?.oversized
        ? 'oversized'
        : existingRow?.cached
        ? 'cached'
        : 'available';

      const formats: FormatOption[] = existingRow
        ? (JSON.parse(existingRow.formats_json || '[]') as FormatOption[])
        : [];
      if (!formats.some((f) => f.md5 === cleanMd5)) {
        formats.unshift({
          md5: cleanMd5,
          ext,
          sizeBytes,
          pages,
          availability,
          quality,
        });
      }

      const rec: BookRecord = {
        id: fId,
        md5: cleanMd5,
        editionId: eId ? String(eId) : undefined,
        title,
        author,
        year,
        publisher,
        language,
        langCode,
        dir,
        pages,
        sizeBytes,
        formats,
        primaryExt: ext,
        coverUrl: coverExists ? `/api/cover/${cleanMd5}` : '',
        source: 'libgen',
        sourceBadge: 'LibGen',
        availability,
        quality,
        annasUrl: `https://en.annas-archive.gl/md5/${cleanMd5}`,
        mirrors: getOrderedMirrors(),
        broken: Boolean(existingRow?.broken),
        oversized: Boolean(existingRow?.oversized),
        cached: Boolean(existingRow?.cached),
      };
      upsertBook(rec);
      return rec;
    } catch (err) {
      logEvent({
        md5: cleanMd5,
        mirror,
        stage: 'book_lookup',
        outcome: 'warn',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return existingRow ? rowToBookRecord(existingRow) : null;
}

const refreshingCategories = new Set<string>();

async function refreshCategoryInBackground(catId: string, query: string): Promise<void> {
  if (refreshingCategories.has(catId)) return;
  refreshingCategories.add(catId);
  try {
    const res = await searchBooks({ query, category: catId, page: 1 });
    // Ensure each curated rail shows distinct titles (avoid showing 4 editions of the same book in Top 10)
    const seenTitles = new Set<string>();
    const distinct: BookRecord[] = [];
    for (const book of res.results) {
      const key = book.title
        .toLowerCase()
        .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
      if (!key || seenTitles.has(key)) continue;
      seenTitles.add(key);
      distinct.push(book);
      if (distinct.length >= 18) break;
    }
    if (distinct.length > 0) {
      setSearchCache(`category_v2:${catId}`, distinct, CATEGORY_CACHE_TTL_MS);
    }
  } catch (err) {
    logEvent({
      stage: 'category_refresh',
      outcome: 'warn',
      message: `Category ${catId} refresh failed: ${err instanceof Error ? err.message : String(err)}`,
    });
  } finally {
    refreshingCategories.delete(catId);
  }
}

export async function getCategoriesCatalog(): Promise<
  Array<{ id: string; label: string; books: BookRecord[] }>
> {
  const rails: Array<{ id: string; label: string; books: BookRecord[] }> = [];

  for (const cat of CATEGORIES) {
    const cached = getSearchCache<BookRecord[]>(`category_v2:${cat.id}`);
    if (cached && cached.payload.length > 0) {
      rails.push({ id: cat.id, label: cat.label, books: cached.payload });
      if (cached.expired) {
        // Stale-while-revalidate in background so nobody waits on a cold rail
        void refreshCategoryInBackground(cat.id, cat.query);
      }
    } else {
      rails.push({ id: cat.id, label: cat.label, books: [] });
      void refreshCategoryInBackground(cat.id, cat.query);
    }
  }

  return rails;
}

export async function warmCategoryRails(): Promise<void> {
  // Warm top 6 rails (including Trending, Manga & Comics) sequentially at startup so initial home load is instant and live
  for (const cat of CATEGORIES.slice(0, 6)) {
    const cached = getSearchCache<BookRecord[]>(`category_v2:${cat.id}`);
    if (!cached || cached.expired || cached.payload.length === 0) {
      await refreshCategoryInBackground(cat.id, cat.query);
    }
  }
  // Warm remaining rails sequentially in background to avoid saturating the 2-slot per-mirror cap
  void (async () => {
    for (const cat of CATEGORIES.slice(6)) {
      const cached = getSearchCache<BookRecord[]>(`category_v2:${cat.id}`);
      if (!cached || cached.expired || cached.payload.length === 0) {
        await refreshCategoryInBackground(cat.id, cat.query);
      }
    }
  })();
}
