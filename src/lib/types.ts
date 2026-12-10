export type BookFormat =
  | 'epub'
  | 'pdf'
  | 'mobi'
  | 'azw3'
  | 'cbz'
  | 'cbr'
  | 'fb2'
  | 'rtf'
  | 'txt'
  | 'djvu'
  | 'other';

export type BookSource = 'libgen' | 'gutendex' | 'openlibrary' | 'annas-archive';

export type AvailabilityState = 'available' | 'cached' | 'unavailable' | 'broken' | 'oversized' | 'external';

export interface FormatOption {
  md5: string;
  ext: BookFormat;
  sizeBytes: number;
  pages: number;
  availability: AvailabilityState;
  quality: number;
  directUrl?: string;
}

export interface BookRecord {
  id: string;
  md5: string;
  editionId?: string;
  title: string;
  author: string;
  year: string;
  publisher: string;
  language: string;
  langCode: string;
  dir: 'ltr' | 'rtl';
  pages: number;
  sizeBytes: number;
  formats: FormatOption[];
  primaryExt: BookFormat;
  coverUrl: string;
  source: BookSource;
  sourceBadge: string;
  availability: AvailabilityState;
  quality: number;
  description?: string;
  isbn?: string;
  externalUrl?: string;
  annasUrl: string;
  mirrors: string[];
  broken: boolean;
  oversized: boolean;
  cached: boolean;
}

export interface CategoryDefinition {
  id: string;
  label: string;
  query: string;
  topic?: 'c' | 'l' | 'f';
  queries?: string[];
  accent?: string;
}

export const CATEGORIES: CategoryDefinition[] = [
  {
    id: 'trending',
    label: 'Trending',
    query: 'dune frank herbert',
    queries: ['dune frank herbert', 'three body problem', 'project hail mary', 'atomic habits'],
  },
  { id: 'new-arrivals', label: 'New Arrivals', query: '2025 fiction novel' },
  {
    id: 'manga',
    label: 'Manga Library',
    query: 'one piece',
    topic: 'c',
    queries: ['one piece', 'berserk', 'chainsaw man', 'vagabond', 'naruto', 'jujutsu kaisen'],
  },
  {
    id: 'popular-manga',
    label: 'Popular & Seinen Manga',
    query: 'attack on titan',
    topic: 'c',
    queries: ['attack on titan', 'vinland saga', 'dragon ball', 'monster', 'demon slayer'],
  },
  {
    id: 'comics-graphic',
    label: 'Comics & Graphic Novels',
    query: 'batman',
    topic: 'c',
    queries: ['batman', 'spider-man', 'watchmen', 'saga', 'sandman'],
  },
  { id: 'fiction', label: 'Fiction', query: 'literary fiction novel' },
  { id: 'sci-fi-fantasy', label: 'Sci-Fi & Fantasy', query: 'science fiction space opera' },
  { id: 'thriller-crime', label: 'Thriller & Crime', query: 'detective thriller mystery' },
  { id: 'romance', label: 'Romance', query: 'contemporary romance novel' },
  { id: 'kids-middle-grade', label: 'Kids & Middle Grade', query: 'diary of a wimpy kid' },
  {
    id: 'textbooks',
    label: 'Textbooks',
    query: 'introduction to algorithms',
    queries: ['introduction to algorithms', 'clean code', 'linear algebra', 'python crash course'],
  },
  { id: 'non-fiction', label: 'Non-Fiction', query: 'history philosophy science' },
  { id: 'classics', label: 'Classics', query: 'mary shelley frankenstein' },
];

export interface MirrorStatus {
  host: string;
  healthy: boolean;
  bannedUntil: number | null;
  consecutiveFailures: number;
  inFlight: number;
  successRate7d: number;
  totalRequests7d: number;
  demoted: boolean;
  lastError?: string;
}

export interface SystemStatus {
  degraded: boolean;
  degradedReason: string | null;
  egressMode: 'direct' | 'proxy';
  proxyConfigured: boolean;
  activeMirror: string | null;
  mirrors: MirrorStatus[];
  cacheBytes: number;
  cacheCapBytes: number;
  cacheUsagePct: number;
  storageAlert: boolean;
  cacheHitRatio: number;
  startupSelfTestPassed: boolean;
  updatedAt: string;
}

export interface IngestJob {
  id: string;
  md5: string;
  ext: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  stage: 'queued' | 'fetch' | 'sniff' | 'validate' | 'metadata' | 'thumbnails' | 'cached' | 'failed';
  progress: number;
  totalBytes: number;
  downloadedBytes: number;
  mirror: string | null;
  failoverFrom?: string | null;
  error?: string | null;
  createdAt: string;
  updatedAt: string;
}
