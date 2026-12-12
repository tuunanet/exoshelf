import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LinkEditionDialog } from "./LinkEditionDialog";
import { MoveProviderLinkDialog, providerLabel } from "./MoveProviderLinkDialog";
import { UnlinkEditionDialog } from "./UnlinkEditionDialog";
import { SectionHeading, sectionCardClass } from "./SectionHeading";
import { useLibrary } from "@/hooks/useLibrary";
import { useAppDispatch } from "@/state/appState";
import { formatReadingPosition } from "@/lib/format";
import {
  linkBookEdition,
  listBookEditions,
  listReadingHistory,
  moveProviderLinks,
  unlinkBookEdition,
  type Book,
  type EditionBook,
} from "@/lib/bridge";

function toMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const ROW_CLASS = "flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2";

/**
 * One edition row. A library edition is a button that opens its Overview;
 * a detached record has no detail view (ADR 0014 D1), so it stays inert.
 * Unlink sits beside the row body: the relation is the only thing it removes.
 * Move link pulls a provider link the row holds onto the open edition.
 */
function EditionRow({
  edition,
  onOpen,
  onUnlink,
  onMove,
  moveLabel,
}: {
  edition: EditionBook;
  onOpen?: (edition: EditionBook) => void;
  onUnlink?: (edition: EditionBook) => void;
  onMove?: (edition: EditionBook) => void;
  /** Accessible name for the move control; its absence hides the control. */
  moveLabel?: string;
}) {
  const body = (
    <>
      <div className="min-w-0">
        <p className="truncate font-medium">{edition.title?.trim() || "Unknown title"}</p>
        <p className="truncate text-xs text-muted-foreground">
          {edition.author?.trim() || "Unknown author"}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className="text-xs text-muted-foreground">
          {formatReadingPosition(edition.progressPercent)}
        </span>
        <Badge variant="secondary" className="text-[10px]">
          {edition.inLibrary ? "Library" : "Detached"}
        </Badge>
      </div>
    </>
  );
  return (
    <li data-testid={`detail-edition-${edition.id}`} className={ROW_CLASS}>
      {onOpen ? (
        <button
          type="button"
          onClick={() => onOpen(edition)}
          className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {body}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center justify-between gap-2">{body}</div>
      )}
      {onUnlink && (
        <Button
          variant="outline"
          size="sm"
          data-testid={`detail-edition-unlink-${edition.id}`}
          aria-label={`Unlink ${edition.title?.trim() || "edition"}`}
          onClick={() => onUnlink(edition)}
        >
          Unlink
        </Button>
      )}
      {onMove && moveLabel && (
        <Button
          variant="outline"
          size="sm"
          data-testid={`detail-edition-move-${edition.id}`}
          aria-label={moveLabel}
          onClick={() => onMove(edition)}
        >
          Move link here
        </Button>
      )}
    </li>
  );
}

/**
 * Linked editions of one durable book (ADR 0014 D9). The section also owns
 * the confirmation flow: pick another existing book, then link it as a
 * different edition without merging identities or moving annotations.
 */
export function BookEditions({ book }: { book: Book }) {
  const { books, collections, refresh } = useLibrary();
  const dispatch = useAppDispatch();
  const bookId = book.id;
  const [loadedEditions, setLoadedEditions] = useState<{
    bookId: number;
    editions: EditionBook[];
  } | null>(null);
  const [editionsVersion, setEditionsVersion] = useState(0);
  const [editionCandidates, setEditionCandidates] = useState<EditionBook[]>([]);
  const [editionDialogOpen, setEditionDialogOpen] = useState(false);
  const [editionBusy, setEditionBusy] = useState(false);
  const [editionError, setEditionError] = useState<string | null>(null);
  const [unlinkTarget, setUnlinkTarget] = useState<EditionBook | null>(null);
  const [unlinkBusy, setUnlinkBusy] = useState(false);
  const [unlinkError, setUnlinkError] = useState<string | null>(null);
  const [moveTarget, setMoveTarget] = useState<EditionBook | null>(null);
  const [moveBusy, setMoveBusy] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const editions =
    loadedEditions !== null && loadedEditions.bookId === bookId ? loadedEditions.editions : [];
  // Providers this edition already tracks. The move RPC takes every link a
  // row holds or rejects outright, so the control is offered only when this
  // edition tracks none of them — never a partial move the server would deny.
  const trackedProviders = new Set((book.providerLinks ?? []).map((link) => link.provider));
  const allLinksMovable = (edition: EditionBook) =>
    edition.providers.length > 0 &&
    edition.providers.every((provider) => !trackedProviders.has(provider));

  useEffect(() => {
    let cancelled = false;
    void listBookEditions(bookId)
      .then((found) => {
        if (!cancelled) setLoadedEditions({ bookId, editions: found });
      })
      .catch((err) => console.error("list_book_editions failed:", err));
    return () => {
      cancelled = true;
    };
  }, [bookId, editionsVersion]);

  const openEditionLink = async () => {
    setEditionError(null);
    setEditionCandidates([]);
    setEditionDialogOpen(true);
    setEditionBusy(true);
    try {
      const history = await listReadingHistory();
      const alreadyLinked = new Set(editions.map((edition) => edition.id));
      const candidates: EditionBook[] = [
        ...books
          .filter((candidate) => candidate.id !== bookId && !alreadyLinked.has(candidate.id))
          .map((candidate) => ({
            id: candidate.id,
            bookUid: candidate.bookUid ?? "",
            title: candidate.title,
            author: candidate.author,
            inLibrary: true,
            progressPercent: candidate.progressPercent,
            providers: (candidate.providerLinks ?? []).map((link) => link.provider),
          })),
        ...history
          .filter((candidate) => candidate.id !== bookId && !alreadyLinked.has(candidate.id))
          .map((candidate) => ({
            id: candidate.id,
            bookUid: candidate.bookUid,
            title: candidate.title,
            author: candidate.author,
            inLibrary: false,
            progressPercent: candidate.progressPercent,
            providers: (candidate.providerLinks ?? []).map((link) => link.provider),
          })),
      ];
      setEditionCandidates(candidates);
    } catch (err) {
      setEditionError(toMessage(err));
    } finally {
      setEditionBusy(false);
    }
  };

  const confirmEditionLink = async (source: EditionBook) => {
    setEditionBusy(true);
    setEditionError(null);
    try {
      await linkBookEdition(source.id, bookId);
      setEditionDialogOpen(false);
      setEditionsVersion((version) => version + 1);
      await refresh();
    } catch (err) {
      setEditionError(toMessage(err));
    } finally {
      setEditionBusy(false);
    }
  };

  const confirmEditionUnlink = async () => {
    if (!unlinkTarget) return;
    setUnlinkBusy(true);
    setUnlinkError(null);
    try {
      await unlinkBookEdition(unlinkTarget.id, bookId);
      setUnlinkTarget(null);
      setEditionsVersion((version) => version + 1);
      await refresh();
    } catch (err) {
      setUnlinkError(toMessage(err));
    } finally {
      setUnlinkBusy(false);
    }
  };

  const confirmProviderLinkMove = async () => {
    if (!moveTarget) return;
    setMoveBusy(true);
    setMoveError(null);
    try {
      await moveProviderLinks(moveTarget.id, bookId);
      setMoveTarget(null);
      setEditionsVersion((version) => version + 1);
      await refresh();
    } catch (err) {
      setMoveError(toMessage(err));
    } finally {
      setMoveBusy(false);
    }
  };

  return (
    <div className={sectionCardClass}>
      <SectionHeading
        title="Editions"
        help={{
          id: "editions-help",
          text: "Linked editions keep separate identities, positions, and annotations. Linking records the relation only; it does not move reading state or a provider link. Moving a provider link to this edition is its own confirmed action.",
        }}
      />
      {editions.length === 0 ? (
        <p data-testid="detail-editions-empty" className="mt-2 text-sm text-muted-foreground">
          No other editions linked. If this is a different edition of a book you already read, link
          them so the two books stay related.
        </p>
      ) : (
        <ul data-testid="detail-editions" className="mt-2 flex flex-col gap-2 text-sm">
          {editions.map((edition) => (
            <EditionRow
              key={edition.id}
              edition={edition}
              onOpen={
                edition.inLibrary
                  ? (target) =>
                      dispatch({ type: "open-book-detail", bookId: target.id, tab: "overview" })
                  : undefined
              }
              onUnlink={(target) => {
                setUnlinkError(null);
                setUnlinkTarget(target);
              }}
              onMove={(target) => {
                setMoveError(null);
                setMoveTarget(target);
              }}
              moveLabel={
                allLinksMovable(edition)
                  ? `Move ${edition.providers.map(providerLabel).join(", ")} link from ${
                      edition.title?.trim() || "edition"
                    } to this edition`
                  : undefined
              }
            />
          ))}
        </ul>
      )}
      <Button
        data-testid="detail-link-edition"
        size="sm"
        variant="outline"
        className="mt-3"
        disabled={editionBusy}
        onClick={() => void openEditionLink()}
      >
        Link another edition…
      </Button>

      <LinkEditionDialog
        key={editionDialogOpen ? "open" : "closed"}
        open={editionDialogOpen}
        currentTitle={book.title}
        candidates={editionCandidates}
        collections={collections}
        busy={editionBusy}
        error={editionError}
        onConfirm={(source) => void confirmEditionLink(source)}
        onCancel={() => {
          setEditionDialogOpen(false);
          setEditionError(null);
        }}
      />

      <UnlinkEditionDialog
        open={unlinkTarget !== null}
        editionTitle={unlinkTarget?.title?.trim() || undefined}
        busy={unlinkBusy}
        error={unlinkError}
        onConfirm={() => void confirmEditionUnlink()}
        onCancel={() => {
          setUnlinkTarget(null);
          setUnlinkError(null);
        }}
      />

      <MoveProviderLinkDialog
        open={moveTarget !== null}
        editionTitle={moveTarget?.title?.trim() || undefined}
        providers={moveTarget?.providers}
        busy={moveBusy}
        error={moveError}
        onConfirm={() => void confirmProviderLinkMove()}
        onCancel={() => {
          setMoveTarget(null);
          setMoveError(null);
        }}
      />
    </div>
  );
}
