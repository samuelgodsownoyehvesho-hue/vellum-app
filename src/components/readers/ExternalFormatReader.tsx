import { Download, Smartphone } from 'lucide-react';
import type { BookRecord } from '../../lib/types';
import { startVerifiedDownload } from '../../utils/download';
import { formatBytes } from '../../utils/format';

interface ExternalFormatReaderProps {
  book: BookRecord;
  ext: string;
  onToast?: (message: string, tone?: 'info' | 'warn' | 'error') => void;
}

const APP_RECOMMENDATIONS: Record<string, string> = {
  mobi: 'Kindle App, Calibre, KOReader, or Foliate',
  azw3: 'Kindle App, Calibre, or KOReader',
  fb2: 'KOReader, FBReader, or Foliate',
  rtf: 'Apple Pages, LibreOffice Writer, or Word',
  cbr: 'YACReader, CDisplayEx, Panels (iOS), or KOReader',
  djvu: 'WinDjView, DjVuLibre, or KOReader',
};

export function ExternalFormatReader({ book, ext, onToast }: ExternalFormatReaderProps) {
  const apps = APP_RECOMMENDATIONS[ext.toLowerCase()] || 'Calibre or KOReader';

  return (
    <div className="min-h-[calc(100vh-80px)] flex items-center justify-center p-6">
      <div className="liquid-glass max-w-lg w-full rounded-2xl p-7 sm:p-9 text-center">
        <div className="relative z-10 flex flex-col items-center">
          <div className="w-12 h-12 rounded-2xl bg-white/10 border border-white/20 flex items-center justify-center mb-4">
            <Smartphone className="w-6 h-6 text-amber-300" aria-hidden="true" />
          </div>

          <h2 className="font-display text-2xl font-semibold text-white">
            Read in Dedicated App ({ext.toUpperCase()})
          </h2>
          <p className="mt-2 text-sm text-zinc-300 leading-relaxed">
            This edition is encoded as <span className="font-mono-tabular uppercase text-white">{ext}</span> ({formatBytes(book.sizeBytes)}). Rather than stripping formatting in-browser, download the verified file and open it in <strong className="text-zinc-100">{apps}</strong>.
          </p>

          <a
            href={`/api/file/${book.md5}.${ext}?dl=1`}
            download={`${book.title}.${ext}`}
            onClick={(e) => {
              e.preventDefault();
              void startVerifiedDownload({
                md5: book.md5,
                ext,
                title: book.title,
                onToast,
              });
            }}
            className="glass-press mt-6 inline-flex items-center gap-2 px-6 py-3 min-h-[44px] rounded-xl bg-amber-300 hover:bg-amber-200 text-zinc-950 text-sm font-semibold transition-colors"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            <span>Download {ext.toUpperCase()} File</span>
          </a>
        </div>
      </div>
    </div>
  );
}
