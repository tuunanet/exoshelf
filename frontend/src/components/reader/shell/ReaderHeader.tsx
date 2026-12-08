import { BookOpen, Presentation, Search, Settings, TableOfContents } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  formatShortcutAria,
  formatShortcutDisplay,
  READER_BOOK_MODE_SHORTCUT,
  READER_PANEL_SHORTCUTS,
  READER_SEARCH_SHORTCUTS,
} from "@/lib/readerShortcuts";
import { ArrowLeft } from "lucide-react";
import type { ReaderTheme } from "@/state/readerState";
import type { Annotation, Book } from "@/types/domain";
import { ReaderAppearance } from "../ReaderAppearance";
import { PdfHeaderControls } from "./PdfHeaderControls";
import { ReaderBookmarkControl } from "./ReaderBookmarkControl";

interface ReaderHeaderProps {
  book: Book;
  isPdf: boolean;
  isEpub: boolean;
  theme: ReaderTheme;
  bookMode: boolean;
  presentation: boolean;
  pdfSidebarOpen: boolean;
  onTogglePdfSidebar: () => void;
  onPdfControlsHost: (el: HTMLElement | null) => void;
  onOpenNav: () => void;
  onOpenSearch: () => void;
  onToggleBookMode: () => void;
  onTogglePresentation: () => void;
  appearanceOpen: boolean;
  onAppearanceOpenChange: (open: boolean) => void;
  bookmarked: boolean;
  onToggleBookmark: () => void;
  labelTarget: { bookmark: Annotation; hint: string } | null;
  onCloseLabel: () => void;
  onCommitLabel: (bookmarkId: number, label: string) => void;
  onOpenSettings: () => void;
  onBack: () => void;
}

/**
 * Cap for the absolutely-centered reader title: half its box must stay clear
 * of the nearest control on each side of the header, or the title paints over
 * the controls once the window narrows (tuxbooks-8ahd). Measured rather than
 * hard-coded because the flanking groups differ per format (the PDF zoom
 * cluster vs the icon row) and change size with content. Children classify by
 * their own center, so a group wide enough to cross the header midpoint still
 * clamps the cap (to zero, once the controls really win the whole row) instead
 * of falling back to the raw share. Only control groups count: non-control
 * children (the flex spacer) stretch across the center by design and would
 * otherwise poison the reach. Children are observed, not just the
 * header: the portal host starts empty and fills when the PDF reader docks
 * its toolbar, changing a child's width without the header's. `remountKey`
 * re-arms the observer when presentation rebuilds the header.
 */
function useTitleWidthCap(
  headerRef: React.RefObject<HTMLElement | null>,
  remountKey: boolean,
): void {
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const measure = () => {
      const title = header.querySelector<HTMLElement>('[data-testid="reader-title"]');
      if (!title) return;
      const hb = header.getBoundingClientRect();
      const center = hb.left + hb.width / 2;
      let leftReach = hb.left;
      let rightReach = hb.right;
      for (const child of Array.from(header.children)) {
        const isControl =
          child.matches("button, input, [role='combobox']") ||
          child.querySelector("button, input, [role='combobox']") !== null;
        if (!isControl) continue;
        const r = child.getBoundingClientRect();
        if (r.left + r.width / 2 <= center) leftReach = Math.max(leftReach, r.right);
        else rightReach = Math.min(rightReach, r.left);
      }
      // A small gap keeps the title's hover target from touching a control.
      const half = Math.min(center - leftReach, rightReach - center) - 8;
      title.style.maxWidth = `${Math.max(0, Math.floor(Math.min(hb.width * 0.45, 2 * half)))}px`;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    for (const child of Array.from(header.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [headerRef, remountKey]);
}

/**
 * The centered reader title. The header keeps it centered at every window
 * width, the measured width cap shrinks it progressively so it always
 * truncates before it could reach a control, and a hover tooltip reveals the
 * full title while the text is actually truncated.
 */
function ReaderTitle({ title }: { title: string }) {
  const [hovering, setHovering] = useState(false);
  const [truncated, setTruncated] = useState(false);
  return (
    <Tooltip open={hovering && truncated} onOpenChange={setHovering}>
      <TooltipTrigger asChild>
        <p
          data-testid="reader-title"
          className="pointer-events-auto absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 truncate text-center text-sm font-medium"
          onPointerEnter={(event) => {
            setHovering(true);
            setTruncated(event.currentTarget.scrollWidth > event.currentTarget.clientWidth);
          }}
        >
          {title}
        </p>
      </TooltipTrigger>
      <TooltipContent>{title}</TooltipContent>
    </Tooltip>
  );
}

/** The reader toolbar. Hidden entirely while presenting. */
export function ReaderHeader({
  book,
  isPdf,
  isEpub,
  theme,
  bookMode,
  presentation,
  pdfSidebarOpen,
  onTogglePdfSidebar,
  onPdfControlsHost,
  onOpenNav,
  onOpenSearch,
  onToggleBookMode,
  onTogglePresentation,
  appearanceOpen,
  onAppearanceOpenChange,
  bookmarked,
  onToggleBookmark,
  labelTarget,
  onCloseLabel,
  onCommitLabel,
  onOpenSettings,
  onBack,
}: ReaderHeaderProps) {
  const headerRef = useRef<HTMLElement>(null);
  useTitleWidthCap(headerRef, presentation);
  if (presentation) return null;
  return (
    <header
      ref={headerRef}
      className="relative flex shrink-0 items-center gap-1 border-b border-[var(--reader-chrome-border,var(--border))] px-2 py-1.5"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            data-testid="reader-back"
            aria-label="Back to Library"
            onClick={onBack}
          >
            <ArrowLeft />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Back to Library</TooltipContent>
      </Tooltip>

      {isPdf && (
        <PdfHeaderControls
          sidebarOpen={pdfSidebarOpen}
          onToggleSidebar={onTogglePdfSidebar}
          onHost={onPdfControlsHost}
        />
      )}

      {/* Spacer: keeps the trailing controls at the right edge. The title is
          centered on the header itself, not on the space between the unequal
          left and right groups, since the PDF zoom controls make the left
          group much wider. Its width cap is measured against the controls
          (useTitleWidthCap) so it truncates before it could touch them. */}
      <div className="min-w-0 flex-1" />

      <ReaderTitle title={book.title} />

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            data-testid="reader-nav-trigger"
            aria-label="Contents and bookmarks"
            aria-keyshortcuts={formatShortcutAria(READER_PANEL_SHORTCUTS.contents)}
            onClick={onOpenNav}
          >
            <TableOfContents />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Contents (Ctrl+Shift+C)</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            data-testid="reader-search"
            aria-label="Search in book"
            aria-keyshortcuts={formatShortcutAria(READER_SEARCH_SHORTCUTS.primary)}
            onClick={onOpenSearch}
          >
            <Search />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          Search in book ({formatShortcutDisplay(READER_SEARCH_SHORTCUTS.primary)})
        </TooltipContent>
      </Tooltip>

      {/* Book mode (spec tuxbooks-9pr, stories 25/26): the header twin of the
          appearance popover's viewer/book segment group, same shared flag, so
          one control behaves identically in both readers. Its pressed state
          mirrors the popover segment: the icon fills while on. */}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            data-testid="reader-book-mode"
            aria-label="Book mode"
            aria-keyshortcuts={formatShortcutAria(READER_BOOK_MODE_SHORTCUT)}
            aria-pressed={bookMode}
            onClick={onToggleBookMode}
          >
            <BookOpen className={bookMode ? "fill-current" : undefined} />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          Book mode ({formatShortcutDisplay(READER_BOOK_MODE_SHORTCUT)})
        </TooltipContent>
      </Tooltip>

      <ReaderAppearance
        format={book.format}
        open={appearanceOpen}
        onOpenChange={onAppearanceOpenChange}
      />

      {isEpub && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              data-testid="epub-presentation-toggle"
              title="Presentation mode (Ctrl+L)"
              aria-label="Presentation mode (Ctrl+L)"
              aria-pressed={presentation}
              onClick={onTogglePresentation}
            >
              <Presentation />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Presentation mode (Ctrl+L)</TooltipContent>
        </Tooltip>
      )}

      <ReaderBookmarkControl
        bookmarked={bookmarked}
        onToggle={onToggleBookmark}
        labelTarget={labelTarget}
        onCloseLabel={onCloseLabel}
        onCommitLabel={onCommitLabel}
        theme={theme}
      />

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            data-testid="reader-settings"
            aria-label="Settings"
            aria-haspopup="dialog"
            onClick={onOpenSettings}
          >
            <Settings />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Settings</TooltipContent>
      </Tooltip>
    </header>
  );
}
