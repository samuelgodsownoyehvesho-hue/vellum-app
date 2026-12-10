import { relations, sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const tsvector = customType<{ data: string }>({
  dataType() {
    return 'tsvector';
  },
});

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull().default(''),
  isAnonymous: boolean('is_anonymous').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const storeAdmins = pgTable('store_admins', {
  id: uuid('id').defaultRandom().primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const books = pgTable(
  'books',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    md5: text('md5').notNull().unique(),
    title: text('title').notNull(),
    author: text('author').notNull().default(''),
    series: text('series').notNull().default(''),
    isbn13: text('isbn13').notNull().default(''),
    publisher: text('publisher').notNull().default(''),
    year: integer('year'),
    language: text('language').notNull().default('English'),
    pages: integer('pages').notNull().default(0),
    format: text('format').notNull().default('epub'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull().default(0),
    coverUrl: text('cover_url').notNull().default(''),
    description: text('description').notNull().default(''),
    fts: tsvector('fts').generatedAlwaysAs(
      (): ReturnType<typeof sql> =>
        sql`setweight(to_tsvector('simple', coalesce(title, '')), 'A') || setweight(to_tsvector('simple', coalesce(author, '')), 'B') || setweight(to_tsvector('simple', coalesce(description, '')), 'D')`
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('idx_books_fts').using('gin', t.fts),
    index('idx_books_title_trgm').using('gin', t.title.op('gin_trgm_ops')),
  ]
);

export const links = pgTable(
  'links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    host: text('host').notNull(),
    url: text('url').notNull(),
    checkedAt: timestamp('checked_at', { withTimezone: true }).defaultNow().notNull(),
    ok: boolean('ok').notNull().default(true),
  },
  (t) => [
    index('idx_links_book_ok').on(t.bookId, t.ok),
    uniqueIndex('idx_links_book_host').on(t.bookId, t.host),
  ]
);

export const categories = pgTable('categories', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  sort: integer('sort').notNull().default(0),
});

export const bookCategories = pgTable(
  'book_categories',
  {
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.bookId, t.categoryId] })]
);

export const progress = pgTable(
  'progress',
  {
    userId: text('user_id').notNull(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    cfi: text('cfi').notNull().default(''),
    percent: numeric('percent', { precision: 6, scale: 3 }).notNull().default('0'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.bookId] })]
);

export const myList = pgTable(
  'my_list',
  {
    userId: text('user_id').notNull(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.bookId] })]
);

export const downloads = pgTable('downloads', {
  id: uuid('id').defaultRandom().primaryKey(),
  bookId: uuid('book_id').references(() => books.id, { onDelete: 'set null' }),
  userId: text('user_id'),
  ipHash: text('ip_hash').notNull().default(''),
  ts: timestamp('ts', { withTimezone: true }).defaultNow().notNull(),
});

export const booksRelations = relations(books, ({ many }) => ({
  links: many(links),
  bookCategories: many(bookCategories),
}));

export const linksRelations = relations(links, ({ one }) => ({
  book: one(books, {
    fields: [links.bookId],
    references: [books.id],
  }),
}));

export const categoriesRelations = relations(categories, ({ many }) => ({
  bookCategories: many(bookCategories),
}));

export const bookCategoriesRelations = relations(bookCategories, ({ one }) => ({
  book: one(books, {
    fields: [bookCategories.bookId],
    references: [books.id],
  }),
  category: one(categories, {
    fields: [bookCategories.categoryId],
    references: [categories.id],
  }),
}));
