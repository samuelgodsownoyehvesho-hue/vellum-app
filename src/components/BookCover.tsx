import { useState } from 'react';
import type { BookRecord } from '../lib/types';
import { getFallbackCoverImage } from '../utils/format';

interface BookCoverProps {
  book: BookRecord;
  className?: string;
}

export function BookCover({ book, className = '' }: BookCoverProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const fallbackArt = getFallbackCoverImage(book.md5);

  return (
    <div className={`relative w-full h-full overflow-hidden bg-zinc-900 ${className}`}>
      {!imgFailed && book.coverUrl ? (
        <img
          src={book.coverUrl}
          alt={`Cover of ${book.title} by ${book.author}`}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <div className="relative w-full h-full">
          <img
            src={fallbackArt}
            alt={`Cover of ${book.title} by ${book.author}`}
            loading="lazy"
            className="w-full h-full object-cover opacity-85"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/45 to-black/35 p-3.5 flex flex-col justify-between"
          >
            <span className="text-[11px] font-mono-tabular tracking-wider text-zinc-300/90 uppercase">
              {book.primaryExt}
            </span>
            <div>
              <p className="font-display text-sm font-semibold leading-snug text-white line-clamp-3">
                {book.title}
              </p>
              <p className="mt-1 text-xs text-zinc-300 truncate">{book.author}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
