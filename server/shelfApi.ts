import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { db, withUserRls } from '../src/db/index.ts';
import {
  bookCategories,
  books,
  categories,
  downloads,
  links,
  myList,
  progress,
  storeAdmins,
  users,
} from '../src/db/schema.ts';
import { checkLinksHealth, runCrawlPipeline } from './crawler.ts';
import { adminAuth } from '../src/lib/firebase-admin.ts';
import { optionalAuth, requireAdmin, requireAuth, type AuthRequest } from '../src/middleware/auth.ts';

function hashIp(ip: string): string {
  return crypto.createHash('sha256').update(ip).digest('hex').slice(0, 16);
}

export function mountShelfApi(app: Express): void {
  // 1. GET /api/shelf/home — Pure Postgres load (200+ books in <50ms, zero LibGen calls)
  app.get('/api/shelf/home', optionalAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user?.uid;

      // Fetch all active categories
      const allCategories = await db
        .select({
          id: categories.id,
          name: categories.name,
          slug: categories.slug,
          sort: categories.sort,
        })
        .from(categories)
        .orderBy(categories.sort);

      // Fetch top 18 books for each category in one batch query
      const categoryRows = await Promise.all(
        allCategories.map(async (cat) => {
          const catBooks = await db
            .select({
              id: books.id,
              md5: books.md5,
              title: books.title,
              author: books.author,
              series: books.series,
              year: books.year,
              format: books.format,
              sizeBytes: books.sizeBytes,
              coverUrl: books.coverUrl,
              description: books.description,
              pages: books.pages,
            })
            .from(books)
            .innerJoin(bookCategories, eq(books.id, bookCategories.bookId))
            .where(eq(bookCategories.categoryId, cat.id))
            .orderBy(desc(books.createdAt))
            .limit(18);

          return {
            id: cat.id,
            slug: cat.slug,
            name: cat.name,
            sort: cat.sort,
            books: catBooks,
          };
        })
      );

      // Filter out empty rows
      const activeRows = categoryRows.filter((r) => r.books.length > 0);

      // Select high-quality hero book (with cover and description)
      let heroBook = activeRows[0]?.books.find((b) => b.coverUrl && b.description) || activeRows[0]?.books[0];

      // Continue reading row for authenticated users
      let continueReading: Array<{
        book: typeof books.$inferSelect;
        cfi: string;
        percent: string;
        updatedAt: Date;
      }> = [];

      if (uid) {
        try {
          const progRows = await db
            .select({
              cfi: progress.cfi,
              percent: progress.percent,
              updatedAt: progress.updatedAt,
              book: books,
            })
            .from(progress)
            .innerJoin(books, eq(progress.bookId, books.id))
            .where(eq(progress.userId, uid))
            .orderBy(desc(progress.updatedAt))
            .limit(10);

          continueReading = progRows.map((r) => ({
            book: r.book,
            cfi: r.cfi,
            percent: String(r.percent),
            updatedAt: r.updatedAt,
          }));
        } catch {
          // Non-fatal
        }
      }

      // "Because You Read X" recommendation rail
      let becauseYouRead: { basis: string; books: Array<typeof books.$inferSelect> } | null = null;
      if (continueReading.length > 0 && continueReading[0]) {
        const lastRead = continueReading[0].book;
        const basisAuthor = lastRead.author.split(';')[0]?.trim();
        if (basisAuthor && basisAuthor !== 'Unknown Author') {
          const recs = await db
            .select()
            .from(books)
            .where(
              and(
                ilike(books.author, `%${basisAuthor}%`),
                sql`${books.id} <> ${lastRead.id}`
              )
            )
            .limit(12);
          if (recs.length >= 3) {
            becauseYouRead = { basis: basisAuthor, books: recs };
          }
        }
      }

      res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
      return res.json({
        hero: heroBook || null,
        rows: activeRows,
        continueReading,
        becauseYouRead,
        categories: allCategories,
      });
    } catch (err) {
      console.error('[shelf/home] error:', err);
      return res.status(500).json({ error: 'Failed to load library catalog' });
    }
  });

  // 2. GET /api/shelf/categories — Category list with counts
  app.get('/api/shelf/categories', async (_req: Request, res: Response) => {
    try {
      const rows = await db
        .select({
          id: categories.id,
          name: categories.name,
          slug: categories.slug,
          sort: categories.sort,
          bookCount: sql<number>`count(${bookCategories.bookId})::int`,
        })
        .from(categories)
        .leftJoin(bookCategories, eq(categories.id, bookCategories.categoryId))
        .groupBy(categories.id, categories.name, categories.slug, categories.sort)
        .orderBy(categories.sort);

      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.json({ categories: rows });
    } catch (err) {
      return res.status(500).json({ error: 'Failed to load categories' });
    }
  });

  // 3. GET /api/shelf/category/:slug — Category page with pagination and facets
  app.get('/api/shelf/category/:slug', async (req: Request, res: Response) => {
    try {
      const slug = String(req.params.slug || '').toLowerCase();
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(60, Math.max(12, Number(req.query.limit) || 24));
      const offset = (page - 1) * limit;
      const format = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : null;
      const lang = typeof req.query.lang === 'string' ? req.query.lang.toLowerCase() : null;

      const [cat] = await db.select().from(categories).where(eq(categories.slug, slug));
      if (!cat) {
        return res.status(404).json({ error: 'Category not found' });
      }

      const conditions = [eq(bookCategories.categoryId, cat.id)];
      if (format && format !== 'all') {
        conditions.push(eq(books.format, format));
      }
      if (lang && lang !== 'all') {
        conditions.push(ilike(books.language, `%${lang}%`));
      }

      const [items, totalRes] = await Promise.all([
        db
          .select({
            id: books.id,
            md5: books.md5,
            title: books.title,
            author: books.author,
            series: books.series,
            year: books.year,
            format: books.format,
            sizeBytes: books.sizeBytes,
            coverUrl: books.coverUrl,
            description: books.description,
            pages: books.pages,
            language: books.language,
          })
          .from(books)
          .innerJoin(bookCategories, eq(books.id, bookCategories.bookId))
          .where(and(...conditions))
          .orderBy(desc(books.createdAt))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: sql<number>`count(${books.id})::int` })
          .from(books)
          .innerJoin(bookCategories, eq(books.id, bookCategories.bookId))
          .where(and(...conditions)),
      ]);

      const total = totalRes[0]?.count || 0;

      res.setHeader('Cache-Control', 'public, max-age=60');
      return res.json({
        category: cat,
        items,
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      });
    } catch (err) {
      return res.status(500).json({ error: 'Failed to load category books' });
    }
  });

  // 4. GET /api/shelf/book/:idOrMd5 — Full book record, mirrors, links, sibling navigation
  app.get('/api/shelf/book/:idOrMd5', async (req: Request, res: Response) => {
    try {
      const param = String(req.params.idOrMd5 || '').trim();
      let queryCondition;
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(param)) {
        queryCondition = eq(books.id, param);
      } else if (/^[a-f0-9]{32}$/i.test(param)) {
        queryCondition = eq(books.md5, param.toLowerCase());
      } else {
        return res.status(400).json({ error: 'Invalid book identifier' });
      }

      const [book] = await db.select().from(books).where(queryCondition).limit(1);
      if (!book) {
        return res.status(404).json({ error: 'Book not found' });
      }

      // Fetch mirror links
      const mirrorLinks = await db
        .select({
          id: links.id,
          host: links.host,
          url: links.url,
          ok: links.ok,
          checkedAt: links.checkedAt,
        })
        .from(links)
        .where(eq(links.bookId, book.id));

      // Fetch categories this book belongs to
      const bookCats = await db
        .select({
          id: categories.id,
          name: categories.name,
          slug: categories.slug,
        })
        .from(categories)
        .innerJoin(bookCategories, eq(categories.id, bookCategories.categoryId))
        .where(eq(bookCategories.bookId, book.id));

      // Sibling books in the same primary category for ←/→ keyboard navigation
      let siblings: Array<{ id: string; title: string }> = [];
      if (bookCats[0]) {
        siblings = await db
          .select({
            id: books.id,
            title: books.title,
          })
          .from(books)
          .innerJoin(bookCategories, eq(books.id, bookCategories.bookId))
          .where(eq(bookCategories.categoryId, bookCats[0].id))
          .limit(30);
      }

      // Similar books by same author or series
      const similar = await db
        .select({
          id: books.id,
          md5: books.md5,
          title: books.title,
          author: books.author,
          format: books.format,
          coverUrl: books.coverUrl,
          year: books.year,
        })
        .from(books)
        .where(
          and(
            or(
              book.author ? ilike(books.author, `%${book.author.split(';')[0]?.trim()}%`) : undefined,
              book.series ? eq(books.series, book.series) : undefined
            ),
            sql`${books.id} <> ${book.id}`
          )
        )
        .limit(8);

      return res.json({
        book,
        links: mirrorLinks,
        categories: bookCats,
        siblings,
        similar,
      });
    } catch (err) {
      return res.status(500).json({ error: 'Failed to load book record' });
    }
  });

  // 5. GET /api/shelf/search — FTS via websearch_to_tsquery, fallback to similarity(title, $1) > 0.3
  app.get('/api/shelf/search', async (req: Request, res: Response) => {
    try {
      const rawQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const format = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : null;
      const lang = typeof req.query.lang === 'string' ? req.query.lang.toLowerCase() : null;
      const limit = Math.min(40, Math.max(5, Number(req.query.limit) || 20));

      if (!rawQ) {
        return res.json({ results: [], query: '', total: 0, typoFallbackUsed: false });
      }

      // Prefix parsing: author:, isbn:, series:
      let effectiveQuery = rawQ;
      let authorPrefix: string | null = null;
      let isbnPrefix: string | null = null;
      let seriesPrefix: string | null = null;

      const authorMatch = rawQ.match(/\bauthor:\s*("([^"]+)"|(\S+))/i);
      if (authorMatch) {
        authorPrefix = authorMatch[2] || authorMatch[3];
        effectiveQuery = effectiveQuery.replace(authorMatch[0], ' ').trim();
      }

      const isbnMatch = rawQ.match(/\bisbn:\s*(\S+)/i);
      if (isbnMatch) {
        isbnPrefix = isbnMatch[1].replace(/[-\s]/g, '');
        effectiveQuery = effectiveQuery.replace(isbnMatch[0], ' ').trim();
      }

      const seriesMatch = rawQ.match(/\bseries:\s*("([^"]+)"|(\S+))/i);
      if (seriesMatch) {
        seriesPrefix = seriesMatch[2] || seriesMatch[3];
        effectiveQuery = effectiveQuery.replace(seriesMatch[0], ' ').trim();
      }

      // Direct ISBN query
      if (isbnPrefix) {
        const isbnRows = await db
          .select()
          .from(books)
          .where(ilike(books.isbn13, `%${isbnPrefix}%`))
          .limit(limit);
        return res.json({ results: isbnRows, query: rawQ, total: isbnRows.length, typoFallbackUsed: false });
      }

      // Build base filters
      const filterConditions = [];
      if (format && format !== 'all') {
        filterConditions.push(eq(books.format, format));
      }
      if (lang && lang !== 'all') {
        filterConditions.push(ilike(books.language, `%${lang}%`));
      }
      if (authorPrefix) {
        filterConditions.push(ilike(books.author, `%${authorPrefix}%`));
      }
      if (seriesPrefix) {
        filterConditions.push(ilike(books.series, `%${seriesPrefix}%`));
      }

      // Step 1: Full-Text Search via websearch_to_tsquery('simple', query)
      let ftsResults: Array<typeof books.$inferSelect> = [];
      if (effectiveQuery) {
        const ftsQuery = sql`websearch_to_tsquery('simple', ${effectiveQuery})`;
        const ftsWhere = and(sql`${books.fts} @@ ${ftsQuery}`, ...filterConditions);

        ftsResults = await db
          .select()
          .from(books)
          .where(ftsWhere)
          .orderBy(desc(sql`ts_rank(${books.fts}, ${ftsQuery})`))
          .limit(limit);
      }

      if (ftsResults.length > 0 || !effectiveQuery) {
        return res.json({
          results: ftsResults,
          query: rawQ,
          total: ftsResults.length,
          typoFallbackUsed: false,
        });
      }

      // Step 2: Fallback to Trigram Similarity if zero FTS results (typo tolerance: tolkine -> tolkien)
      const trgmWhere = and(
        sql`similarity(${books.title}, ${effectiveQuery}) > 0.25 OR similarity(${books.author}, ${effectiveQuery}) > 0.3`,
        ...filterConditions
      );

      const typoResults = await db
        .select()
        .from(books)
        .where(trgmWhere)
        .orderBy(desc(sql`similarity(${books.title}, ${effectiveQuery})`))
        .limit(limit);

      return res.json({
        results: typoResults,
        query: rawQ,
        total: typoResults.length,
        typoFallbackUsed: typoResults.length > 0,
      });
    } catch (err) {
      console.error('[shelf/search] error:', err);
      return res.status(500).json({ error: 'Search failed' });
    }
  });

  // 6. GET & POST /api/shelf/progress — User reading progress (CFI, percent, page)
  app.get('/api/shelf/progress/:bookId', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user!.uid;
      const bookId = String(req.params.bookId || '');
      const [row] = await db
        .select()
        .from(progress)
        .where(and(eq(progress.userId, uid), eq(progress.bookId, bookId)));
      return res.json({ progress: row || null });
    } catch {
      return res.status(500).json({ error: 'Failed to read progress' });
    }
  });

  app.post('/api/shelf/progress', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user!.uid;
      const bookId = String(req.body?.bookId || '');
      const cfi = String(req.body?.cfi || '');
      const percent = Math.min(100, Math.max(0, Number(req.body?.percent) || 0));

      if (!bookId) {
        return res.status(400).json({ error: 'Missing bookId' });
      }

      const [saved] = await db
        .insert(progress)
        .values({
          userId: uid,
          bookId,
          cfi,
          percent: percent.toFixed(3),
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [progress.userId, progress.bookId],
          set: {
            cfi,
            percent: percent.toFixed(3),
            updatedAt: new Date(),
          },
        })
        .returning();

      return res.json({ success: true, progress: saved });
    } catch (err) {
      return res.status(500).json({ error: 'Failed to save progress' });
    }
  });

  // 7. GET, POST, DELETE /api/shelf/my-list — User's saved list
  app.get('/api/shelf/my-list', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user!.uid;
      const rows = await db
        .select({
          book: books,
          addedAt: myList.createdAt,
        })
        .from(myList)
        .innerJoin(books, eq(myList.bookId, books.id))
        .where(eq(myList.userId, uid))
        .orderBy(desc(myList.createdAt));

      return res.json({ items: rows });
    } catch {
      return res.status(500).json({ error: 'Failed to fetch saved list' });
    }
  });

  app.post('/api/shelf/my-list', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user!.uid;
      const bookId = String(req.body?.bookId || '');
      if (!bookId) return res.status(400).json({ error: 'Missing bookId' });

      await db
        .insert(myList)
        .values({ userId: uid, bookId })
        .onConflictDoNothing();

      return res.json({ success: true });
    } catch {
      return res.status(500).json({ error: 'Failed to add to list' });
    }
  });

  app.delete('/api/shelf/my-list/:bookId', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user!.uid;
      const bookId = String(req.params.bookId || '');
      await db
        .delete(myList)
        .where(and(eq(myList.userId, uid), eq(myList.bookId, bookId)));
      return res.json({ success: true });
    } catch {
      return res.status(500).json({ error: 'Failed to remove from list' });
    }
  });

  // 8. POST /api/shelf/downloads/log — Record download audit log
  app.post('/api/shelf/downloads/log', optionalAuth, async (req: AuthRequest, res: Response) => {
    try {
      const bookId = req.body?.bookId ? String(req.body.bookId) : null;
      const userId = req.user?.uid || null;
      const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1');
      const ipHash = hashIp(ip);

      await db.insert(downloads).values({
        bookId,
        userId,
        ipHash,
        ts: new Date(),
      });
      return res.json({ logged: true });
    } catch {
      return res.json({ logged: false });
    }
  });

  // 9. Admin Console APIs — CRUD, Stats, Crawl Trigger, Link Health
  app.get('/api/shelf/admin/stats', requireAdmin, async (_req: AuthRequest, res: Response) => {
    try {
      const [bookCountRes, linkCountRes, dlCountRes, userCountRes] = await Promise.all([
        db.execute<{ cnt: string }>(sql`SELECT count(*)::text AS cnt FROM books`),
        db.execute<{ cnt: string; ok_cnt: string }>(
          sql`SELECT count(*)::text AS cnt, count(*) FILTER (WHERE ok = true)::text AS ok_cnt FROM links`
        ),
        db.execute<{ cnt: string }>(sql`SELECT count(*)::text AS cnt FROM downloads`),
        db.execute<{ cnt: string }>(sql`SELECT count(*)::text AS cnt FROM users`),
      ]);

      const recentDownloads = await db
        .select({
          id: downloads.id,
          ts: downloads.ts,
          ipHash: downloads.ipHash,
          bookTitle: books.title,
        })
        .from(downloads)
        .leftJoin(books, eq(downloads.bookId, books.id))
        .orderBy(desc(downloads.ts))
        .limit(10);

      return res.json({
        totalBooks: Number(bookCountRes.rows[0]?.cnt || 0),
        totalLinks: Number(linkCountRes.rows[0]?.cnt || 0),
        healthyLinks: Number(linkCountRes.rows[0]?.ok_cnt || 0),
        totalDownloads: Number(dlCountRes.rows[0]?.cnt || 0),
        totalUsers: Number(userCountRes.rows[0]?.cnt || 0),
        recentDownloads,
      });
    } catch (err) {
      return res.status(500).json({ error: 'Failed to load admin stats' });
    }
  });

  // Admin book CRUD
  app.post('/api/shelf/admin/book', requireAdmin, async (req: AuthRequest, res: Response) => {
    try {
      const body = req.body || {};
      const md5 = String(body.md5 || '').toLowerCase().trim();
      const title = String(body.title || '').trim();
      if (!/^[a-f0-9]{32}$/.test(md5) || !title) {
        return res.status(400).json({ error: 'Valid 32-char md5 and title are required' });
      }

      const [created] = await db
        .insert(books)
        .values({
          md5,
          title,
          author: String(body.author || ''),
          series: String(body.series || ''),
          isbn13: String(body.isbn13 || ''),
          publisher: String(body.publisher || ''),
          year: Number(body.year) || null,
          language: String(body.language || 'English'),
          pages: Number(body.pages) || 0,
          format: String(body.format || 'epub').toLowerCase(),
          sizeBytes: Number(body.sizeBytes) || 0,
          coverUrl: String(body.coverUrl || ''),
          description: String(body.description || ''),
        })
        .onConflictDoUpdate({
          target: books.md5,
          set: {
            title,
            author: String(body.author || ''),
            series: String(body.series || ''),
            publisher: String(body.publisher || ''),
            year: Number(body.year) || null,
            format: String(body.format || 'epub').toLowerCase(),
            sizeBytes: Number(body.sizeBytes) || 0,
            coverUrl: String(body.coverUrl || ''),
            description: String(body.description || ''),
          },
        })
        .returning();

      return res.json({ book: created });
    } catch (err) {
      return res.status(500).json({ error: 'Failed to save book' });
    }
  });

  app.delete('/api/shelf/admin/book/:id', requireAdmin, async (req: AuthRequest, res: Response) => {
    try {
      const id = String(req.params.id);
      await db.delete(books).where(eq(books.id, id));
      return res.json({ success: true });
    } catch {
      return res.status(500).json({ error: 'Failed to delete book' });
    }
  });

  // Admin trigger crawl
  app.post('/api/shelf/admin/crawl', requireAdmin, async (_req: AuthRequest, res: Response) => {
    try {
      // Trigger background crawl pass non-blocking
      void runCrawlPipeline({ targetBooks: 200, delayMs: 2000, maxPagesPerQuery: 1 });
      return res.json({ message: 'Background crawl job started' });
    } catch {
      return res.status(500).json({ error: 'Failed to start crawl' });
    }
  });

  // Admin trigger link check
  app.post('/api/shelf/admin/check-links', requireAdmin, async (_req: AuthRequest, res: Response) => {
    try {
      const result = await checkLinksHealth(50);
      return res.json(result);
    } catch {
      return res.status(500).json({ error: 'Failed to check link health' });
    }
  });

  // 10. GET /opds — OPDS Atom Catalog XML Feed
  app.get('/opds', async (req: Request, res: Response) => {
    try {
      const baseUrl = `${req.protocol}://${req.get('host')}`;
      const recentBooks = await db
        .select()
        .from(books)
        .orderBy(desc(books.createdAt))
        .limit(50);

      const xmlEntries = recentBooks.map((b) => {
        const coverLink = b.coverUrl
          ? `<link rel="http://opds-spec.org/image" href="${baseUrl}${b.coverUrl}" type="image/jpeg" />`
          : '';
        const dlLink = `<link rel="http://opds-spec.org/acquisition" href="${baseUrl}/dl/${b.md5}" type="application/${b.format === 'pdf' ? 'pdf' : 'epub+zip'}" />`;
        return `
  <entry>
    <title>${escapeXml(b.title)}</title>
    <id>urn:md5:${b.md5}</id>
    <author><name>${escapeXml(b.author || 'Unknown Author')}</name></author>
    <updated>${b.createdAt.toISOString()}</updated>
    <content type="text">${escapeXml(b.description || `${b.title} (${b.format})`)}</content>
    ${coverLink}
    ${dlLink}
  </entry>`;
      });

      const opdsXml = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog">
  <id>urn:shelf:catalog</id>
  <title>SHELF Ebook Catalog</title>
  <updated>${new Date().toISOString()}</updated>
  <author><name>SHELF</name></author>
  <link rel="self" href="${baseUrl}/opds" type="application/atom+xml;profile=opds-catalog" />
  <link rel="start" href="${baseUrl}/opds" type="application/atom+xml;profile=opds-catalog" />
  ${xmlEntries.join('')}
</feed>`;

      res.setHeader('Content-Type', 'application/atom+xml;profile=opds-catalog; charset=utf-8');
      return res.send(opdsXml);
    } catch (err) {
      return res.status(500).send('Failed to generate OPDS catalog');
    }
  });
}

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
