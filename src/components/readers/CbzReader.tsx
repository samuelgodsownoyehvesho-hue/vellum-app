import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Columns,
  Download,
  RefreshCw,
  ScrollText,
} from 'lucide-react';
import type { IngestJob } from '../../lib/types';
import { ensureBookCached, safeParseJsonResponse, startVerifiedDownload } from '../../utils/download';
import { formatBytes } from '../../utils/format';

interface CbzPage {
  index: number;
  name: string;
  url: string;
}

interface CbzReaderProps {
  md5: string;
  ext?: string;
  title?: string;
  onProgressChange: (info: { label: string; pct: number }) => void;
  onToggleChrome: () => void;
}

export function CbzReader({ md5, ext = 'cbz', title, onProgressChange, onToggleChrome }: CbzReaderProps) {
  const [pages, setPages] = useState<CbzPage[]>([]);
  const [pageIdx, setPageIdx] = useState(0);
  const [viewMode, setViewMode] = useState<'single' | 'webtoon'>(() => {
    const saved = localStorage.getItem('vellum_comic_viewmode');
    return saved === 'webtoon' ? 'webtoon' : 'single';
  });
  const [rtl, setRtl] = useState<boolean>(() => localStorage.getItem('vellum_comic_rtl') === '1');
  const [loading, setLoading] = useState(true);
  const [ingestJob, setIngestJob] = useState<IngestJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const storageKey = `vellum_progress_${md5}`;

  useEffect(() => {
    localStorage.setItem('vellum_comic_viewmode', viewMode);
  }, [viewMode]);

  useEffect(() => {
    localStorage.setItem('vellum_comic_rtl', rtl ? '1' : '0');
  }, [rtl]);

  useEffect(() => {
    const ac = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);

    async function loadArchive() {
      await ensureBookCached({
        md5,
        ext,
        signal: ac.signal,
        onProgress: (job) => {
          if (active) setIngestJob(job);
        },
      });

      const r = await fetch(
        `/api/cbz/${encodeURIComponent(md5)}/manifest?ext=${encodeURIComponent(ext)}`,
        { signal: ac.signal }
      );
      const parsed = await safeParseJsonResponse<{ pages?: CbzPage[]; error?: string }>(r);
      if (!r.ok || !parsed.data?.pages) {
        throw new Error(parsed.data?.error || parsed.rawError || `HTTP ${r.status}`);
      }

      if (!active) return;
      const loadedPages = parsed.data.pages;
      setPages(loadedPages);
      try {
        const saved = localStorage.getItem(storageKey);
        if (saved) {
          const p = JSON.parse(saved) as { page?: number };
          if (typeof p.page === 'number' && p.page >= 0 && p.page < loadedPages.length) {
            setPageIdx(p.page);
          }
        }
      } catch {
        // ignore
      }
      setLoading(false);
    }

    loadArchive().catch((err) => {
      if (!active || ac.signal.aborted) return;
      setError(err instanceof Error ? err.message : 'Failed to load comic pages');
      setLoading(false);
    });

    return () => {
      active = false;
      ac.abort();
    };
  }, [attempt, ext, md5, storageKey]);

  const next = useCallback(() => {
    setPageIdx((i) => Math.min(Math.max(0, pages.length - 1), i + 1));
  }, [pages.length]);

  const prev = useCallback(() => {
    setPageIdx((i) => Math.max(0, i - 1));
  }, []);

  // Preload next 2 pages for snappy manga/comic turning
  useEffect(() => {
    if (viewMode !== 'single' || pages.length === 0) return;
    for (const offset of [1, 2]) {
      const target = pages[pageIdx + offset];
      if (target) {
        const img = new Image();
        img.src = target.url;
      }
    }
  }, [pageIdx, pages, viewMode]);

  useEffect(() => {
    if (pages.length === 0) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify({ page: pageIdx, total: pages.length, updatedAt: Date.now() }));
    } catch {
      // ignore
    }
    onProgressChange({
      label: `Page ${pageIdx + 1} of ${pages.length}`,
      pct: Math.round(((pageIdx + 1) / pages.length) * 100),
    });
  }, [onProgressChange, pageIdx, pages.length, storageKey]);

  useEffect(() => {
    if (viewMode !== 'single') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        if (rtl) prev();
        else next();
      } else if (e.key === 'ArrowLeft') {
        if (rtl) next();
        else prev();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [next, prev, rtl, viewMode]);

  if (loading) {
    const pct = ingestJob?.progress ?? 8;
    return (
      <div className="h-[calc(100vh-80px)] flex flex-col items-center justify-center p-8 gap-4">
        <div className="liquid-glass w-full max-w-md rounded-2xl p-6 text-center">
          <p className="text-sm font-medium text-white">
            {ingestJob?.stage === 'fetch'
              ? `Streaming ${ext.toUpperCase()} from ${ingestJob.mirror || 'mirror'}…`
              : ingestJob?.stage === 'sniff' || ingestJob?.stage === 'validate'
              ? 'Verifying comic archive pages…'
              : `Preparing ${ext.toUpperCase()} comic reader…`}
          </p>
          {ingestJob && ingestJob.totalBytes > 0 && (
            <p className="mt-1 text-xs text-zinc-400 font-mono-tabular">
              {formatBytes(ingestJob.downloadedBytes)} / {formatBytes(ingestJob.totalBytes)}
            </p>
          )}
          <div className="mt-4 w-full h-2 rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full bg-amber-300 transition-all duration-300"
              style={{ width: `${Math.max(6, pct)}%` }}
            />
          </div>
          <p className="mt-2 text-xs font-mono-tabular text-amber-200">{pct}%</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="h-[calc(100vh-80px)] flex items-center justify-center p-6">
        <div className="liquid-glass max-w-md w-full rounded-2xl p-6 text-center">
          <AlertTriangle className="w-9 h-9 text-amber-300 mx-auto mb-3" aria-hidden="true" />
          <h2 className="font-display text-lg font-semibold text-white">Comic Stream Interrupted</h2>
          <p className="mt-2 text-xs text-zinc-300 leading-relaxed">{error}</p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={() => setAttempt((a) => a + 1)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-300 hover:bg-amber-200 text-zinc-950 text-xs font-semibold"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              <span>Retry Stream</span>
            </button>
            <button
              type="button"
              onClick={() => void startVerifiedDownload({ md5, ext, title })}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-medium"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              <span>Download {ext.toUpperCase()}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const current = pages[pageIdx];

  return (
    <div className="w-full h-[calc(100vh-80px)] flex flex-col bg-[#060609] select-none">
      {/* Sub-bar mode switcher for Manga/Comic */}
      <div className="flex items-center justify-center gap-2 px-4 py-2 border-b border-white/10 bg-black/50 text-xs">
        <button
          type="button"
          onClick={() => setViewMode('single')}
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg transition-colors ${
            viewMode === 'single' ? 'bg-amber-300 text-zinc-950 font-semibold' : 'bg-white/10 text-zinc-200 hover:bg-white/20'
          }`}
        >
          <Columns className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Single Page</span>
        </button>
        <button
          type="button"
          onClick={() => setViewMode('webtoon')}
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg transition-colors ${
            viewMode === 'webtoon' ? 'bg-amber-300 text-zinc-950 font-semibold' : 'bg-white/10 text-zinc-200 hover:bg-white/20'
          }`}
        >
          <ScrollText className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Webtoon Scroll</span>
        </button>
        {viewMode === 'single' && (
          <button
            type="button"
            onClick={() => setRtl((v) => !v)}
            aria-label="Toggle manga right-to-left reading direction"
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg transition-colors ${
              rtl ? 'bg-emerald-400/25 border border-emerald-400/50 text-emerald-200 font-semibold' : 'bg-white/10 text-zinc-200 hover:bg-white/20'
            }`}
          >
            <ArrowLeftRight className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{rtl ? 'Manga (RTL)' : 'Comic (LTR)'}</span>
          </button>
        )}
      </div>

      {viewMode === 'webtoon' ? (
        <div
          onClick={onToggleChrome}
          className="flex-1 overflow-y-auto px-2 sm:px-6 py-4 flex flex-col items-center gap-2"
        >
          {pages.map((p) => (
            <img
              key={p.index}
              src={p.url}
              alt={`Comic page ${p.index + 1}`}
              loading="lazy"
              className="w-full max-w-3xl h-auto object-contain rounded shadow-xl"
            />
          ))}
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center px-3 py-3 overflow-hidden">
          <button
            type="button"
            onClick={rtl ? next : prev}
            disabled={rtl ? pageIdx >= pages.length - 1 : pageIdx === 0}
            aria-label={rtl ? 'Next manga page' : 'Previous comic page'}
            className="p-3 rounded-xl bg-white/10 hover:bg-white/20 text-white disabled:opacity-25 mr-3 focus-visible:outline-2 focus-visible:outline-amber-300"
          >
            <ChevronLeft className="w-6 h-6" aria-hidden="true" />
          </button>

          {current && (
            <button
              type="button"
              onClick={onToggleChrome}
              aria-label={`Comic page ${pageIdx + 1} of ${pages.length}. Click to toggle controls`}
              className="relative max-h-full max-w-4xl flex items-center justify-center focus-visible:outline-2 focus-visible:outline-amber-300 rounded-lg"
            >
              <img
                src={current.url}
                alt={`Comic page ${pageIdx + 1}`}
                className="max-h-[calc(100vh-155px)] w-auto object-contain rounded-lg shadow-2xl"
              />
            </button>
          )}

          <button
            type="button"
            onClick={rtl ? prev : next}
            disabled={rtl ? pageIdx === 0 : pageIdx >= pages.length - 1}
            aria-label={rtl ? 'Previous manga page' : 'Next comic page'}
            className="p-3 rounded-xl bg-white/10 hover:bg-white/20 text-white disabled:opacity-25 ml-3 focus-visible:outline-2 focus-visible:outline-amber-300"
          >
            <ChevronRight className="w-6 h-6" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
