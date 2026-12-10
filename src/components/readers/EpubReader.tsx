import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import ePub from 'epubjs';
import JSZip from 'jszip';
import { AlertTriangle, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import type { IngestJob } from '../../lib/types';
import { ensureBookCached, safeParseJsonResponse } from '../../utils/download';
import { formatBytes } from '../../utils/format';

export interface TocEntry {
  id: string;
  label: string;
  href: string;
  chapterIndex: number;
}

interface EpubReaderProps {
  md5: string;
  fileUrl?: string;
  langCode: string;
  dir: 'ltr' | 'rtl';
  fontSize: number;
  theme: 'light' | 'sepia' | 'dark';
  onTocLoaded: (toc: TocEntry[]) => void;
  onChapterJumpRef: React.MutableRefObject<((chapterIndex: number) => void) | null>;
  onProgressChange: (info: { label: string; pct: number }) => void;
  onToggleChrome: () => void;
}

interface SpineDoc {
  href: string;
  title: string;
  pages: string[];
}

function resolveRelativeZipPath(baseFile: string, rel: string): string {
  const cleanRel = rel.split('#')[0].split('?')[0];
  if (!cleanRel) return '';
  if (cleanRel.startsWith('/')) return cleanRel.slice(1);
  const parts = baseFile.split('/').slice(0, -1);
  for (const seg of cleanRel.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

function paginateSanitizedHtml(sanitizedHtml: string, charsPerPage: number): string[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div>${sanitizedHtml}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return [sanitizedHtml];

  const blocks = Array.from(root.children);
  if (blocks.length === 0) {
    const text = (root.textContent || '').trim();
    return text ? [`<p>${text}</p>`] : ['<p></p>'];
  }

  const pages: string[] = [];
  let currentHtml = '';
  let currentLen = 0;

  for (const el of blocks) {
    const outer = el.outerHTML;
    const textLen = (el.textContent || '').trim().length + (el.querySelector('img') ? 450 : 0);
    if (currentLen > 0 && currentLen + textLen > charsPerPage) {
      pages.push(currentHtml);
      currentHtml = outer;
      currentLen = textLen;
    } else {
      currentHtml += outer;
      currentLen += textLen;
    }
  }
  if (currentHtml) {
    pages.push(currentHtml);
  }
  return pages.length > 0 ? pages : ['<p></p>'];
}

export function EpubReader({
  md5,
  fileUrl,
  langCode,
  dir,
  fontSize,
  theme,
  onTocLoaded,
  onChapterJumpRef,
  onProgressChange,
  onToggleChrome,
}: EpubReaderProps) {
  const [loading, setLoading] = useState(true);
  const [ingestJob, setIngestJob] = useState<IngestJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [chapters, setChapters] = useState<SpineDoc[]>([]);
  const [chapterIdx, setChapterIdx] = useState(0);
  const [pageIdx, setPageIdx] = useState(0);
  const touchStartX = useRef<number | null>(null);

  const storageKey = `vellum_progress_${md5}`;

  useEffect(() => {
    const ac = new AbortController();
    let cancelled = false;
    setLoading(true);
    setError(null);

    async function loadEpub() {
      const prepared = await ensureBookCached({
        md5,
        ext: 'epub',
        signal: ac.signal,
        onProgress: (job) => {
          if (!cancelled) setIngestJob(job);
        },
      });
      if (cancelled) return;

      const resp = await fetch(prepared.signedFileUrl || fileUrl || `/api/file/${encodeURIComponent(md5)}.epub`, {
        signal: ac.signal,
      });
      if (!resp.ok) {
        const parsed = await safeParseJsonResponse<{ error?: string }>(resp);
        throw new Error(parsed.data?.error || parsed.rawError || `Failed to fetch EPUB (HTTP ${resp.status})`);
      }
      const buffer = await resp.arrayBuffer();
      const zip = await JSZip.loadAsync(buffer);
      const book = ePub(buffer);
      await book.ready;

      const spineItems = (book.spine as unknown as { spineItems: Array<{ href: string; idref: string }> }).spineItems || [];
      const nav = await book.loaded.navigation;

      // Build map of zip entries case-insensitively
      const zipFiles = new Map<string, JSZip.JSZipObject>();
      zip.forEach((relPath, fileObj) => {
        zipFiles.set(relPath.toLowerCase(), fileObj);
      });

      const findZipFile = (p: string): JSZip.JSZipObject | undefined => {
        const clean = decodeURIComponent(p.split('#')[0]).replace(/^\/+/, '');
        return zip.file(clean) || zipFiles.get(clean.toLowerCase());
      };

      // Pre-build sanitized chapter HTMLs
      const charsPerPage = Math.max(900, Math.round(1800 * (18 / Math.max(14, fontSize))));
      const loadedDocs: SpineDoc[] = [];

      for (const item of spineItems) {
        const href = item.href;
        // epubjs resolves relative to OPF directory
        const opfDir = (book as unknown as { packaging?: { opfPath?: string } }).packaging?.opfPath || '';
        const basePrefix = opfDir.includes('/') ? opfDir.slice(0, opfDir.lastIndexOf('/') + 1) : '';
        const fullPath = href.startsWith(basePrefix) ? href : `${basePrefix}${href}`;
        const zipEntry = findZipFile(fullPath) || findZipFile(href);
        if (!zipEntry) continue;

        const rawXml = await zipEntry.async('string');
        const parsed = new DOMParser().parseFromString(rawXml, 'text/html');

        // Inline local images safely as data URLs; strip external/file:// URLs (Catch #1)
        const imgs = Array.from(parsed.querySelectorAll('img, image'));
        for (const img of imgs) {
          const srcAttr =
            img.getAttribute('src') ||
            img.getAttribute('xlink:href') ||
            img.getAttribute('href') ||
            '';
          if (!srcAttr || /^(https?:|file:|javascript:|vbscript:)/i.test(srcAttr.trim())) {
            img.removeAttribute('src');
            img.removeAttribute('xlink:href');
            img.removeAttribute('href');
            continue;
          }
          let finalSrc = srcAttr;
          if (!srcAttr.startsWith('data:')) {
            const imgPath = resolveRelativeZipPath(zipEntry.name, srcAttr);
            const imgEntry = findZipFile(imgPath);
            if (imgEntry) {
              const b64 = await imgEntry.async('base64');
              const ext = imgPath.split('.').pop()?.toLowerCase() || 'jpeg';
              const mime =
                ext === 'png'
                  ? 'image/png'
                  : ext === 'gif'
                  ? 'image/gif'
                  : ext === 'svg'
                  ? 'image/svg+xml'
                  : 'image/jpeg';
              finalSrc = `data:${mime};base64,${b64}`;
            } else {
              finalSrc = '';
            }
          }

          if (img.tagName.toLowerCase() === 'image') {
            const parentSvg = img.closest('svg');
            if (parentSvg && finalSrc) {
              const replacement = parsed.createElement('img');
              replacement.setAttribute('src', finalSrc);
              replacement.setAttribute('alt', 'Edition illustration');
              parentSvg.replaceWith(replacement);
            } else if (parentSvg) {
              parentSvg.remove();
            }
          } else if (finalSrc) {
            img.setAttribute('src', finalSrc);
          } else {
            img.removeAttribute('src');
          }
        }

        // Strict DOMPurify sanitization — forbid scripts, iframes, objects, forms, event handlers
        const sanitized = DOMPurify.sanitize(parsed.body?.innerHTML || rawXml, {
          FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'link', 'meta', 'base'],
          FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'formaction'],
          ALLOWED_URI_REGEXP: /^(?:data:image\/|blob:|#)/i,
        });

        const pages = paginateSanitizedHtml(sanitized, charsPerPage);
        const headingText = parsed.querySelector('h1, h2, h3, title')?.textContent?.trim() || `Section ${loadedDocs.length + 1}`;
        loadedDocs.push({
          href,
          title: headingText,
          pages,
        });
      }

      if (loadedDocs.length === 0) {
        throw new Error('No readable spine chapters found in EPUB.');
      }

      // Map TOC entries to chapter indices
      const tocList: TocEntry[] = [];
      const flattenToc = (items: Array<{ id?: string; label: string; href: string; subitems?: unknown[] }>) => {
        for (const entry of items) {
          const baseHref = (entry.href || '').split('#')[0];
          const matchIdx = loadedDocs.findIndex(
            (d) => d.href === baseHref || d.href.endsWith(baseHref) || baseHref.endsWith(d.href)
          );
          tocList.push({
            id: entry.id || `${tocList.length}`,
            label: (entry.label || 'Chapter').trim(),
            href: entry.href,
            chapterIndex: matchIdx >= 0 ? matchIdx : 0,
          });
          if (Array.isArray(entry.subitems) && entry.subitems.length > 0) {
            flattenToc(entry.subitems as Array<{ id?: string; label: string; href: string; subitems?: unknown[] }>);
          }
        }
      };
      if (nav?.toc?.length) {
        flattenToc(nav.toc as Array<{ id?: string; label: string; href: string; subitems?: unknown[] }>);
      } else {
        loadedDocs.forEach((d, idx) => {
          tocList.push({ id: `sec-${idx}`, label: d.title, href: d.href, chapterIndex: idx });
        });
      }

      if (cancelled) return;

      // Restore reading progress from localStorage keyed by md5
      let restoredChapter = 0;
      let restoredPage = 0;
      try {
        const saved = localStorage.getItem(storageKey);
        if (saved) {
          const parsedSave = JSON.parse(saved) as { chapterIndex?: number; pageIndex?: number };
          if (
            typeof parsedSave.chapterIndex === 'number' &&
            parsedSave.chapterIndex >= 0 &&
            parsedSave.chapterIndex < loadedDocs.length
          ) {
            restoredChapter = parsedSave.chapterIndex;
            const maxP = loadedDocs[restoredChapter].pages.length - 1;
            restoredPage = Math.min(maxP, Math.max(0, parsedSave.pageIndex || 0));
          }
        }
      } catch {
        // ignore storage parse failure
      }

      setChapters(loadedDocs);
      setChapterIdx(restoredChapter);
      setPageIdx(restoredPage);
      onTocLoaded(tocList);
      setLoading(false);
    }

    loadEpub().catch((err) => {
      if (!cancelled && !ac.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Failed to parse EPUB');
        setLoading(false);
      }
    });

    return () => {
      cancelled = true;
      ac.abort();
    };
  }, [attempt, md5]);

  // Persist reading progress whenever chapter or page changes
  useEffect(() => {
    if (chapters.length === 0) return;
    const current = chapters[chapterIdx];
    if (!current) return;
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          chapterIndex: chapterIdx,
          pageIndex: pageIdx,
          chapterHref: current.href,
          totalChapters: chapters.length,
          updatedAt: Date.now(),
        })
      );
    } catch {
      // ignore quota error
    }

    const totalPagesApprox = chapters.reduce((acc, c) => acc + c.pages.length, 0);
    const pagesBefore = chapters.slice(0, chapterIdx).reduce((acc, c) => acc + c.pages.length, 0);
    const globalPage = pagesBefore + pageIdx + 1;
    const pct = totalPagesApprox > 0 ? Math.round((globalPage / totalPagesApprox) * 100) : 0;
    onProgressChange({
      label: `Ch ${chapterIdx + 1}/${chapters.length} · Pg ${pageIdx + 1}/${current.pages.length}`,
      pct,
    });
  }, [chapters, chapterIdx, pageIdx, storageKey, onProgressChange]);

  const goNext = useCallback(() => {
    const current = chapters[chapterIdx];
    if (!current) return;
    if (pageIdx < current.pages.length - 1) {
      setPageIdx((p) => p + 1);
    } else if (chapterIdx < chapters.length - 1) {
      setChapterIdx((c) => c + 1);
      setPageIdx(0);
    }
  }, [chapters, chapterIdx, pageIdx]);

  const goPrev = useCallback(() => {
    if (pageIdx > 0) {
      setPageIdx((p) => p - 1);
    } else if (chapterIdx > 0) {
      const prevIdx = chapterIdx - 1;
      setChapterIdx(prevIdx);
      setPageIdx(Math.max(0, (chapters[prevIdx]?.pages.length || 1) - 1));
    }
  }, [chapters, chapterIdx, pageIdx]);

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
    if (theme === 'light') {
      return { bg: '#faf9f5', fg: '#18181b', link: '#9a3412', surface: 'bg-[#faf9f5]' };
    }
    if (theme === 'sepia') {
      return { bg: '#f4ecd8', fg: '#3b2f1e', link: '#854d0e', surface: 'bg-[#f4ecd8]' };
    }
    return { bg: '#111116', fg: '#e4e4e7', link: '#fcd34d', surface: 'bg-[#111116]' };
  }, [theme]);

  const currentPageHtml = chapters[chapterIdx]?.pages[pageIdx] || '';

  // Strictly sandboxed srcDoc with zero script permissions and strict CSP (Catch #1)
  const srcDoc = useMemo(() => {
    return `<!doctype html>
<html lang="${langCode}" dir="${dir}">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline';" />
<style>
  html, body {
    margin: 0;
    padding: 24px 28px;
    background: ${palette.bg};
    color: ${palette.fg};
    font-family: Georgia, 'Times New Roman', serif;
    font-size: ${fontSize}px;
    line-height: 1.72;
    max-width: 68ch;
    margin-inline: auto;
    overflow-wrap: break-word;
  }
  img { max-width: 100%; height: auto; display: block; margin: 16px auto; border-radius: 6px; }
  h1, h2, h3 { font-family: system-ui, -apple-system, sans-serif; line-height: 1.25; margin: 1.1em 0 0.5em; }
  p { margin: 0 0 0.9em; }
  a { color: ${palette.link}; text-decoration: underline; }
  blockquote { margin: 1em 0; padding-inline-start: 1em; opacity: 0.85; }
</style>
</head>
<body>${currentPageHtml}</body>
</html>`;
  }, [currentPageHtml, dir, fontSize, langCode, palette]);

  if (loading) {
    const pct = ingestJob?.progress ?? 10;
    return (
      <div className="h-[calc(100vh-80px)] flex flex-col items-center justify-center p-8 text-zinc-300 gap-4">
        <div className="liquid-glass w-full max-w-md rounded-2xl p-6 text-center">
          <p className="text-sm font-medium text-white">
            {ingestJob?.stage === 'fetch'
              ? `Streaming EPUB from ${ingestJob.mirror || 'mirror'}…`
              : 'Loading & sanitizing EPUB edition…'}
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
          <h2 className="font-display text-lg font-semibold text-white">Unable to Render EPUB</h2>
          <p className="mt-2 text-xs text-zinc-300 leading-relaxed">{error}</p>
          <button
            type="button"
            onClick={() => setAttempt((a) => a + 1)}
            className="mt-5 inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-300 hover:bg-amber-200 text-zinc-950 text-xs font-semibold"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            <span>Retry EPUB</span>
          </button>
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
      {/* Left page button */}
      <button
        type="button"
        onClick={goPrev}
        disabled={chapterIdx === 0 && pageIdx === 0}
        aria-label="Previous page"
        className="hidden sm:flex items-center justify-center w-11 h-24 rounded-xl bg-black/15 hover:bg-black/30 text-current disabled:opacity-25 transition-opacity mr-3 focus-visible:outline-2 focus-visible:outline-amber-300"
      >
        <ChevronLeft className="w-6 h-6" aria-hidden="true" />
      </button>

      {/* Sandboxed iframe with ZERO script or cookie access */}
      <div className="relative w-full max-w-3xl h-[calc(100vh-140px)] min-h-[420px] rounded-2xl overflow-hidden border border-black/15 shadow-2xl">
        <iframe
          title="EPUB Reader Content"
          sandbox=""
          srcDoc={srcDoc}
          className="w-full h-full border-0"
        />
        {/* Unobtrusive center-top tap strip to toggle auto-hiding chrome */}
        <button
          type="button"
          onClick={onToggleChrome}
          aria-label="Toggle reader controls"
          className="absolute top-0 left-1/4 right-1/4 h-12 bg-transparent cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-300"
        />
      </div>

      {/* Right page button */}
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

      {/* Mobile bottom pagination controls */}
      <div className="sm:hidden fixed bottom-3 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 px-3 py-1.5 rounded-xl bg-black/80 border border-white/15 text-white backdrop-blur-xl">
        <button
          type="button"
          onClick={goPrev}
          disabled={chapterIdx === 0 && pageIdx === 0}
          aria-label="Previous page mobile"
          className="px-3 py-1.5 rounded-lg bg-white/10 disabled:opacity-30 text-xs font-medium flex items-center gap-1"
        >
          <ChevronLeft className="w-4 h-4" aria-hidden="true" />
          <span>Prev</span>
        </button>
        <span className="text-[11px] font-mono-tabular text-zinc-300 px-1">
          {chapterIdx + 1}/{chapters.length}
        </span>
        <button
          type="button"
          onClick={goNext}
          disabled={
            chapterIdx >= chapters.length - 1 &&
            pageIdx >= (chapters[chapterIdx]?.pages.length || 1) - 1
          }
          aria-label="Next page mobile"
          className="px-3 py-1.5 rounded-lg bg-amber-300 text-zinc-950 disabled:opacity-30 text-xs font-semibold flex items-center gap-1"
        >
          <span>Next</span>
          <ChevronRight className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
