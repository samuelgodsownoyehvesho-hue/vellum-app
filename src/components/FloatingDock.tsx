import { useEffect, useRef, useState } from 'react';
import { BookOpen, Compass, PlusCircle, Search, ShieldCheck } from 'lucide-react';

interface FloatingDockProps {
  activeTab: 'discover' | 'search' | 'categories' | 'status' | 'request';
  lastReadMd5: string | null;
  onDiscover: () => void;
  onFocusSearch: () => void;
  onResumeLastRead: () => void;
  onOpenRequest: () => void;
  onOpenStatus: () => void;
}

export function FloatingDock({
  activeTab,
  lastReadMd5,
  onDiscover,
  onFocusSearch,
  onResumeLastRead,
  onOpenRequest,
  onOpenStatus,
}: FloatingDockProps) {
  const [visible, setVisible] = useState(true);
  const lastY = useRef(0);

  useEffect(() => {
    const onScroll = () => {
      const y = window.scrollY;
      if (y < 120 || y < lastY.current) {
        setVisible(true);
      } else if (y > lastY.current + 12) {
        setVisible(false);
      }
      lastY.current = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const items = [
    { id: 'discover', label: 'Discover', icon: Compass, onClick: onDiscover, active: activeTab === 'discover' },
    { id: 'search', label: 'Search', icon: Search, onClick: onFocusSearch, active: activeTab === 'search' },
    ...(lastReadMd5
      ? [{ id: 'resume', label: 'Reading', icon: BookOpen, onClick: onResumeLastRead, active: false }]
      : []),
    { id: 'request', label: 'Request', icon: PlusCircle, onClick: onOpenRequest, active: activeTab === 'request' },
    { id: 'status', label: 'Mirrors', icon: ShieldCheck, onClick: onOpenStatus, active: activeTab === 'status' },
  ];

  return (
    <nav
      aria-label="Quick dock"
      className={`fixed bottom-3 left-1/2 -translate-x-1/2 z-40 w-[calc(100%-24px)] max-w-md md:w-auto md:max-w-none transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
        visible ? 'translate-y-0 opacity-100' : 'translate-y-24 opacity-0 pointer-events-none'
      }`}
    >
      <div className="liquid-glass-heavy rounded-2xl px-2 py-1.5 flex items-center justify-around md:justify-center gap-1">
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={item.onClick}
              className={`glass-press relative z-10 flex items-center justify-center gap-2 px-3.5 py-2.5 min-h-[44px] rounded-xl text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-amber-300 ${
                item.active
                  ? 'bg-white/15 text-white'
                  : 'text-zinc-300 hover:text-white hover:bg-white/[0.08]'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">{item.label}</span>
              <span className="sr-only sm:hidden">{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
