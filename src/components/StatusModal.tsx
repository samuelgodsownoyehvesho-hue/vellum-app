import { useEffect } from 'react';
import { X } from 'lucide-react';
import { motion } from 'motion/react';
import type { SystemStatus } from '../lib/types';
import { formatBytes } from '../utils/format';

interface StatusModalProps {
  status: SystemStatus | null;
  onRefresh: () => void;
  onClose: () => void;
}

export function StatusModal({ status, onRefresh, onClose }: StatusModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="mirror-status-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 300, damping: 30 }}
        onClick={(e) => e.stopPropagation()}
        className="liquid-glass relative w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl p-6 sm:p-7 text-zinc-100"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close mirror status"
          className="absolute top-4 right-4 z-20 p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </button>

        <div className="relative z-10">
          <div className="flex items-center justify-between pr-10">
            <h2 id="mirror-status-title" className="font-display text-2xl font-semibold text-white">
              Mirror &amp; Cache Health
            </h2>
            <button
              type="button"
              onClick={onRefresh}
              className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-medium text-white"
            >
              Refresh
            </button>
          </div>

          {status && (
            <>
              <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3 py-3 border-y border-white/10 text-xs">
                <div>
                  <span className="text-zinc-400">Egress Mode</span>
                  <p className="mt-0.5 font-mono-tabular text-white uppercase">{status.egressMode}</p>
                </div>
                <div>
                  <span className="text-zinc-400">Cache Used</span>
                  <p className="mt-0.5 font-mono-tabular text-white">
                    {formatBytes(status.cacheBytes)} ({status.cacheUsagePct}%)
                  </p>
                </div>
                <div>
                  <span className="text-zinc-400">Cache Hit Ratio</span>
                  <p className="mt-0.5 font-mono-tabular text-white">
                    {(status.cacheHitRatio * 100).toFixed(1)}%
                  </p>
                </div>
                <div>
                  <span className="text-zinc-400">Active Mirror</span>
                  <p className="mt-0.5 font-mono-tabular text-white">
                    {status.activeMirror || 'Fallback Only'}
                  </p>
                </div>
              </div>

              {status.storageAlert && (
                <div className="mt-4 p-3 rounded-xl bg-amber-950/60 border border-amber-400/30 text-xs text-amber-200">
                  Storage alert: local cache exceeds 80% of configured `CACHE_MAX_GB`. LRU eviction runs automatically.
                </div>
              )}

              <div className="mt-5 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-zinc-400">
                      <th className="py-2 pr-3 font-medium">Mirror Host</th>
                      <th className="py-2 pr-3 font-medium">State</th>
                      <th className="py-2 pr-3 font-medium">7d Success</th>
                      <th className="py-2 pr-3 font-medium">In-Flight</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {status.mirrors.map((m) => (
                      <tr key={m.host}>
                        <td className="py-2.5 pr-3 font-mono-tabular text-zinc-100">{m.host}</td>
                        <td className="py-2.5 pr-3">
                          <span
                            className={`font-medium ${
                              m.healthy ? 'text-emerald-300' : m.demoted ? 'text-amber-300' : 'text-red-300'
                            }`}
                          >
                            {m.healthy ? 'Healthy' : m.demoted ? 'Demoted (<70%)' : 'Banned (10m)'}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 font-mono-tabular text-zinc-200">
                          {m.successRate7d}% ({m.totalRequests7d})
                        </td>
                        <td className="py-2.5 pr-3 font-mono-tabular text-zinc-300">{m.inFlight}/2</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </motion.div>
    </div>
  );
}
