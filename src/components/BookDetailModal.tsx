import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  ExternalLink,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import type { BookRecord, FormatOption, IngestJob } from '../lib/types';
import { formatBytes, isBrowserReadable, isComicFormat } from '../utils/format';
import { BookCover } from './BookCover';

interface BookDetailModalProps {
  book: BookRecord;
  onClose: () => void;
  onOpenReader: (md5: string, ext: string) => void;
  onToast: (message: string, tone?: 'info' | 'warn' | 'error') => void;
  onRateLimited: (seconds: number) => void;
}

export function BookDetailModal({
  book,
  onClose,
  onOpenReader,
  onToast,
  onRateLimited,
}: BookDetailModalProps) {
  const [detail, setDetail] = useState<BookRecord>(book);
  const [selectedFormat, setSelectedFormat] = useState<FormatOption>(
    book.formats[0] || {
      md5: book.md5,
      ext: book.primaryExt,
      sizeBytes: book.sizeBytes,
      pages: book.pages,
      availability: book.availability,
      quality: book.quality,
    }
  );
  const [loadingDetail, setLoadingDetail] = useState(true);
  const [ingestJob, setIngestJob] = useState<IngestJob | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    let active = true;
    setLoadingDetail(true);
    fetch(`/api/book/${encodeURIComponent(selectedFormat.md5)}?preflight=0`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (!active) return;
        if (data.record) {
          setDetail((prev) => ({
            ...data.record,
            // Keep merged multi-format options from search group if larger
            formats: prev.formats.length > (data.record.formats?.length || 0) ? prev.formats : data.record.formats,
          }));
        }
      })
      .catch(() => {
        // Keep search metadata intact if preflight fails
      })
      .finally(() => {
        if (active) setLoadingDetail(false);
      });
    return () => {
      active = false;
    };
  }, [selectedFormat.md5]);

  const handleDownloadWithProgress = async () => {
    const { startVerifiedDownload } = await import('../utils/download');
    await startVerifiedDownload({
      md5: selectedFormat.md5,
      ext: selectedFormat.ext,
      title: detail.title,
      onJobUpdate: (job) => setIngestJob(job),
      onToast,
      onRateLimited,
      onBroken: () => setDetail((d) => ({ ...d, broken: true, availability: 'broken' })),
    });
  };

  const isBroken = detail.broken || selectedFormat.availability === 'broken';
  const isOversized = detail.oversized || selectedFormat.availability === 'oversized';
  const isUnavailable = detail.availability === 'unavailable' || detail.availability === 'external';
  const readable = isBrowserReadable(selectedFormat.ext);
  const comic = isComicFormat(selectedFormat.ext);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-book-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-black/75"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: 8 }}
        transition={{ type: 'spring', stiffness: 300, damping: 30 }}
        onClick={(e) => e.stopPropagation()}
        className="liquid-glass relative w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl p-6 sm:p-8 text-zinc-100"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close book details"
          className="absolute top-4 right-4 z-20 p-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors focus-visible:outline-2 focus-visible:outline-amber-300"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </button>

        <div className="relative z-10 flex flex-col sm:flex-row gap-6 sm:gap-8">
          {/* Cover 2:3 */}
          <div className="w-40 sm:w-48 aspect-[2/3] rounded-xl overflow-hidden border border-white/15 shrink-0 mx-auto sm:mx-0">
            <BookCover book={detail} />
          </div>

          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-300 mb-2">
              <span className="px-2 py-0.5 rounded bg-white/10 border border-white/15 font-medium text-amber-200">
                {detail.sourceBadge}
              </span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1">
                {isBroken ? (
                  <>
                    <AlertTriangle className="w-3.5 h-3.5 text-red-400" aria-hidden="true" />
                    <span className="text-red-300">Broken / Hidden</span>
                  </>
                ) : isOversized ? (
                  <span className="text-amber-300">Exceeds Size Cap</span>
                ) : detail.cached ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                    <span className="text-emerald-200">Cached &amp; Verified</span>
                  </>
                ) : loadingDetail ? (
                  <span className="text-zinc-400">Checking mirror availability</span>
                ) : (
                  <span>{detail.availability === 'external' ? 'Catalog Record Only' : 'Mirror Reachable'}</span>
                )}
              </span>
            </div>

            <h2 id="modal-book-title" className="font-display text-2xl sm:text-3xl font-semibold text-white leading-tight pr-8">
              {detail.title}
            </h2>
            <p className="mt-1.5 text-sm text-zinc-300">
              {detail.author}
              {detail.publisher ? ` · ${detail.publisher}` : ''}
              {detail.year ? ` · ${detail.year}` : ''}
            </p>

            {/* Unboxed structured metadata */}
            <dl className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3 py-3 border-y border-white/10 text-xs">
              <div>
                <dt className="text-zinc-400">Language</dt>
                <dd className="mt-0.5 text-zinc-100 font-medium">
                  {detail.language || 'English'} ({detail.dir.toUpperCase()})
                </dd>
              </div>
              <div>
                <dt className="text-zinc-400">Pages</dt>
                <dd className="mt-0.5 text-zinc-100 font-mono-tabular">
                  {selectedFormat.pages > 0 ? selectedFormat.pages : '—'}
                </dd>
              </div>
              <div>
                <dt className="text-zinc-400">Size</dt>
                <dd className="mt-0.5 text-zinc-100 font-mono-tabular">
                  {formatBytes(selectedFormat.sizeBytes)}
                </dd>
              </div>
              <div>
                <dt className="text-zinc-400">Quality</dt>
                <dd className="mt-0.5 text-zinc-100 font-mono-tabular">{detail.quality}/100</dd>
              </div>
            </dl>

            {/* Format Picker (only formats that exist) */}
            {detail.formats.length > 0 && (
              <div className="mt-4">
                <p className="text-xs font-medium text-zinc-400 mb-2">Available Formats</p>
                <div className="flex flex-wrap gap-2">
                  {detail.formats.map((fmt) => {
                    const active = fmt.md5 === selectedFormat.md5 && fmt.ext === selectedFormat.ext;
                    return (
                      <button
                        key={`${fmt.md5}-${fmt.ext}`}
                        type="button"
                        onClick={() => setSelectedFormat(fmt)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-mono-tabular uppercase transition-colors border whitespace-nowrap focus-visible:outline-2 focus-visible:outline-amber-300 ${
                          active
                            ? 'bg-amber-300 text-zinc-950 border-amber-300 font-semibold'
                            : 'bg-white/[0.05] text-zinc-200 border-white/15 hover:bg-white/10'
                        }`}
                      >
                        {fmt.ext} · {formatBytes(fmt.sizeBytes)}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Live Download Progress % */}
            {ingestJob && ingestJob.status !== 'completed' && ingestJob.status !== 'failed' && (
              <div className="mt-4 p-3 rounded-xl bg-black/40 border border-white/10">
                <div className="flex items-center justify-between text-xs text-zinc-200 mb-1.5">
                  <span>
                    Stage: <strong className="capitalize">{ingestJob.stage}</strong>
                    {ingestJob.mirror ? ` via ${ingestJob.mirror}` : ''}
                  </span>
                  <span className="font-mono-tabular">{ingestJob.progress}%</span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                  <div
                    className="h-full bg-amber-300 transition-all duration-300"
                    style={{ width: `${ingestJob.progress}%` }}
                  />
                </div>
              </div>
            )}

            {/* Broken / Oversized / External Warning */}
            {isBroken && (
              <div className="mt-4 p-3 rounded-xl bg-red-950/60 border border-red-400/30 text-xs text-red-200">
                This file failed cryptographic format &amp; integrity verification across mirrors, so direct download has been disabled.
              </div>
            )}

            {isOversized && (
              <div className="mt-4 p-3 rounded-xl bg-amber-950/60 border border-amber-400/30 text-xs text-amber-200">
                This file exceeds the server cache limit (`MAX_FILE_MB`).
              </div>
            )}

            {/* Primary Actions */}
            <div className="mt-6 flex flex-wrap items-center gap-3">
              {!isBroken && !isOversized && !isUnavailable && readable && (
                <button
                  type="button"
                  onClick={() => onOpenReader(selectedFormat.md5, selectedFormat.ext)}
                  className="glass-press inline-flex items-center gap-2 px-5 py-2.5 min-h-[44px] rounded-xl bg-amber-300 hover:bg-amber-200 text-zinc-950 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-white"
                >
                  <BookOpen className="w-4 h-4" aria-hidden="true" />
                  <span>{comic ? 'Read Comic / Manga' : 'Read in Browser'}</span>
                </button>
              )}

              {!isBroken && !isOversized && !isUnavailable && !readable && (
                <button
                  type="button"
                  onClick={() => onOpenReader(selectedFormat.md5, selectedFormat.ext)}
                  className="glass-press inline-flex items-center gap-2 px-4 py-2.5 min-h-[44px] rounded-xl bg-white/10 hover:bg-white/15 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-300"
                >
                  <BookOpen className="w-4 h-4" aria-hidden="true" />
                  <span>App Reader Info</span>
                </button>
              )}

              {!isBroken && !isOversized && !isUnavailable && (
                <button
                  type="button"
                  onClick={handleDownloadWithProgress}
                  className="glass-press inline-flex items-center gap-2 px-5 py-2.5 min-h-[44px] rounded-xl bg-white/12 hover:bg-white/20 border border-white/20 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-300"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  <span>1-Click Download {selectedFormat.ext.toUpperCase()}</span>
                </button>
              )}

              {detail.externalUrl && detail.source !== 'libgen' && (
                <a
                  href={detail.externalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 min-h-[44px] rounded-xl border border-emerald-400/30 bg-emerald-400/10 hover:bg-emerald-400/20 text-emerald-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                >
                  <span>Source Page</span>
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              )}
            </div>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
