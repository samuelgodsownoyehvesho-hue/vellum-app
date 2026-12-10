import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Search,
  WifiOff,
  X,
} from 'lucide-react';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { BookCard } from './components/BookCard';
import { BookDetailModal } from './components/BookDetailModal';
import { BookRail } from './components/BookRail';
import { DmcaPage } from './components/DmcaPage';
import { FloatingDock } from './components/FloatingDock';
import { HeroBanner } from './components/HeroBanner';
import { ReaderView } from './components/ReaderView';
import { RequestBookModal } from './components/RequestBookModal';
import { StatusModal } from './components/StatusModal';
import { TopBar } from './components/TopBar';
import { CATEGORIES, type BookRecord, type SystemStatus } from './lib/types';

interface CategoryRailData {
  id: string;
  label: string;
  books: BookRecord[];
}

interface ToastItem {
  id: number;
  message: string;
  tone: 'info' | 'warn' | 'error';
}

function parseRoute(pathname: string, search: string): {
  view: 'home' | 'reader' | 'dmca';
  md5?: string;
  ext?: string;
} {
  if (pathname.startsWith('/read/')) {
    const md5 = decodeURIComponent(pathname.slice('/read/'.length)).split('/')[0];
    const params = new URLSearchParams(search);
    const ext = params.get('ext') || undefined;
    if (md5) return { view: 'reader', md5, ext };
  }
  if (pathname === '/dmca') {
    return { view: 'dmca' };
  }
  return { view: 'home' };
}

export default function App() {
  const [route, setRoute] = useState(() => parseRoute(window.location.pathname, window.location.search));
  const [categories, setCategories] = useState<CategoryRailData[]>([]);
  const [loadingCategories, setLoadingCategories] = useState(true);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [selectedBook, setSelectedBook] = useState<BookRecord | null>(null);
  const [requestOpen, setRequestOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);

  // Search state
  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [formatFilter, setFormatFilter] = useState<string>('');
  const [searchResults, setSearchResults] = useState<BookRecord[]>([]);
  const [searchPage, setSearchPage] = useState(1);
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMoreResults, setHasMoreResults] = useState(false);
  const [loosenedHint, setLoosenedHint] = useState(false);

  // Network / rate-limit / toast states
  const [offline, setOffline] = useState(!navigator.onLine);
  const [rateLimitCountdown, setRateLimitCountdown] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [visibleRailCount, setVisibleRailCount] = useState(4);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  const lastReadMd5 =
    typeof window !== 'undefined' ? localStorage.getItem('vellum_last_read_md5') : null;

  const pushToast = useCallback((message: string, tone: 'info' | 'warn' | 'error' = 'info') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5500);
  }, []);

  const navigate = useCallback((to: string) => {
    window.history.pushState({}, '', to);
    setRoute(parseRoute(window.location.pathname, window.location.search));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname, window.location.search));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (rateLimitCountdown <= 0) return;
    const t = window.setTimeout(() => setRateLimitCountdown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [rateLimitCountdown]);

  const fetchStatus = useCallback(() => {
    fetch('/api/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: SystemStatus | null) => {
        if (d) setStatus(d);
      })
      .catch(() => undefined);
  }, []);

  const fetchCategories = useCallback(() => {
    setLoadingCategories(true);
    fetch('/api/categories')
      .then((r) => (r.ok ? r.json() : { categories: [] }))
      .then((d) => {
        setCategories(d.categories || []);
      })
      .catch(() => undefined)
      .finally(() => setLoadingCategories(false));
  }, []);

  useEffect(() => {
    fetchStatus();
    fetchCategories();
    const timer = window.setInterval(fetchStatus, 30_000);
    return () => window.clearInterval(timer);
  }, [fetchCategories, fetchStatus]);

  useEffect(() => {
    if (categories.length <= visibleRailCount) return;
    const t = window.setTimeout(() => {
      setVisibleRailCount(categories.length);
    }, 150);
    return () => window.clearTimeout(t);
  }, [categories.length, visibleRailCount]);

  const [activeCategory, setActiveCategory] = useState<string>('');

  const executeSearch = useCallback(
    async (q: string, fmt: string, pageNum: number, append: boolean, categoryId?: string) => {
      const targetCategory = categoryId !== undefined ? categoryId : activeCategory;
      if (!q.trim() && !targetCategory) {
        setSearchResults([]);
        setActiveQuery('');
        setHasMoreResults(false);
        return;
      }

      if (append) setLoadingMore(true);
      else setSearching(true);

      try {
        const params = new URLSearchParams({
          q: q.trim(),
          page: String(pageNum),
        });
        if (fmt) params.set('format', fmt);
        if (targetCategory) params.set('category', targetCategory);

        const res = await fetch(`/api/search?${params.toString()}`);
        if (res.status === 429) {
          const body = await res.json().catch(() => ({}));
          const retry = Number(res.headers.get('Retry-After') || body.retryAfter || 30);
          setRateLimitCountdown(retry);
          return;
        }
        if (!res.ok) throw new Error(`Search returned HTTP ${res.status}`);
        const data = await res.json();
        const incoming: BookRecord[] = data.results || [];
        setLoosenedHint(Boolean(data.loosened));
        setActiveQuery(q.trim() || CATEGORIES.find((c) => c.id === targetCategory)?.label || '');
        setSearchPage(pageNum);
        setHasMoreResults(incoming.length >= 12);
        setSearchResults((prev) => {
          if (!append) return incoming;
          const seen = new Set(prev.map((b) => b.md5));
          return [...prev, ...incoming.filter((b) => !seen.has(b.md5))];
        });
      } catch (err) {
        pushToast(err instanceof Error ? err.message : 'Search failed', 'error');
      } finally {
        setSearching(false);
        setLoadingMore(false);
      }
    },
    [activeCategory, pushToast]
  );

  // Infinite scroll observer for search results
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !activeQuery || !hasMoreResults || loadingMore || searching) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          void executeSearch(activeQuery, formatFilter, searchPage + 1, true, activeCategory);
        }
      },
      { rootMargin: '200px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [activeCategory, activeQuery, executeSearch, formatFilter, hasMoreResults, loadingMore, searchPage, searching]);

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    setActiveCategory('');
    void executeSearch(queryInput, formatFilter, 1, false, '');
  };

  const handleJumpSection = (id: string) => {
    if (route.view !== 'home') {
      navigate('/');
      setTimeout(() => {
        document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
      }, 120);
      return;
    }
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
  };

  // Hero book: prefer a readable, downloadable edition from curated rails
  const allRailBooks = categories.flatMap((c) => c.books);
  const heroBook =
    allRailBooks.find(
      (b) => b.availability !== 'external' && !b.broken && !b.oversized && b.formats.length > 0
    ) ||
    allRailBooks[0] ||
    searchResults[0] ||
    null;

  if (route.view === 'reader' && route.md5) {
    return (
      <AppErrorBoundary>
        <ReaderView
          md5={route.md5}
          initialExt={route.ext}
          onBack={() => navigate('/')}
          onToast={pushToast}
        />
      </AppErrorBoundary>
    );
  }

  return (
    <div className="relative min-h-screen flex flex-col pb-24">
      <div className="mesh-canvas" aria-hidden="true" />

      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-4 focus:py-2 focus:rounded-xl focus:bg-amber-300 focus:text-zinc-950 focus:font-semibold"
      >
        Skip to content
      </a>

      <TopBar
        onNavigateHome={() => navigate('/')}
        onJumpSection={handleJumpSection}
        onOpenRequest={() => setRequestOpen(true)}
        onOpenStatus={() => setStatusOpen(true)}
      />

      {/* Offline / Degraded / 429 Banners */}
      {offline && (
        <div
          role="status"
          className="bg-amber-950/85 border-b border-amber-400/30 px-4 py-2.5 text-center text-xs text-amber-100 flex items-center justify-center gap-2"
        >
          <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>You appear offline. Cached books and saved reading progress remain available.</span>
        </div>
      )}

      {status?.degraded && (
        <div
          role="status"
          className="bg-amber-950/75 border-b border-amber-400/30 px-4 py-2.5 text-center text-xs text-amber-100 flex items-center justify-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" aria-hidden="true" />
          <span>{status.degradedReason || 'Degraded mirror mode active.'}</span>
          <button
            type="button"
            onClick={() => setStatusOpen(true)}
            className="underline font-semibold hover:text-white ml-1"
          >
            Details
          </button>
        </div>
      )}

      {rateLimitCountdown > 0 && (
        <div
          role="alert"
          className="bg-red-950/85 border-b border-red-400/35 px-4 py-2.5 text-center text-xs text-red-100 font-mono-tabular"
        >
          Rate limit reached (429). Please wait {rateLimitCountdown}s before retrying.
        </div>
      )}

      {route.view === 'dmca' ? (
        <DmcaPage onBack={() => navigate('/')} />
      ) : (
        <main id="main-content" className="flex-1">
          <HeroBanner
            book={heroBook}
            onRead={(b) => navigate(`/read/${b.md5}?ext=${b.primaryExt}`)}
            onInspect={(b) => setSelectedBook(b)}
            onToast={pushToast}
            onRateLimited={(sec) => setRateLimitCountdown(sec)}
          />

          {/* Search Row */}
          <section
            id="search-catalog"
            aria-label="Search catalog"
            className="max-w-[1440px] mx-auto px-4 sm:px-8 pt-8 pb-4"
          >
            <form onSubmit={handleSearchSubmit} className="flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <label htmlFor="catalog-search-input" className="sr-only">
                  Search books by title, author, or ISBN
                </label>
                <Search
                  className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400"
                  aria-hidden="true"
                />
                <input
                  id="catalog-search-input"
                  ref={searchInputRef}
                  type="search"
                  value={queryInput}
                  onChange={(e) => setQueryInput(e.target.value)}
                  placeholder="Search title, author, or ISBN (e.g., diary of a wimpy kid)"
                  className="w-full pl-11 pr-10 py-3 min-h-[46px] rounded-2xl liquid-glass text-sm text-white placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-amber-300 [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-cancel-button]:hidden"
                />
                {queryInput && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setQueryInput('');
                      setActiveQuery('');
                      setActiveCategory('');
                      setSearchResults([]);
                    }}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-zinc-400 hover:text-white"
                  >
                    <X className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
              </div>

              <button
                type="submit"
                className="glass-press px-6 py-3 min-h-[46px] rounded-2xl bg-amber-300 hover:bg-amber-200 text-zinc-950 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-white"
              >
                Search Catalog
              </button>
            </form>

            {/* Format filter controls */}
            <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Filter by format">
              {['', 'epub', 'pdf', 'cbz', 'cbr', 'mobi', 'fb2'].map((fmt) => {
                const active = formatFilter === fmt;
                return (
                  <button
                    key={fmt || 'all'}
                    type="button"
                    onClick={() => {
                      setFormatFilter(fmt);
                      if (activeQuery || activeCategory) {
                        void executeSearch(activeCategory ? '' : activeQuery, fmt, 1, false, activeCategory);
                      }
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium uppercase tracking-wide transition-colors border whitespace-nowrap ${
                      active
                        ? 'bg-white/20 text-white border-white/40'
                        : 'bg-white/[0.04] text-zinc-300 border-white/10 hover:bg-white/10'
                    }`}
                  >
                    {fmt ? fmt : 'All Formats'}
                  </button>
                );
              })}
            </div>

            {/* Category discovery shortcuts */}
            <div className="mt-3 flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none" role="group" aria-label="Browse by category">
              <span className="text-xs text-zinc-400 font-medium shrink-0">Categories:</span>
              {CATEGORIES.map((cat) => {
                const active = activeCategory === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      setQueryInput(cat.label);
                      setActiveCategory(cat.id);
                      void executeSearch('', formatFilter, 1, false, cat.id);
                    }}
                    className={`px-3 py-1 rounded-full text-xs font-medium whitespace-nowrap shrink-0 transition-colors border ${
                      active
                        ? 'bg-amber-300 text-zinc-950 border-amber-300 font-semibold'
                        : 'bg-white/[0.06] text-zinc-300 border-white/10 hover:bg-white/15 hover:text-white'
                    }`}
                  >
                    {cat.label}
                  </button>
                );
              })}
            </div>

            {/* Active Search Results / Empty / Zero-Result States */}
            {searching ? (
              <div className="mt-6 grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-5">
                {Array.from({ length: 12 }).map((_, i) => (
                  <div
                    key={i}
                    className="aspect-[2/3] rounded-xl bg-white/[0.06] animate-pulse border border-white/10"
                  />
                ))}
              </div>
            ) : activeQuery ? (
              <div className="mt-6">
                <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
                  <h2 className="font-display text-xl font-semibold text-white">
                    Results for &ldquo;{activeQuery}&rdquo;
                  </h2>
                  <p className="text-xs text-zinc-400 font-mono-tabular">
                    {searchResults.length} grouped editions
                    {loosenedHint ? ' · broadened query' : ''}
                  </p>
                </div>

                {searchResults.length === 0 ? (
                  <div className="liquid-glass rounded-2xl p-6 sm:p-8 text-center">
                    <div className="relative z-10 max-w-lg mx-auto">
                      <h3 className="font-display text-lg font-semibold text-white">
                        No direct editions matched &ldquo;{activeQuery}&rdquo;
                      </h3>
                      <p className="mt-2 text-xs text-zinc-300">
                        Try a curated category below or request the title for indexing.
                      </p>
                      <div className="mt-4 flex flex-wrap justify-center gap-2">
                        {CATEGORIES.slice(0, 7).map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => {
                              setQueryInput(c.label);
                              setActiveCategory(c.id);
                              void executeSearch('', formatFilter, 1, false, c.id);
                            }}
                            className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs text-zinc-100"
                          >
                            {c.label}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => setRequestOpen(true)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-300/20 border border-amber-300/40 text-xs text-amber-200 hover:bg-amber-300/30"
                        >
                          Request This Title
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-6 gap-x-4 gap-y-7">
                      {searchResults.map((book) => (
                        <BookCard
                          key={`search-${book.md5}`}
                          book={book}
                          onSelect={(b) => setSelectedBook(b)}
                          onToast={pushToast}
                          onRateLimited={(sec) => setRateLimitCountdown(sec)}
                        />
                      ))}
                    </div>

                    {loadingMore && (
                      <div className="mt-6 grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-4">
                        {Array.from({ length: 6 }).map((_, i) => (
                          <div
                            key={i}
                            className="aspect-[2/3] rounded-xl bg-white/[0.06] animate-pulse border border-white/10"
                          />
                        ))}
                      </div>
                    )}
                    <div ref={sentinelRef} className="h-6" aria-hidden="true" />
                  </>
                )}
              </div>
            ) : (
              <p className="mt-3 text-xs text-zinc-400">
                Enter a title, author, or ISBN above, or browse curated rails below.
              </p>
            )}
          </section>

          {/* Curated Netflix-style Rails */}
          <div id="category-rails" className="space-y-2 pt-2">
            {loadingCategories
              ? CATEGORIES.slice(0, 3).map((cat) => (
                  <BookRail
                    key={cat.id}
                    id={cat.id}
                    title={cat.label}
                    books={[]}
                    loading
                    onSelectBook={setSelectedBook}
                  />
                ))
              : categories.slice(0, visibleRailCount).map((rail, idx) => (
                  <BookRail
                    key={rail.id}
                    id={rail.id}
                    title={rail.label}
                    books={rail.books}
                    top10={idx === 0}
                    onSelectBook={setSelectedBook}
                    onToast={pushToast}
                    onRateLimited={(sec) => setRateLimitCountdown(sec)}
                  />
                ))}
          </div>
        </main>
      )}

      {/* Legal Disclaimer Footer (Catch #12) */}
      <footer className="mt-16 border-t border-white/10 bg-[#07070b]/90">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-8 py-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-zinc-400">
          <p className="max-w-2xl leading-relaxed">
            Nothing indexed from external mirrors is licensed or claimed to be hosted permanently by Vellum. Public domain works are explicitly badged from Gutendex and Open Library.
          </p>
          <div className="flex items-center gap-5 shrink-0">
            <a
              href="/dmca"
              onClick={(e) => {
                e.preventDefault();
                navigate('/dmca');
              }}
              className="text-zinc-200 hover:text-amber-300 underline underline-offset-4"
            >
              DMCA &amp; Takedowns
            </a>
            <button
              type="button"
              onClick={() => setRequestOpen(true)}
              className="text-zinc-200 hover:text-amber-300 underline underline-offset-4"
            >
              Request a Book
            </button>
          </div>
        </div>
      </footer>

      <FloatingDock
        activeTab={route.view === 'home' ? (activeQuery ? 'search' : 'discover') : 'discover'}
        lastReadMd5={lastReadMd5}
        onDiscover={() => handleJumpSection('discover-hero')}
        onFocusSearch={() => {
          handleJumpSection('search-catalog');
          setTimeout(() => searchInputRef.current?.focus(), 200);
        }}
        onResumeLastRead={() => {
          if (lastReadMd5) navigate(`/read/${lastReadMd5}`);
        }}
        onOpenRequest={() => setRequestOpen(true)}
        onOpenStatus={() => setStatusOpen(true)}
      />

      {selectedBook && (
        <BookDetailModal
          book={selectedBook}
          onClose={() => setSelectedBook(null)}
          onOpenReader={(md5, ext) => {
            setSelectedBook(null);
            navigate(`/read/${md5}?ext=${ext}`);
          }}
          onToast={pushToast}
          onRateLimited={(sec) => setRateLimitCountdown(sec)}
        />
      )}

      {requestOpen && (
        <RequestBookModal onClose={() => setRequestOpen(false)} />
      )}

      {statusOpen && (
        <StatusModal
          status={status}
          onRefresh={fetchStatus}
          onClose={() => setStatusOpen(false)}
        />
      )}

      {/* Toast stack */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed top-20 right-4 z-50 flex flex-col gap-2 max-w-sm w-[calc(100%-32px)]"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`liquid-glass rounded-xl px-4 py-3 text-xs border ${
                t.tone === 'error'
                  ? 'border-red-400/40 text-red-100'
                  : t.tone === 'warn'
                  ? 'border-amber-300/40 text-amber-100'
                  : 'border-white/25 text-zinc-100'
              }`}
            >
              <span className="relative z-10">{t.message}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
