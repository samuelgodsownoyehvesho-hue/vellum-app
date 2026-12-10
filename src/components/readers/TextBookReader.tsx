import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronLeft, ChevronRight, Download, RefreshCw } from 'lucide-react';
import type { IngestJob } from '../../lib/types';
import { ensureBookCached, safeParseJsonResponse, startVerifiedDownload } from '../../utils/download';
import { formatBytes } from '../../utils/format';
import type { TocEntry } from './EpubReader';

interface ChapterDoc {
  title: string;
  pages: string[];
}

interface TextBookReaderProps {
  md5: string;
  ext: string;
  title?: string;
  langCode: string;
  dir: 'ltr' | 'rtl';
  fontSize: number;
  theme: 'light' | 'sepia' | 'dark';
  onTocLoaded: (toc: TocEntry[]) => void;
  onChapterJumpRef: React.MutableRefObject<((chapterIndex: number) => void) | null>;
  onProgressChange: (info: { label: string; pct: number }) => void;
  onToggleChrome: () => void;
}

export function TextBookReader({
  md5,
  ext,
  title,
  langCode,
  dir,
  fontSize,
  theme,
  onTocLoaded,
  onChapterJumpRef,
  onProgressChange,
  onToggleChrome,
}: TextBookReaderProps) {
  const [loading, setLoading] = useState(true);
  const [ingestJob, setIngestJob] = useState<IngestJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chapters, setChapters] = useState<ChapterDoc[]>([]);
  const [chapterIdx, setChapterIdx] = useState(0);
  const [pageIdx, setPageIdx] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const touchStartX = useRef<number | null>(null);
  const storageKey = `vellum_progress_${md5}`;

  useEffect(() => {
    const ac = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);

    async function loadTextBook() {
      await ensureBookCached({
        md5,
        ext,
        signal: ac.signal,
        onProgress: (job) => {
          if (active) setIngestJob(job);
        },
      });

      const res = await fetch(
        `/api/book/${encodeURIComponent(md5)}/reader-html?ext=${encodeURIComponent(ext)}`,
        { signal: ac.signal }
      );
      const parsed = await safeParseJsonResponse<{ chapters?: ChapterDoc[]; error?: string }>(res);
      if (!res.ok || !parsed.data?.chapters || parsed.data.chapters.length === 0) {
        throw new Error(parsed.data?.error || parsed.rawError || `HTTP ${res.status}`);
      }

      if (!active) return;
      const loaded = parsed.data.chapters;
      const tocList: TocEntry[] = loaded.map((ch, idx) => ({
        id: `text-ch-${idx}`,
        label: ch.title || `Section ${idx + 1}`,
        href: `#ch-${idx}`,
        chapterIndex: idx,
      }));

      let restoredChapter = 0;
      let restoredPage = 0;
      try {
        const saved = localStorage.getItem(storageKey);
        if (saved) {
          const parsedSave = JSON.parse(saved) as { chapterIndex?: number; pageIndex?: number };
          if (
            typeof parsedSave.chapterIndex === 'number' &&
            parsedSave.chapterIndex >= 0 &&
            parsedSave.chapterIndex < loaded.length
          ) {
            restoredChapter = parsedSave.chapterIndex;
            const maxP = Math.max(0, loaded[restoredChapter].pages.length - 1);
            restoredPage = Math.min(maxP, Math.max(0, parsedSave.pageIndex || 0));
          }
        }
      } catch {
        // ignore
      }

      setChapters(loaded);
      setChapterIdx(restoredChapter);
      setPageIdx(restoredPage);
      onTocLoaded(tocList);
      setLoading(false);
    }

    loadTextBook().catch((err) => {
      if (!active || ac.signal.aborted) return;
      setError(err instanceof Error ? err.message : 'Failed to parse edition');
      setLoading(false);
    });

    return () => {
      active = false;
      ac.abort();
    };
  }, [attempt, ext, md5, onTocLoaded, storageKey]);

  useEffect(() => {
    if (chapters.length === 0) return;
    const current = chapters[chapterIdx];
    if (!current) return;
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({ chapterIndex: chapterIdx, pageIndex: pageIdx, updatedAt: Date.now() })
      );
    } catch {
      // ignore
    }

    const totalPages = chapters.reduce((acc, c) => acc + c.pages.length, 0);
    const pagesBefore = chapters.slice(0, chapterIdx).reduce((acc, c) => acc + c.pages.length, 0);
    const globalPage = pagesBefore + pageIdx + 1;
    const pct = totalPages > 0 ? Math.round((globalPage / totalPages) * 100) : 0;
    onProgressChange({
      label: `Sec ${chapterIdx + 1}/${chapters.length} · Pg ${pageIdx + 1}/${current.pages.length}`,
      pct,
    });
  }, [chapterIdx, chapters, onProgressChange, pageIdx, storageKey]);

  const goNext = useCallback(() => {
    const current = chapters[chapterIdx];
    if (!current) return;
    if (pageIdx < current.pages.length - 1) {
      setPageIdx((p) => p + 1);
    } else if (chapterIdx < chapters.length - 1) {
      setChapterIdx((c) => c + 1);
      setPageIdx(0);
    }
  }, [chapterIdx, chapters, pageIdx]);

  const goPrev = useCallback(() => {
    if (pageIdx > 0) {
      setPageIdx((p) => p - 1);
    } else if (chapterIdx > 0) {
      const prevIdx = chapterIdx - 1;
      setChapterIdx(prevIdx);
      setPageIdx(Math.max(0, (chapters[prevIdx]?.pages.length || 1) - 1));
    }
  }, [chapterIdx, chapters, pageIdx]);

  useEffect(() => {
    onChapterJumpRef.current = (targetIdx: number) => {
      if (targetIdx >= 0 && targetIdx < chapters.length) {
        setChapterIdx(targetIdx);
        setPageIdx(0);
      }
    };
  }, [chapters.length, onChapterJumpRef]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        if (dir === 'rtl') goPrev();
        else goNext();
      } else if (e.key === 'ArrowLeft') {
        if (dir === 'rtl') goNext();
        else goPrev();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dir, goNext, goPrev]);

  const palette = useMemo(() => {
    if (theme === 'light') return { bg: '#faf9f5', fg: '#18181b', surface: 'bg-[#faf9f5]' };
    if (theme === 'sepia') return { bg: '#f4ecd8', fg: '#3b2f1e', surface: 'bg-[#f4ecd8]' };
    return { bg: '#111116', fg: '#e4e4e7', surface: 'bg-[#111116]' };
  }, [theme]);

  const currentPageHtml = chapters[chapterIdx]?.pages[pageIdx] || '';

  const srcDoc = useMemo(() => {
    return `<!doctype html>
<html lang="${langCode}" dir="${dir}">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
<style>
  html, body {
    margin: 0;
    padding: 26px 30px;
    background: ${palette.bg};
    color: ${palette.fg};
    font-family: Georgia, 'Times New Roman', serif;
    font-size: ${fontSize}px;
    line-height: 1.75;
    max-width: 68ch;
    margin-inline: auto;
    overflow-wrap: break-word;
  }
  h1, h2, h3 { font-family: system-ui, -apple-system, sans-serif; line-height: 1.3; margin: 1.1em 0 0.55em; }
  p { margin: 0 0 0.95em; }
  blockquote { margin: 1em 0; padding-inline-start: 1em; border-inline-start: 2px solid rgba(252,211,77,0.4); opacity: 0.88; }
</style>
</head>
<body>${currentPageHtml}</body>
</html>`;
  }, [currentPageHtml, dir, fontSize, langCode, palette]);

  if (loading) {
    const pct = ingestJob?.progress ?? 10;
    return (
      <div className="h-[calc(100vh-80px)] flex flex-col items-center justify-center p-8 gap-4">
        <div className="liquid-glass w-full max-w-md rounded-2xl p-6 text-center">
          <p className="text-sm font-medium text-white">
            {ingestJob?.stage === 'fetch'
              ? `Streaming ${ext.toUpperCase()} from ${ingestJob.mirror || 'mirror'}…`
              : `Formatting ${ext.toUpperCase()} sandboxed reader…`}
          </p>
          {ingestJob && ingestJob.totalBytes > 0 && (
            <p className="mt-1 text-xs text-zinc-400 font-mono-tabular">
              {formatBytes(ingestJob.downloadedBytes)} / {formatBytes(ingestJob.totalBytes)}
            </p>
          )}
          <div className="mt-4 w-full h-2 rounded-full bg-white/10 overflow-hidden">
            <div className="h-full bg-amber-300 transition-all duration-300" style={{ width: `${Math.max(8, pct)}%` }} />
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
          <h2 className="font-display text-lg font-semibold text-white">Unable to Open {ext.toUpperCase()} In-Browser</h2>
          <p className="mt-2 text-xs text-zinc-300 leading-relaxed">{error}</p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={() => setAttempt((a) => a + 1)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-300 hover:bg-amber-200 text-zinc-950 text-xs font-semibold"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              <span>Retry</span>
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

  return (
    <div
      className={`relative w-full h-full flex items-center justify-center px-2 sm:px-14 py-4 ${palette.surface} transition-colors`}
      onTouchStart={(e) => {
        touchStartX.current = e.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(e) => {
        if (touchStartX.current === null) return;
        const dx = (e.changedTouches[0]?.clientX ?? touchStartX.current) - touchStartX.current;
        touchStartX.current = null;
        if (Math.abs(dx) > 48) {
          if (dx < 0) goNext();
          else goPrev();
        }
      }}
    >
      <button
        type="button"
        onClick={goPrev}
        disabled={chapterIdx === 0 && pageIdx === 0}
        aria-label="Previous page"
        className="hidden sm:flex items-center justify-center w-11 h-24 rounded-xl bg-black/15 hover:bg-black/30 text-current disabled:opacity-25 transition-opacity mr-3 focus-visible:outline-2 focus-visible:outline-amber-300"
      >
        <ChevronLeft className="w-6 h-6" aria-hidden="true" />
      </button>

      <div className="relative w-full max-w-3xl h-[calc(100vh-140px)] min-h-[420px] rounded-2xl overflow-hidden border border-black/15 shadow-2xl">
        <iframe title="Sandboxed Edition Reader" sandbox="" srcDoc={srcDoc} className="w-full h-full border-0" />
        <button
          type="button"
          onClick={onToggleChrome}
          aria-label="Toggle reader controls"
          className="absolute top-0 left-1/4 right-1/4 h-12 bg-transparent cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-300"
        />
      </div>

      <button
        type="button"
        onClick={goNext}
        disabled={
          chapterIdx >= chapters.length - 1 &&
          pageIdx >= (chapters[chapterIdx]?.pages.length || 1) - 1
        }
        aria-label="Next page"
        className="hidden sm:flex items-center justify-center w-11 h-24 rounded-xl bg-black/15 hover:bg-black/30 text-current disabled:opacity-25 transition-opacity ml-3 focus-visible:outline-2 focus-visible:outline-amber-300"
      >
        <ChevronRight className="w-6 h-6" aria-hidden="true" />
      </button>
    </div>
  );
}
