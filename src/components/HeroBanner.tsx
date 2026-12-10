import { BookOpen, Download, Info } from 'lucide-react';
import heroEditorialImg from '../assets/images/hero_editorial_library_1796752785566.jpg';
import type { BookRecord } from '../lib/types';
import { startVerifiedDownload } from '../utils/download';
import { formatBytes, isBrowserReadable } from '../utils/format';
import { BookCover } from './BookCover';

interface HeroBannerProps {
  book: BookRecord | null;
  onRead: (book: BookRecord) => void;
  onInspect: (book: BookRecord) => void;
  onToast?: (message: string, tone?: 'info' | 'warn' | 'error') => void;
  onRateLimited?: (seconds: number) => void;
}

export function HeroBanner({ book, onRead, onInspect, onToast, onRateLimited }: HeroBannerProps) {
  const heroBg = heroEditorialImg;
  const title = book?.title || 'Discover Your Next Edition';
  const author = book?.author || 'Curated Open & Mirror Catalog';
  const synopsis = book
    ? `${author}${book.publisher ? ` · ${book.publisher}` : ''}${book.year ? ` (${book.year})` : ''}. Ready to read directly in your browser with progress saved locally or download in available formats.`
    : 'Streamlined discovery across Library Genesis mirrors, Project Gutenberg public domain editions, and Open Library archives.';

  const hasFile = Boolean(book && book.availability !== 'external' && book.formats.length > 0);
  const readable = book ? hasFile && isBrowserReadable(book.primaryExt) : true;
  const blocked = Boolean(book?.broken || book?.oversized || !hasFile);

  return (
    <section
      id="discover-hero"
      className="relative w-full aspect-[4/5] sm:aspect-[16/9] max-h-[680px] min-h-[460px] overflow-hidden border-b border-white/10"
    >
      {/* Full-bleed atmospheric backdrop */}
      <img
        src={heroBg}
        alt="Atmospheric architectural reading room"
        fetchPriority="high"
        decoding="async"
        className="absolute inset-0 w-full h-full object-cover object-center scale-[1.02]"
      />
      {/* Measured contrast scrim for >=4.5:1 AA text legibility */}
      <div className="absolute inset-0 bg-gradient-to-t from-[#08080d] via-[#08080d]/70 to-black/35" />
      <div className="absolute inset-0 bg-gradient-to-r from-[#08080d]/95 via-[#08080d]/60 to-transparent" />

      <div className="relative z-10 h-full max-w-[1440px] mx-auto px-4 sm:px-8 pb-10 pt-8 flex items-end justify-between gap-8">
        <div className="max-w-2xl min-h-[220px] flex flex-col justify-end">
          {book && (
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md border border-white/20 bg-black/55 text-xs font-mono-tabular text-amber-200 mb-4">
              <span className="uppercase">{hasFile ? book.primaryExt : 'CATALOG'}</span>
              <span aria-hidden="true">·</span>
              <span>{hasFile ? formatBytes(book.sizeBytes) : 'External'}</span>
              <span aria-hidden="true">·</span>
              <span>{book.sourceBadge}</span>
            </div>
          )}

          <h1
            className="font-display text-3xl sm:text-5xl lg:text-6xl font-semibold tracking-tight text-white leading-[1.08]"
            style={{ textWrap: 'balance' }}
          >
            {title}
          </h1>

          <p className="mt-3 text-sm sm:text-base text-zinc-200/95 leading-relaxed line-clamp-2 max-w-xl">
            {synopsis}
          </p>

          {book && (
            <div className="mt-6 flex flex-wrap items-center gap-3">
              {!blocked && readable && (
                <button
                  type="button"
                  onClick={() => onRead(book)}
                  className="glass-press inline-flex items-center gap-2 px-5 py-2.5 min-h-[44px] rounded-xl bg-amber-300 hover:bg-amber-200 text-zinc-950 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <BookOpen className="w-4 h-4" aria-hidden="true" />
                  <span>Read Now</span>
                </button>
              )}

              {!blocked && (
                <a
                  href={`/api/file/${book.md5}.${book.primaryExt}?dl=1`}
                  download={`${book.title}.${book.primaryExt}`}
                  onClick={(e) => {
                    e.preventDefault();
                    void startVerifiedDownload({
                      md5: book.md5,
                      ext: book.primaryExt,
                      title: book.title,
                      onToast,
                      onRateLimited,
                    });
                  }}
                  className="liquid-glass glass-press inline-flex items-center gap-2 px-5 py-2.5 min-h-[44px] rounded-xl text-white text-sm font-medium hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  <span>Download {book.primaryExt.toUpperCase()}</span>
                </a>
              )}

              <button
                type="button"
                onClick={() => onInspect(book)}
                className="inline-flex items-center gap-2 px-4 py-2.5 min-h-[44px] rounded-xl border border-white/20 bg-black/45 hover:bg-black/65 text-zinc-100 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300"
              >
                <Info className="w-4 h-4" aria-hidden="true" />
                <span>Editions &amp; Info</span>
              </button>
            </div>
          )}
        </div>

        {/* Desktop featured poster */}
        {book && (
          <div className="hidden lg:block w-52 aspect-[2/3] rounded-xl overflow-hidden shadow-2xl border border-white/15 shrink-0">
            <BookCover book={book} />
          </div>
        )}
      </div>
    </section>
  );
}
