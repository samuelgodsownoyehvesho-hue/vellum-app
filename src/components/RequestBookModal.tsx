import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, X } from 'lucide-react';
import { motion } from 'motion/react';

interface RequestBookModalProps {
  onClose: () => void;
}

interface BookRequestItem {
  id: string;
  title: string;
  author: string;
  isbn: string;
  status: string;
  createdAt: string;
}

export function RequestBookModal({ onClose }: RequestBookModalProps) {
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [isbn, setIsbn] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [recent, setRecent] = useState<BookRequestItem[]>([]);

  useEffect(() => {
    fetch('/api/requests')
      .then((r) => r.json())
      .then((d) => setRecent(d.requests || []))
      .catch(() => undefined);
  }, [submitted]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('Please enter a book title.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, author, isbn, notes }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Request failed');
      setSubmitted(true);
      setTitle('');
      setAuthor('');
      setIsbn('');
      setNotes('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit request');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="request-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 300, damping: 30 }}
        onClick={(e) => e.stopPropagation()}
        className="liquid-glass relative w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl p-6 sm:p-7 text-zinc-100"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close request form"
          className="absolute top-4 right-4 z-20 p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </button>

        <div className="relative z-10">
          <h2 id="request-modal-title" className="font-display text-2xl font-semibold text-white">
            Request a Book
          </h2>
          <p className="mt-1 text-xs text-zinc-300">
            Missing an edition or ISBN? Queue a request for the next mirror index sweep.
          </p>

          {submitted && (
            <div className="mt-4 p-3 rounded-xl bg-emerald-950/60 border border-emerald-400/30 flex items-center gap-2 text-xs text-emerald-200">
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Request logged to the acquisition queue.</span>
            </div>
          )}

          {error && (
            <div className="mt-4 p-3 rounded-xl bg-red-950/60 border border-red-400/30 text-xs text-red-200">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div>
              <label htmlFor="req-title" className="block text-xs font-medium text-zinc-300 mb-1">
                Book Title
              </label>
              <input
                id="req-title"
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., The Book of the New Sun"
                className="w-full px-3.5 py-2.5 rounded-xl bg-black/45 border border-white/15 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-amber-300"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="req-author" className="block text-xs font-medium text-zinc-300 mb-1">
                  Author
                </label>
                <input
                  id="req-author"
                  type="text"
                  value={author}
                  onChange={(e) => setAuthor(e.target.value)}
                  placeholder="Gene Wolfe"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-black/45 border border-white/15 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-amber-300"
                />
              </div>
              <div>
                <label htmlFor="req-isbn" className="block text-xs font-medium text-zinc-300 mb-1">
                  ISBN (Optional)
                </label>
                <input
                  id="req-isbn"
                  type="text"
                  value={isbn}
                  onChange={(e) => setIsbn(e.target.value)}
                  placeholder="9780312890179"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-black/45 border border-white/15 text-sm font-mono-tabular text-white placeholder:text-zinc-500 focus:outline-none focus:border-amber-300"
                />
              </div>
            </div>

            <div>
              <label htmlFor="req-notes" className="block text-xs font-medium text-zinc-300 mb-1">
                Preferred Format / Edition Notes
              </label>
              <textarea
                id="req-notes"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="EPUB or high-DPI PDF preferred"
                className="w-full px-3.5 py-2.5 rounded-xl bg-black/45 border border-white/15 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-amber-300"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="glass-press w-full py-2.5 min-h-[44px] rounded-xl bg-amber-300 hover:bg-amber-200 disabled:opacity-50 text-zinc-950 text-sm font-semibold transition-colors"
            >
              {submitting ? 'Submitting...' : 'Submit Request'}
            </button>
          </form>

          {recent.length > 0 && (
            <div className="mt-6 pt-4 border-t border-white/10">
              <p className="text-xs font-medium text-zinc-400 mb-2">Recent Queue</p>
              <ul className="space-y-2 max-h-36 overflow-y-auto">
                {recent.slice(0, 5).map((r) => (
                  <li key={r.id} className="flex items-center justify-between text-xs text-zinc-300">
                    <span className="truncate pr-3">
                      {r.title}
                      {r.author ? ` · ${r.author}` : ''}
                    </span>
                    <span className="font-mono-tabular text-zinc-400 shrink-0 capitalize">{r.status}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </motion.div>
    </div>
  );
}
