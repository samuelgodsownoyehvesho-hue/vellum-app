import * as cheerio from 'cheerio';
import { eq, inArray, sql } from 'drizzle-orm';
import { fetch as undiciFetch } from 'undici';
import { db } from '../src/db/index.ts';
import { bookCategories, books, categories, links } from '../src/db/schema.ts';

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface SeedCategorySpec {
  slug: string;
  name: string;
  sort: number;
  queries: string[];
}

export const SHELF_SEED_CATEGORIES: SeedCategorySpec[] = [
  {
    slug: 'trending',
    name: 'Trending Now',
    sort: 1,
    queries: ['dune', 'atomic habits', 'project hail mary', 'three body problem'],
  },
  {
    slug: 'new-arrivals',
    name: 'New Releases',
    sort: 2,
    queries: ['2025 novel', '2024 fiction', 'artificial intelligence'],
  },
  {
    slug: 'sci-fi-fantasy',
    name: 'Sci-Fi & Fantasy',
    sort: 3,
    queries: ['tolkien', 'brandon sanderson', 'asimov', 'ursula le guin', 'william gibson'],
  },
  {
    slug: 'fiction',
    name: 'Literary Fiction',
    sort: 4,
    queries: ['kazuo ishiguro', 'haruki murakami', 'cormac mccarthy', 'donna tartt'],
  },
  {
    slug: 'thriller-crime',
    name: 'Thriller & Mystery',
    sort: 5,
    queries: ['agatha christie', 'stephen king', 'sherlock holmes', 'detective thriller'],
  },
  {
    slug: 'classics',
    name: 'Timeless Classics',
    sort: 6,
    queries: ['frankenstein', 'jane austen', 'dostoevsky', 'george orwell'],
  },
  {
    slug: 'computer-science',
    name: 'Engineering & Code',
    sort: 7,
    queries: ['clean code', 'algorithms', 'designing data intensive', 'rust programming'],
  },
  {
    slug: 'philosophy-history',
    name: 'History & Philosophy',
    sort: 8,
    queries: ['sapiens', 'marcus aurelius', 'history of philosophy', 'world history'],
  },
  {
    slug: 'manga-comics',
    name: 'Manga & Graphic Novels',
    sort: 9,
    queries: ['berserk', 'one piece', 'watchmen', 'sandman'],
  },
  {
    slug: 'biography-memoir',
    name: 'Biography & Science',
    sort: 10,
    queries: ['steve jobs', 'richard feynman', 'carl sagan', 'stephen hawking'],
  },
];

interface ScrapedHint {
  fileId: string;
  editionId?: string;
  title?: string;
  author?: string;
  publisher?: string;
  year?: number | null;
  language?: string;
  pages?: number;
  ext?: string;
  isbn13?: string;
  coverPath?: string;
}

interface LibgenFileEntry {
  md5?: string;
  extension?: string;
  filesize?: string;
  locator?: string;
  pages?: string;
  archive_files_pic_count?: string;
  archive_files_count?: string;
  cover_exists?: string;
  broken?: string;
  libgen_id?: string;
  fiction_id?: string;
  comics_id?: string;
  magz_id?: string;
  editions?: Record<string, { e_id?: string }>;
}

interface LibgenEditionEntry {
  title?: string;
  series_name?: string;
  author?: string;
  publisher?: string;
  year?: string;
  pages?: string;
  cover_url?: string;
  cover_exists?: string;
  editions_add_info?: string;
}

export function extractIsbn13(rawText: string): string {
  const digitsOnly = rawText.replace(/[-\s]/g, '');
  const match = digitsOnly.match(/(97[89]\d{10})/);
  return match ? match[1] : '';
}

export function computeKeylessCoverUrl(params: {
  md5: string;
  coverExists?: string;
  libgenId?: string;
  fictionId?: string;
  comicsId?: string;
  magzId?: string;
  fileId?: string;
  scrapedCoverPath?: string;
}): string {
  if (params.scrapedCoverPath) {
    const m = params.scrapedCoverPath.match(/\/?covers\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9._-]+)/);
    if (m) {
      return `/cover/${m[1]}/${m[2]}`;
    }
  }
  if (params.coverExists !== '1') {
    return '';
  }
  const numericId =
    Number(params.libgenId) ||
    Number(params.fictionId) ||
    Number(params.comicsId) ||
    Number(params.magzId) ||
    Number(params.fileId) ||
    0;
  if (!Number.isFinite(numericId) || numericId <= 0) {
    return '';
  }
  const prefix = Math.floor(numericId / 1000) * 1000;
  return `/cover/${prefix}/${params.md5.toLowerCase()}.jpg`;
}

export function buildMirrorLinksForMd5(md5: string): Array<{ host: string; url: string }> {
  const clean = md5.toLowerCase();
  return [
    { host: 'libgen.li', url: `https://libgen.li/ads.php?md5=${clean}` },
    { host: 'libgen.xyz', url: `https://libgen.xyz/book/${clean}` },
    { host: 'libgen.pw', url: `https://libgen.pw/book/${clean}` },
    { host: 'randombook.org', url: `https://randombook.org/book/${clean}` },
    { host: 'libgen.bz', url: `https://libgen.bz/ads.php?md5=${clean}` },
  ];
}

export function parseSearchIndexHtml(html: string): {
  ids: string[];
  hints: Map<string, ScrapedHint>;
} {
  const $ = cheerio.load(html);
  const hints = new Map<string, ScrapedHint>();
  const ids: string[] = [];

  $('#tablelibgen tbody tr').each((_, tr) => {
    const tds = $(tr).find('td');
    if (tds.length < 7) return;
    const fileHref = $(tr).find('a[href*="file.php?id="]').attr('href') || '';
    const fileMatch = fileHref.match(/id=(\d+)/);
    if (!fileMatch) return;
    const fileId = fileMatch[1];
    if (!ids.includes(fileId)) ids.push(fileId);

    const edHref = $(tr).find('a[href*="edition.php?id="]').attr('href') || '';
    const edMatch = edHref.match(/id=(\d+)/);
    const seriesTitle = $(tds[0]).find('a[href*="series.php"]').first().text().trim();
    const editionTitle =
      $(tds[0]).find('a[href*="edition.php"]').first().text().trim() ||
      $(tds[0]).find('b').first().text().trim();
    const title =
      seriesTitle && editionTitle && !editionTitle.toLowerCase().includes(seriesTitle.toLowerCase())
        ? `${seriesTitle}: ${editionTitle}`
        : editionTitle || seriesTitle || $(tds[0]).text().trim().split('\n')[0]?.trim() || '';

    const coverImg = $(tr).find('img[src*="covers/"]').attr('src') || undefined;
    const yearMatch = $(tds[3]).text().trim().match(/\b(1[89]\d{2}|20[0-3]\d)\b/);
    const isbn13 = extractIsbn13($(tds[0]).text() + ' ' + $(tds[2]).text());

    hints.set(fileId, {
      fileId,
      editionId: edMatch?.[1],
      title: title.slice(0, 400),
      author: $(tds[1]).text().trim().slice(0, 300),
      publisher: $(tds[2]).text().trim().slice(0, 200),
      year: yearMatch ? Number(yearMatch[1]) : null,
      language: $(tds[4]).text().trim() || 'English',
      pages: parseInt($(tds[5]).text().trim(), 10) || 0,
      ext: $(tds[7]).text().trim().toLowerCase(),
      isbn13,
      coverPath: coverImg,
    });
  });

  const jsonHref = $('a[href*="json.php?object=f&ids="]').attr('href') || '';
  const jsonIds = jsonHref.match(/ids=([0-9,]+)/);
  if (jsonIds) {
    for (const raw of jsonIds[1].split(',')) {
      const id = raw.trim();
      if (id && !ids.includes(id)) ids.push(id);
    }
  }

  return { ids, hints };
}

async function politeFetchText(url: string, timeoutMs = 15_000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await undiciFetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': DESKTOP_UA,
        Referer: 'https://libgen.li/',
        Accept: 'text/html,application/json,*/*;q=0.8',
      },
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} for ${url}`);
    }
    const text = await resp.text();
    if (text.toLowerCase().includes('just a moment') || text.toLowerCase().includes('cf-browser-verification')) {
      throw new Error(`Cloudflare challenge returned for ${url}`);
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runCrawlPipeline(options: {
  targetBooks?: number;
  delayMs?: number;
  maxPagesPerQuery?: number;
} = {}): Promise<{
  booksUpserted: number;
  linksUpserted: number;
  totalBooksInDb: number;
  categoriesSeeded: number;
}> {
  const targetBooks = Math.min(1000, Math.max(50, options.targetBooks ?? 550));
  const delayMs = Math.max(200, options.delayMs ?? 2000);
  const maxPagesPerQuery = options.maxPagesPerQuery ?? 2;

  // 1. Ensure all categories exist in Postgres
  const categorySlugToId = new Map<string, string>();
  for (const cat of SHELF_SEED_CATEGORIES) {
    const [row] = await db
      .insert(categories)
      .values({ name: cat.name, slug: cat.slug, sort: cat.sort })
      .onConflictDoUpdate({
        target: categories.slug,
        set: { name: cat.name, sort: cat.sort },
      })
      .returning({ id: categories.id });
    categorySlugToId.set(cat.slug, row.id);
  }

  let booksUpserted = 0;
  let linksUpserted = 0;
  const seenMd5ThisRun = new Set<string>();

  // Build round-robin work items so all 10 categories are populated evenly
  const workQueue: Array<{ slug: string; categoryId: string; query: string; page: number }> = [];
  const maxQueries = Math.max(...SHELF_SEED_CATEGORIES.map((c) => c.queries.length));
  for (let page = 1; page <= maxPagesPerQuery; page++) {
    for (let qi = 0; qi < maxQueries; qi++) {
      for (const cat of SHELF_SEED_CATEGORIES) {
        const q = cat.queries[qi];
        if (!q) continue;
        workQueue.push({
          slug: cat.slug,
          categoryId: categorySlugToId.get(cat.slug)!,
          query: q,
          page,
        });
      }
    }
  }

  // 2. Crawl each query politely (1 req / 2s) and batch json.php 100 IDs at a time
  for (const job of workQueue) {
    if (seenMd5ThisRun.size >= targetBooks) break;

    let ids: string[] = [];
    let hints = new Map<string, ScrapedHint>();
    try {
      const searchUrl = `https://libgen.li/index.php?req=${encodeURIComponent(job.query)}&page=${job.page}`;
      const html = await politeFetchText(searchUrl);
      const parsed = parseSearchIndexHtml(html);
      ids = parsed.ids;
      hints = parsed.hints;
      await sleep(delayMs);
    } catch (err) {
      console.warn(`[crawl] search failed for "${job.query}" p=${job.page}:`, err instanceof Error ? err.message : err);
      await sleep(delayMs);
      continue;
    }

    if (ids.length === 0) continue;

    // Batch json.php 100 IDs at a time (cap 100 per query-page pass so all 10 categories populate evenly)
    const pagedIds = ids.slice(0, 100);
    for (let offset = 0; offset < pagedIds.length; offset += 100) {
      if (seenMd5ThisRun.size >= targetBooks) break;
      const chunk = pagedIds.slice(offset, offset + 100);
      let fData: Record<string, LibgenFileEntry> = {};
      try {
        const fText = await politeFetchText(
          `https://libgen.li/json.php?object=f&ids=${encodeURIComponent(chunk.join(','))}`
        );
        if (!fText.trimStart().startsWith('<')) {
          fData = JSON.parse(fText) as Record<string, LibgenFileEntry>;
        }
        await sleep(delayMs);
      } catch (err) {
        console.warn(`[crawl] json.php object=f failed:`, err instanceof Error ? err.message : err);
        await sleep(delayMs);
        continue;
      }

      // Collect edition IDs for batch object=e lookup (~100 per call)
      const editionIdSet = new Set<string>();
      for (const [fId, fObj] of Object.entries(fData)) {
        if (fObj.editions) {
          for (const ed of Object.values(fObj.editions)) {
            if (ed.e_id && ed.e_id !== '0') editionIdSet.add(String(ed.e_id));
          }
        }
        const hEd = hints.get(fId)?.editionId;
        if (hEd) editionIdSet.add(hEd);
      }

      const eData: Record<string, LibgenEditionEntry> = {};
      const eIdsAll = Array.from(editionIdSet);
      for (let eOff = 0; eOff < eIdsAll.length; eOff += 100) {
        const eChunk = eIdsAll.slice(eOff, eOff + 100);
        try {
          const eText = await politeFetchText(
            `https://libgen.li/json.php?object=e&ids=${encodeURIComponent(eChunk.join(','))}`
          );
          if (!eText.trimStart().startsWith('<')) {
            Object.assign(eData, JSON.parse(eText) as Record<string, LibgenEditionEntry>);
          }
          await sleep(delayMs);
        } catch {
          await sleep(delayMs);
        }
      }

      // Dedupe this chunk by md5 before batch upsert
      const chunkBooksByMd5 = new Map<string, typeof books.$inferInsert>();
      for (const [fId, fObj] of Object.entries(fData)) {
        const md5 = (fObj.md5 || '').toLowerCase().trim();
        if (!/^[a-f0-9]{32}$/.test(md5)) continue;
        if (fObj.broken === 'Y') continue;
        const sizeBytes = Number(fObj.filesize) || 0;
        if (sizeBytes <= 0) continue;

        const ext = (fObj.extension || hints.get(fId)?.ext || 'epub').toLowerCase().trim();
        if (!['epub', 'pdf', 'cbz', 'cbr', 'mobi', 'azw3', 'fb2', 'rtf', 'txt', 'djvu'].includes(ext)) {
          continue;
        }

        const hint = hints.get(fId);
        const eId =
          (fObj.editions && Object.values(fObj.editions)[0]?.e_id) ||
          hint?.editionId ||
          undefined;
        const ed = eId ? eData[String(eId)] : undefined;

        const series = (ed?.series_name || '').trim();
        const rawTitle = (
          ed?.title ||
          hint?.title ||
          fObj.locator?.split(/[\\/]/).pop()?.replace(/\.\w+$/, '') ||
          'Untitled'
        ).trim();
        const title =
          series && !rawTitle.toLowerCase().includes(series.toLowerCase())
            ? `${series}: ${rawTitle}`
            : rawTitle;
        const author = (ed?.author || hint?.author || 'Unknown Author').trim();
        const publisher = (ed?.publisher || hint?.publisher || '').trim();
        const parsedYear = Number(ed?.year || hint?.year || 0);
        const year = parsedYear >= 1450 && parsedYear <= 2030 ? parsedYear : null;
        const language = (hint?.language || 'English').trim();
        const pages =
          Number(fObj.pages) ||
          Number(fObj.archive_files_pic_count) ||
          Number(fObj.archive_files_count) ||
          Number(ed?.pages) ||
          hint?.pages ||
          0;

        const isbn13 =
          hint?.isbn13 ||
          extractIsbn13(ed?.editions_add_info || '') ||
          extractIsbn13(fObj.locator || '');

        const coverUrl = computeKeylessCoverUrl({
          md5,
          coverExists: fObj.cover_exists || ed?.cover_exists,
          libgenId: fObj.libgen_id,
          fictionId: fObj.fiction_id,
          comicsId: fObj.comics_id,
          magzId: fObj.magz_id,
          fileId: fId,
          scrapedCoverPath: hint?.coverPath || ed?.cover_url,
        });

        const descriptionParts = [
          publisher ? `Published by ${publisher}` : '',
          year ? `(${year})` : '',
          pages > 0 ? `${pages} pages` : '',
          series ? `Series: ${series}` : '',
        ].filter(Boolean);

        chunkBooksByMd5.set(md5, {
          md5,
          title: title.slice(0, 500),
          author: author.slice(0, 300),
          series: series.slice(0, 300),
          isbn13,
          publisher: publisher.slice(0, 250),
          year,
          language: language.slice(0, 64),
          pages,
          format: ext,
          sizeBytes,
          coverUrl,
          description: descriptionParts.join(' · '),
        });
      }

      const values = Array.from(chunkBooksByMd5.values());
      if (values.length === 0) continue;

      const upsertedRows = await db
        .insert(books)
        .values(values)
        .onConflictDoUpdate({
          target: books.md5,
          set: {
            title: sql`excluded.title`,
            author: sql`excluded.author`,
            series: sql`excluded.series`,
            isbn13: sql`COALESCE(NULLIF(excluded.isbn13, ''), books.isbn13)`,
            publisher: sql`excluded.publisher`,
            year: sql`COALESCE(excluded.year, books.year)`,
            pages: sql`GREATEST(excluded.pages, books.pages)`,
            format: sql`excluded.format`,
            sizeBytes: sql`excluded.size_bytes`,
            coverUrl: sql`COALESCE(NULLIF(excluded.cover_url, ''), books.cover_url)`,
          },
        })
        .returning({ id: books.id, md5: books.md5 });

      const bcRows = upsertedRows.map((r) => ({
        bookId: r.id,
        categoryId: job.categoryId,
      }));
      await db.insert(bookCategories).values(bcRows).onConflictDoNothing();

      const linkRows = upsertedRows.flatMap((r) =>
        buildMirrorLinksForMd5(r.md5).map((m) => ({
          bookId: r.id,
          host: m.host,
          url: m.url,
          ok: true,
        }))
      );
      await db.insert(links).values(linkRows).onConflictDoNothing();
      linksUpserted += linkRows.length;

      for (const r of upsertedRows) {
        if (!seenMd5ThisRun.has(r.md5)) {
          seenMd5ThisRun.add(r.md5);
          booksUpserted += 1;
        }
      }
      console.log(`[crawl] ${job.slug} ("${job.query}") -> total synced this run: ${booksUpserted}`);
    }
  }

  const countRes = await db.execute<{ cnt: string }>(sql`SELECT count(*)::text AS cnt FROM books`);
  const totalBooksInDb = Number(countRes.rows[0]?.cnt || 0);

  return {
    booksUpserted,
    linksUpserted,
    totalBooksInDb,
    categoriesSeeded: SHELF_SEED_CATEGORIES.length,
  };
}

export async function checkLinksHealth(limit = 50): Promise<{ checked: number; unhealthy: number }> {
  const rows = await db
    .select({ id: links.id, url: links.url })
    .from(links)
    .orderBy(links.checkedAt)
    .limit(limit);

  let checked = 0;
  let unhealthy = 0;
  const unhealthyIds: string[] = [];
  const healthyIds: string[] = [];

  for (let i = 0; i < rows.length; i += 10) {
    const batch = rows.slice(i, i + 10);
    await Promise.all(
      batch.map(async (row) => {
        checked += 1;
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 7000);
          const resp = await undiciFetch(row.url, {
            method: 'HEAD',
            redirect: 'follow',
            signal: controller.signal,
            headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://libgen.li/' },
          });
          clearTimeout(timer);
          if (resp.status >= 400) {
            unhealthy += 1;
            unhealthyIds.push(row.id);
          } else {
            healthyIds.push(row.id);
          }
        } catch {
          unhealthy += 1;
          unhealthyIds.push(row.id);
        }
      })
    );
  }

  const now = new Date();
  if (healthyIds.length > 0) {
    await db.update(links).set({ ok: true, checkedAt: now }).where(inArray(links.id, healthyIds));
  }
  if (unhealthyIds.length > 0) {
    await db.update(links).set({ ok: false, checkedAt: now }).where(inArray(links.id, unhealthyIds));
  }
  // Ensure TS sees eq imported cleanly if unused otherwise
  void eq;

  return { checked, unhealthy };
}
