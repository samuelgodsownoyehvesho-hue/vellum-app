import { useEffect, useRef, useState } from 'react';
import '../../lib/polyfills.ts';
import * as pdfjsLib from 'pdfjs-dist';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import type { IngestJob } from '../../lib/types';
import { ensureBookCached } from '../../utils/download';
import { formatBytes } from '../../utils/format';

// Point to the polyfilled worker containing Map.prototype.getOrInsertComputed
pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.polyfilled.mjs';

interface PdfReaderProps {
  md5: string;
  fileUrl?: string;
  zoom: number;
  onProgressChange: (info: { label: string; pct: number }) => void;
  onToggleChrome: () => void;
}

export function PdfReader({ md5, fileUrl, zoom, onProgressChange, onToggleChrome }: PdfReaderProps) {
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [ingestJob, setIngestJob] = useState<IngestJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const pdfRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRefs = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const storageKey = `vellum_progress_${md5}`;

  useEffect(() => {
    const ac = new AbortController();
    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    setLoading(true);
    setError(null);

    async function initPdf() {
      const prepared = await ensureBookCached({
        md5,
        ext: 'pdf',
        signal: ac.signal,
        onProgress: (job) => {
          if (!cancelled) setIngestJob(job);
        },
      });
      if (cancelled) return;

      loadingTask = pdfjsLib.getDocument({
        url: prepared.signedFileUrl || fileUrl || `/api/file/${encodeURIComponent(md5)}.pdf`,
        rangeChunkSize: 65536,
        wasmUrl: '/pdfjs-assets/wasm/',
        cMapUrl: '/pdfjs-assets/cmaps/',
        cMapPacked: true,
        standardFontDataUrl: '/pdfjs-assets/standard_fonts/',
        iccUrl: '/pdfjs-assets/iccs/',
      });

      const doc = await loadingTask.promise;
      if (cancelled) return;
      pdfRef.current = doc;
      setNumPages(doc.numPages);
      let savedPage = 1;
      try {
        const raw = localStorage.getItem(storageKey);
        if (raw) {
          const parsed = JSON.parse(raw) as { page?: number };
          if (parsed.page && parsed.page >= 1 && parsed.page <= doc.numPages) {
            savedPage = parsed.page;
          }
        }
      } catch {
        // ignore
      }
      setCurrentPage(savedPage);
      setLoading(false);
    }

    initPdf().catch((err) => {
      if (!cancelled && !ac.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Failed to load PDF');
        setLoading(false);
      }
    });

    return () => {
      cancelled = true;
      ac.abort();
      loadingTask?.destroy().catch(() => undefined);
    };
  }, [attempt, fileUrl, md5, storageKey]);

  useEffect(() => {
    if (!pdfRef.current || numPages === 0) return;
    let active = true;

    async function renderPages() {
      const pdf = pdfRef.current;
      if (!pdf) return;
      const firstBatch = Math.min(numPages, 12);
      for (let p = 1; p <= firstBatch; p++) {
        if (!active) return;
        const canvas = canvasRefs.current.get(p);
        if (!canvas) continue;
        const page = await pdf.getPage(p);
        const viewport = page.getViewport({ scale: zoom * 1.25 });
        const ctx = canvas.getContext('2d');
        if (!ctx) continue;
        canvas.height = viewport.height;
        canvas.width = viewport.width;
        await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      }
      for (let p = firstBatch + 1; p <= numPages; p++) {
        if (!active) return;
        const canvas = canvasRefs.current.get(p);
        if (!canvas) continue;
        const page = await pdf.getPage(p);
        const viewport = page.getViewport({ scale: zoom * 1.25 });
        const ctx = canvas.getContext('2d');
        if (!ctx) continue;
        canvas.height = viewport.height;
        canvas.width = viewport.width;
        await page.render({ canvasContext: ctx, viewport, canvas }).promise;
        await new Promise((r) => setTimeout(r, 15));
      }
    }

    void renderPages();
    return () => {
      active = false;
    };
  }, [numPages, zoom]);

  useEffect(() => {
    if (numPages === 0) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify({ page: currentPage, numPages, updatedAt: Date.now() }));
    } catch {
      // ignore
    }
    const pct = Math.round((currentPage / numPages) * 100);
    onProgressChange({ label: `Page ${currentPage} of ${numPages}`, pct });
  }, [currentPage, numPages, onProgressChange, storageKey]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || numPages === 0) return;
    const onScroll = () => {
      const children = Array.from(el.querySelectorAll('[data-pdf-page]'));
      const mid = el.scrollTop + el.clientHeight / 2;
      for (const child of children) {
        const htmlEl = child as HTMLElement;
        if (htmlEl.offsetTop <= mid && htmlEl.offsetTop + htmlEl.offsetHeight >= mid) {
          const p = Number(htmlEl.dataset.pdfPage || '1');
          setCurrentPage(p);
          break;
        }
      }
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [numPages]);

  if (loading) {
    const pct = ingestJob?.progress ?? 10;
    return (
      <div className="h-[calc(100vh-80px)] flex flex-col items-center justify-center p-8 gap-4">
        <div className="liquid-glass w-full max-w-md rounded-2xl p-6 text-center">
          <p className="text-sm font-medium text-white">
            {ingestJob?.stage === 'fetch'
              ? `Streaming PDF from ${ingestJob.mirror || 'mirror'}…`
              : 'Preparing PDF range stream…'}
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
          <h2 className="font-display text-lg font-semibold text-white">Unable to Render PDF Stream</h2>
          <p className="mt-2 text-xs text-zinc-300 leading-relaxed">{error}</p>
          <button
            type="button"
            onClick={() => setAttempt((a) => a + 1)}
            className="mt-5 inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-300 hover:bg-amber-200 text-zinc-950 text-xs font-semibold"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            <span>Retry PDF Stream</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      onClick={(e) => {
        if (e.target === containerRef.current) onToggleChrome();
      }}
      className="w-full h-[calc(100vh-80px)] overflow-y-auto px-4 py-6 bg-zinc-950"
    >
      <div className="mx-auto w-full flex flex-col items-center gap-6">
        {Array.from({ length: numPages }, (_, idx) => idx + 1).map((pageNum) => (
          <div
            key={pageNum}
            data-pdf-page={pageNum}
            className="shrink-0 shadow-2xl rounded-lg overflow-hidden border border-white/10 bg-white min-w-[280px]"
          >
            <canvas
              ref={(node) => {
                if (node) canvasRefs.current.set(pageNum, node);
                else canvasRefs.current.delete(pageNum);
              }}
              className="block max-w-full h-auto"
            />
          </div>
        ))}
      </div>
    </div>
  );
}
