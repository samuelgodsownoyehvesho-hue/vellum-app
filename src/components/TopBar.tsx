interface TopBarProps {
  onNavigateHome: () => void;
  onJumpSection: (sectionId: string) => void;
  onOpenRequest: () => void;
  onOpenStatus: () => void;
}

export function TopBar({
  onNavigateHome,
  onJumpSection,
  onOpenRequest,
  onOpenStatus,
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-40 w-full border-b border-white/[0.08] bg-[#08080d]/70 backdrop-blur-xl">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-8">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            onNavigateHome();
          }}
          className="font-display text-xl font-semibold tracking-tight text-white whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-300 rounded"
        >
          Vellum
        </a>

        <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-7 text-sm font-medium text-zinc-300">
          <button
            type="button"
            onClick={() => onJumpSection('discover-hero')}
            className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-300 rounded"
          >
            Discover
          </button>
          <button
            type="button"
            onClick={() => onJumpSection('search-catalog')}
            className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-300 rounded"
          >
            Search
          </button>
          <button
            type="button"
            onClick={() => onJumpSection('category-rails')}
            className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-300 rounded"
          >
            Categories
          </button>
          <button
            type="button"
            onClick={onOpenStatus}
            className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-300 rounded"
          >
            Mirrors
          </button>
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onOpenRequest}
            className="px-4 py-2 text-xs font-semibold text-zinc-950 bg-amber-300 hover:bg-amber-200 rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            Request Book
          </button>
        </div>
      </div>
    </header>
  );
}
