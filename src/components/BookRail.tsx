import { useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { BookRecord } from '../lib/types';
import { BookCard } from './BookCard';

interface BookRailProps {
  id: string;
  title: string;
  books: BookRecord[];
  loading?: boolean;
  top10?: boolean;
  onSelectBook: (book: BookRecord) => void;
  onToast?: (message: string, tone?: 'info' | 'warn' | 'error') => void;
  onRateLimited?: (seconds: number) => void;
}

export function BookRail({
  id,
  title,
  books,
  loading = false,
  top10 = false,
  onSelectBook,
  onToast,
  onRateLimited,
}: BookRailProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  const scrollByAmount = (dir: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    const step = Math.max(320, el.clientWidth * 0.72);
    el.scrollBy({ left: dir * step, behavior: 'smooth' });
  };

  if (!loading && books.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={`rail-heading-${id}`} className="relative py-4">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 flex items-baseline justify-between mb-3">
        <h2 id={`rail-heading-${id}`} className="font-display text-lg sm:text-xl font-semibold text-white tracking-tight">
          {title}
        </h2>
        <span className="text-xs text-zinc-400 font-mono-tabular">
          {loading ? 'Loading' : `${books.length} titles`}
        </span>
      </div>

      <div className="relative group/rail">
        {/* Left chevron */}
        <button
          type="button"
          onClick={() => scrollByAmount(-1)}
          aria-label={`Scroll ${title} left`}
          className="hidden md:flex items-center justify-center absolute left-2 top-[38%] -translate-y-1/2 z-40 w-10 h-10 rounded-full liquid-glass text-white opacity-0 group-hover/rail:opacity-100 focus-visible:opacity-100 transition-opacity focus-visible:outline-2 focus-visible:outline-amber-300"
        >
          <ChevronLeft className="w-5 h-5" aria-hidden="true" />
        </button>

        {/* Right chevron */}
        <button
          type="button"
          onClick={() => scrollByAmount(1)}
          aria-label={`Scroll ${title} right`}
          className="hidden md:flex items-center justify-center absolute right-2 top-[38%] -translate-y-1/2 z-40 w-10 h-10 rounded-full liquid-glass text-white opacity-0 group-hover/rail:opacity-100 focus-visible:opacity-100 transition-opacity focus-visible:outline-2 focus-visible:outline-amber-300"
        >
          <ChevronRight className="w-5 h-5" aria-hidden="true" />
        </button>

        {/* Edge fade masks */}
        <div
          aria-hidden="true"
          className="pointer-events-none hidden sm:block absolute left-0 top-0 bottom-4 w-8 z-20 bg-gradient-to-r from-[#08080d] to-transparent"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none hidden sm:block absolute right-0 top-0 bottom-4 w-10 z-20 bg-gradient-to-l from-[#08080d] to-transparent"
        />

        <div
          ref={scrollerRef}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') scrollByAmount(1);
            if (e.key === 'ArrowLeft') scrollByAmount(-1);
          }}
          className={`rail-scroll flex items-start gap-4 overflow-x-auto snap-x snap-mandatory pt-4 pb-6 focus-visible:outline-2 focus-visible:outline-amber-300 ${
            top10 ? 'pl-6 pr-6 sm:pl-10 sm:pr-8' : 'px-4 sm:px-8'
          }`}
        >
          {loading
            ? Array.from({ length: 8 }).map((_, idx) => (
                <div
                  key={idx}
                  className="shrink-0 w-[152px] sm:w-[178px] aspect-[2/3] rounded-xl bg-white/[0.06] animate-pulse border border-white/10"
                />
              ))
            : (top10 ? books.slice(0, 10) : books).map((book, idx) => (
                <BookCard
                  key={`${id}-${book.md5}`}
                  book={book}
                  rank={top10 ? idx + 1 : undefined}
                  onSelect={onSelectBook}
                  onToast={onToast}
                  onRateLimited={onRateLimited}
                />
              ))}
        </div>
      </div>
    </section>
  );
}
