import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Download,
  List,
  Minus,
  Plus,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { BookRecord } from '../lib/types';
import { startVerifiedDownload } from '../utils/download';
import { isComicFormat, isTextReaderFormat } from '../utils/format';
import { ReaderErrorBoundary } from './ReaderErrorBoundary';
import { CbzReader } from './readers/CbzReader';
import { EpubReader, type TocEntry } from './readers/EpubReader';
import { ExternalFormatReader } from './readers/ExternalFormatReader';
import { PdfReader } from './readers/PdfReader';
import { TextBookReader } from './readers/TextBookReader';

interface ReaderViewProps {
  md5: string;
  initialExt?: string;
  onBack: () => void;
  onToast?: (message: string, tone?: 'info' | 'warn' | 'error') => void;
}

export function ReaderView({ md5, initialExt, onBack, onToast }: ReaderViewProps) {
  const [book, setBook] = useState<BookRecord | null>(null);
  const [ext, setExt] = useState<string>(initialExt || 'epub');
  const [signedFileUrl, setSignedFileUrl] = useState<string | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [tocOpen, setTocOpen] = useState(false);
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [progress, setProgress] = useState<{ label: string; pct: number }>({ label: '', pct: 0 });
  const [fontSize, setFontSize] = useState<number>(() => {
    const saved = Number(localStorage.getItem('vellum_reader_fontsize') || 18);
    return Number.isFinite(saved) && saved >= 14 && saved <= 24 ? saved : 18;
  });
  const [theme, setTheme] = useState<'light' | 'sepia' | 'dark'>(() => {
    const saved = localStorage.getItem('vellum_reader_theme');
    return saved === 'light' || saved === 'sepia' || saved === 'dark' ? saved : 'dark';
  });
  const [pdfZoom, setPdfZoom] = useState(1.0);
  const chapterJumpRef = useRef<((chapterIndex: number) => void) | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const headerHoveredRef = useRef(false);

  useEffect(() => {
    localStorage.setItem('vellum_last_read_md5', md5);
  }, [md5]);

  useEffect(() => {
    localStorage.setItem('vellum_reader_fontsize', String(fontSize));
  }, [fontSize]);

  useEffect(() => {
    localStorage.setItem('vellum_reader_theme', theme);
  }, [theme]);

  useEffect(() => {
    let active = true;
    setLoadingMeta(true);
    fetch(`/api/book/${encodeURIComponent(md5)}?preflight=0`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active) return;
        if (data?.record) {
          setBook(data.record);
          if (!initialExt) {
            setExt(data.record.primaryExt || 'epub');
          }
        }
        if (data?.signedFileUrl) {
          setSignedFileUrl(data.signedFileUrl);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setLoadingMeta(false);
      });
    return () => {
      active = false;
    };
  }, [initialExt, md5]);

  const scheduleAutoHide = useCallback(() => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    if (loadingMeta || tocOpen || headerHoveredRef.current) return;
    hideTimerRef.current = window.setTimeout(() => {
      if (!tocOpen && !headerHoveredRef.current && !loadingMeta) {
        setChromeVisible(false);
      }
    }, 9000);
  }, [loadingMeta, tocOpen]);

  useEffect(() => {
    if (chromeVisible) scheduleAutoHide();
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, [chromeVisible, scheduleAutoHide]);

  const toggleChrome = useCallback(() => {
    setChromeVisible((v) => !v);
  }, []);

  const normalizedExt = ext.toLowerCase();

  return (
    <div
      lang={book?.langCode || 'en'}
      dir={book?.dir || 'ltr'}
      className="relative min-h-screen bg-[#08080d] text-zinc-100 flex flex-col"
    >
      {/* Auto-hiding Liquid Glass Reader Top Chrome */}
      <header
        aria-hidden={!chromeVisible}
        onMouseEnter={() => {
          headerHoveredRef.current = true;
          if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
        }}
        onMouseLeave={() => {
          headerHoveredRef.current = false;
          scheduleAutoHide();
        }}
        className={`fixed top-3 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-24px)] max-w-5xl transition-all duration-300 ${
          chromeVisible ? 'visible opacity-100 translate-y-0' : 'invisible opacity-0 -translate-y-6 pointer-events-none'
        }`}
      >
        <div className="liquid-glass-heavy rounded-2xl px-4 py-2.5 flex items-center justify-between gap-4">
          <div className="relative z-10 flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onBack}
              aria-label="Back to library"
              className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white shrink-0 focus-visible:outline-2 focus-visible:outline-amber-300"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            </button>
            <div className="min-w-0">
              <h1 className="text-sm font-semibold text-white truncate">
                {book?.title || 'Loading Edition...'}
              </h1>
              <p className="text-[11px] text-zinc-300 font-mono-tabular truncate">
                {progress.label || `${normalizedExt.toUpperCase()} Reader`}
                {progress.pct > 0 ? ` · ${progress.pct}%` : ''}
              </p>
            </div>
          </div>

          <div className="relative z-10 flex items-center gap-2 shrink-0">
            {(normalizedExt === 'epub' || isTextReaderFormat(normalizedExt)) && (
              <>
                <button
                  type="button"
                  onClick={() => setTocOpen((o) => !o)}
                  aria-label="Toggle table of contents"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-medium text-white"
                >
                  <List className="w-4 h-4" aria-hidden="true" />
                  <span className="hidden sm:inline">Contents</span>
                </button>

                <div className="hidden sm:flex items-center gap-1 bg-white/10 rounded-xl px-1.5 py-1">
                  <button
                    type="button"
                    onClick={() => setFontSize((s) => Math.max(14, s - 1))}
                    aria-label="Decrease font size"
                    className="p-1 rounded hover:bg-white/15"
                  >
                    <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <span className="text-xs font-mono-tabular px-1">{fontSize}</span>
                  <button
                    type="button"
                    onClick={() => setFontSize((s) => Math.min(24, s + 1))}
                    aria-label="Increase font size"
                    className="p-1 rounded hover:bg-white/15"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>

                <div className="flex items-center gap-1 bg-white/10 rounded-xl p-1">
                  {(['light', 'sepia', 'dark'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTheme(t)}
                      aria-label={`${t} reading theme`}
                      className={`px-2 py-1 rounded-lg text-[11px] capitalize font-medium transition-colors ${
                        theme === t ? 'bg-amber-300 text-zinc-950' : 'text-zinc-200 hover:bg-white/10'
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </>
            )}

            {normalizedExt === 'pdf' && (
              <div className="flex items-center gap-1 bg-white/10 rounded-xl px-2 py-1">
                <button
                  type="button"
                  onClick={() => setPdfZoom((z) => Math.max(0.75, Number((z - 0.15).toFixed(2))))}
                  aria-label="Zoom out"
                  className="p-1 rounded hover:bg-white/15"
                >
                  <ZoomOut className="w-4 h-4" aria-hidden="true" />
                </button>
                <span className="text-xs font-mono-tabular px-1">{Math.round(pdfZoom * 100)}%</span>
                <button
                  type="button"
                  onClick={() => setPdfZoom((z) => Math.min(2.0, Number((z + 0.15).toFixed(2))))}
                  aria-label="Zoom in"
                  className="p-1 rounded hover:bg-white/15"
                >
                  <ZoomIn className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            )}

            <a
              href={`/api/file/${encodeURIComponent(md5)}.${normalizedExt}?dl=1`}
              download={`${book?.title || 'vellum-book'}.${normalizedExt}`}
              aria-label="Download file"
              onClick={(e) => {
                e.preventDefault();
                void startVerifiedDownload({
                  md5,
                  ext: normalizedExt,
                  title: book?.title,
                  onToast,
                });
              }}
              className="p-2 rounded-xl bg-amber-300 hover:bg-amber-200 text-zinc-950 shrink-0"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
            </a>
          </div>
        </div>
      </header>

      {/* Subtle corner toggle button when chrome is hidden */}
      {!chromeVisible && (
        <button
          type="button"
          onClick={() => setChromeVisible(true)}
          aria-label="Show reader controls"
          className="fixed top-3 right-3 z-40 px-3 py-1.5 rounded-xl bg-black/70 border border-white/20 text-xs text-white"
        >
          Controls
        </button>
      )}

      {/* TOC Drawer */}
      {tocOpen && (
        <aside
          aria-label="Table of Contents"
          className="fixed top-20 left-3 bottom-4 z-50 w-72 sm:w-80 rounded-2xl liquid-glass-heavy p-5 overflow-y-auto"
        >
          <div className="relative z-10">
            <div className="flex items-center justify-between pb-3 border-b border-white/10">
              <h2 className="font-display text-lg font-semibold text-white">Table of Contents</h2>
              <button
                type="button"
                onClick={() => setTocOpen(false)}
                aria-label="Close table of contents"
                className="p-1.5 rounded-lg hover:bg-white/10 text-zinc-300"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <ul className="mt-3 space-y-1">
              {toc.map((entry) => (
                <li key={entry.id}>
                  <button
                    type="button"
                    onClick={() => {
                      chapterJumpRef.current?.(entry.chapterIndex);
                      setTocOpen(false);
                    }}
                    className="w-full text-left px-3 py-2 rounded-lg text-xs text-zinc-200 hover:bg-white/10 hover:text-white transition-colors"
                  >
                    {entry.label}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </aside>
      )}

      {/* Main Reader Viewport */}
      <main id="main-content" className="relative z-0 flex-1 pt-20">
        {loadingMeta ? (
          <div className="h-[75vh] flex items-center justify-center">
            <div className="w-full max-w-2xl h-96 rounded-2xl bg-white/[0.05] animate-pulse border border-white/10" />
          </div>
        ) : (
          <ReaderErrorBoundary
            md5={md5}
            ext={normalizedExt}
            title={book?.title || 'Book'}
            onBack={onBack}
            onToast={onToast}
          >
            {normalizedExt === 'epub' ? (
              <EpubReader
                md5={md5}
                fileUrl={signedFileUrl || undefined}
                langCode={book?.langCode || 'en'}
                dir={book?.dir || 'ltr'}
                fontSize={fontSize}
                theme={theme}
                onTocLoaded={setToc}
                onChapterJumpRef={chapterJumpRef}
                onProgressChange={setProgress}
                onToggleChrome={toggleChrome}
              />
            ) : normalizedExt === 'pdf' ? (
              <PdfReader
                md5={md5}
                fileUrl={signedFileUrl || undefined}
                zoom={pdfZoom}
                onProgressChange={setProgress}
                onToggleChrome={toggleChrome}
              />
            ) : isComicFormat(normalizedExt) ? (
              <CbzReader
                md5={md5}
                ext={normalizedExt}
                title={book?.title}
                onProgressChange={setProgress}
                onToggleChrome={toggleChrome}
              />
            ) : isTextReaderFormat(normalizedExt) ? (
              <TextBookReader
                md5={md5}
                ext={normalizedExt}
                title={book?.title}
                langCode={book?.langCode || 'en'}
                dir={book?.dir || 'ltr'}
                fontSize={fontSize}
                theme={theme}
                onTocLoaded={setToc}
                onChapterJumpRef={chapterJumpRef}
                onProgressChange={setProgress}
                onToggleChrome={toggleChrome}
              />
            ) : book ? (
              <ExternalFormatReader book={book} ext={normalizedExt} onToast={onToast} />
            ) : (
              <div className="p-10 text-center text-sm text-zinc-300">
                Format requires an external reader app.
              </div>
            )}
          </ReaderErrorBoundary>
        )}
      </main>
    </div>
  );
}
