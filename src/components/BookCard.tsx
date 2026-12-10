import { Download } from 'lucide-react';
import type { BookRecord } from '../lib/types';
import { startVerifiedDownload } from '../utils/download';
import { formatBytes } from '../utils/format';
import { BookCover } from './BookCover';

interface BookCardProps {
  book: BookRecord;
  rank?: number;
  onSelect: (book: BookRecord) => void;
  onToast?: (message: string, tone?: 'info' | 'warn' | 'error') => void;
  onRateLimited?: (seconds: number) => void;
}

export function BookCard({ book, rank, onSelect, onToast, onRateLimited }: BookCardProps) {
  const unavailable = book.broken || book.oversized;

  return (
    <div
      className={`relative shrink-0 snap-start group ${
        rank ? 'pl-12 sm:pl-16 w-[200px] sm:w-[238px]' : 'w-[152px] sm:w-[178px]'
      }`}
    >
      {typeof rank === 'number' && (
        <span
          aria-hidden="true"
          className="top10-numeral pointer-events-none absolute left-1 bottom-2 text-[92px] sm:text-[112px] font-bold z-0"
        >
          {rank}
        </span>
      )}

      <div className="relative z-10 group-hover:z-30 focus-within:z-30 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-[1.08] group-hover:-translate-y-1 motion-reduce:transform-none">
        <div
          className={`relative aspect-[2/3] w-full rounded-xl overflow-hidden border transition-shadow duration-200 ${
            unavailable
              ? 'border-red-400/30 opacity-75'
              : 'border-white/15 group-hover:border-white/40 group-hover:shadow-[0_24px_48px_rgba(0,0,0,0.65)]'
          }`}
        >
          <BookCover book={book} />

          <button
            type="button"
            onClick={() => onSelect(book)}
            aria-label={`Open details for ${book.title} by ${book.author}`}
            className="absolute inset-0 z-10 w-full h-full bg-transparent cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300"
          />

          {/* Distinct source marker for fallback tiers */}
          {book.source !== 'libgen' && (
            <span className="pointer-events-none z-10 absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/80 border border-emerald-400/35 text-[10px] font-medium text-emerald-200">
              {book.source === 'gutendex' ? 'Public Domain' : 'Open Library'}
            </span>
          )}

          {/* Sliding darkened glass plate on hover/focus (AA contrast via darkened plate) */}
          <div className="z-20 pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto absolute inset-x-0 bottom-0 translate-y-2 opacity-0 group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:translate-y-0 group-focus-within:opacity-100 transition-all duration-200 bg-[#0a0a0f]/90 backdrop-blur-xl border-t border-white/25 p-3">
            <button
              type="button"
              onClick={() => onSelect(book)}
              className="block w-full text-left focus:outline-none"
            >
              <h3 className="text-xs font-semibold text-white leading-snug line-clamp-2">
                {book.title}
              </h3>
              <p className="mt-0.5 text-[11px] text-zinc-300 truncate">
                {book.author}
                {book.year ? ` · ${book.year}` : ''}
              </p>
            </button>

            <div className="mt-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 overflow-hidden">
                {book.formats.slice(0, 3).map((fmt) => (
                  <span
                    key={fmt.md5}
                    className="px-1.5 py-0.5 rounded bg-white/10 border border-white/15 text-[10px] font-mono-tabular uppercase text-zinc-200 whitespace-nowrap"
                  >
                    {fmt.ext}
                  </span>
                ))}
              </div>

              {unavailable ? (
                <span className="text-[10px] font-medium text-red-300 whitespace-nowrap">
                  {book.oversized ? 'Oversized' : 'Broken'}
                </span>
              ) : (
                <a
                  href={`/api/file/${book.md5}.${book.primaryExt}?dl=1`}
                  download={`${book.title}.${book.primaryExt}`}
                  aria-label={`Download ${book.title} (${book.primaryExt})`}
                  title={`Download ${formatBytes(book.sizeBytes)}`}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void startVerifiedDownload({
                      md5: book.md5,
                      ext: book.primaryExt,
                      title: book.title,
                      onToast,
                      onRateLimited,
                    });
                  }}
                  className="p-1.5 rounded-lg bg-amber-300 text-zinc-950 hover:bg-amber-200 transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-white"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              )}
            </div>
          </div>
        </div>

        {/* Always-visible clean unboxed metadata below poster for touch/accessibility */}
        <div className="mt-2 px-0.5">
          <p className="text-xs font-medium text-zinc-100 truncate">{book.title}</p>
          <p className="text-[11px] text-zinc-400 truncate">
            {book.author}
            {book.primaryExt ? ` · ${book.primaryExt.toUpperCase()}` : ''}
          </p>
        </div>
      </div>
    </div>
  );
}
