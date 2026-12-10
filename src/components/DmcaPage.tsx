import { ArrowLeft } from 'lucide-react';

interface DmcaPageProps {
  onBack: () => void;
}

export function DmcaPage({ onBack }: DmcaPageProps) {
  return (
    <main id="main-content" className="max-w-3xl mx-auto px-4 sm:px-8 py-12">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-2 text-sm text-zinc-300 hover:text-white mb-8 focus-visible:outline-2 focus-visible:outline-amber-300 rounded"
      >
        <ArrowLeft className="w-4 h-4" aria-hidden="true" />
        <span>Back to Catalog</span>
      </button>

      <article className="liquid-glass rounded-2xl p-6 sm:p-10">
        <div className="relative z-10 space-y-5 text-sm text-zinc-200 leading-relaxed">
          <h1 className="font-display text-3xl font-semibold text-white">
            Legal Notice &amp; DMCA Takedown Policy
          </h1>
          <p>
            Vellum is an indexing, metadata aggregation, and in-browser rendering interface. It does
            not claim ownership, license, or permanent hosting of third-party works surfaced from
            external catalog indexes. Nothing indexed from external shadow libraries is licensed by
            this platform; public domain editions are explicitly badged from Project Gutenberg
            (Gutendex) and Open Library.
          </p>
          <p>
            Temporary disk caching is used strictly as a transient proxy buffer subject to strict
            file-size caps and automatic least-recently-used eviction.
          </p>

          <section className="pt-4 border-t border-white/10 space-y-2">
            <h2 className="font-display text-xl font-semibold text-white">
              Submitting a Takedown Request
            </h2>
            <p>
              If you are a copyright owner or authorized agent and believe a specific MD5 record or
              cached file infringes your rights, please send a written notice containing:
            </p>
            <ul className="list-disc list-inside space-y-1 text-zinc-300">
              <li>Identification of the copyrighted work claimed to have been infringed.</li>
              <li>The exact MD5 identifier or URL on this origin to be blocked and purged.</li>
              <li>Your contact details and a good-faith statement under penalty of perjury.</li>
            </ul>
            <p className="pt-2 text-amber-200 font-mono-tabular">
              Takedown Contact: dmca@vellum.example
            </p>
          </section>
        </div>
      </article>
    </main>
  );
}
