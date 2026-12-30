import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  countBookPages,
  hardcoverSetRating,
  hardcoverSetStatus,
  moveToProviderPosition,
  setProviderMatchEdition,
  unlinkProviderBook,
} from "@/lib/bridge";
import type { HardcoverStatusValue } from "@/lib/bridge";
import { useOnlineStatus } from "@/hooks/useOnlineStatus";
import { hardcoverSyncMode, useHardcover } from "@/state/hardcoverState";
import type { Book } from "@/types/domain";
import type {
  HardcoverEditionFacts,
  HardcoverMatchState,
} from "../../../../../electron/shared/hardcoverMatch";
import {
  positionDiffers,
  remotePercentFor,
  remotePositionLabel,
} from "../../../../../electron/shared/hardcoverPosition";
import { BookCover } from "../BookCover";
import { SectionHeading } from "../SectionHeading";
import { HardcoverRating } from "./HardcoverRating";

/**
 * Props of the Hardcover section on the Overview tab. The parent (BookDetail)
 * fetches the match state and gates rendering on the switch + sign-in; this
 * component renders only the matched state. No-match states are a sibling
 * component (`HardcoverMatchPanel`), so neither imports the other.
 */
export interface HardcoverSectionProps {
  book: Book;
  state: HardcoverMatchState;
  /** "Change match" — the parent swaps to the match panel. */
  onChangeMatch: () => void;
  /** The existing local finish action; picking Read routes through it. */
  onFinish: () => void | Promise<void>;
}

const SYNC_COPY = {
  normal: "Reading progress syncs to Hardcover from this device.",
  undecided: "Syncing is paused until you choose your sync preferences.",
  paused: "Automatic syncing is off by your choice.",
  future_only: "New reading progress syncs to this account.",
  held: "Automatic syncing is paused. Check Hardcover in Connected accounts.",
};

/** The five statuses the reader can set deliberately, in Hardcover's words. */
const STATUS_OPTIONS: Array<{ value: HardcoverStatusValue; label: string }> = [
  { value: "want_to_read", label: "Want to Read" },
  { value: "reading", label: "Currently Reading" },
  { value: "read", label: "Read" },
  { value: "paused", label: "Paused" },
  { value: "dropped", label: "Did Not Finish" },
];

/** The cached label or slug, as the picker's stored slug; null when unmapped. */
function statusValueOf(status: string | null): HardcoverStatusValue | null {
  const normalized = (status ?? "").trim().toLowerCase();
  if (normalized === "want to read" || normalized === "want_to_read") return "want_to_read";
  if (normalized === "currently reading" || normalized === "reading") return "reading";
  if (normalized === "read" || normalized === "finished") return "read";
  if (normalized === "paused") return "paused";
  if (normalized === "dropped" || normalized === "dnf" || normalized === "did not finish") {
    return "dropped";
  }
  return null;
}

function editionLabel(edition: HardcoverEditionFacts): string {
  const parts = [edition.format ?? "Edition"];
  if (edition.pages !== null) parts.push(`${edition.pages} pages`);
  if (edition.publisher !== null && edition.publisher.trim() !== "") {
    parts.push(edition.publisher);
  }
  return parts.join(" · ");
}

function isbnFor(edition: HardcoverEditionFacts): string | null {
  return edition.isbn13 ?? edition.isbn10;
}

function messageFor(error: unknown): string {
  return error instanceof Error && error.message.trim() !== ""
    ? error.message
    : "The Hardcover request failed.";
}

export function HardcoverSection({ book, state, onChangeMatch, onFinish }: HardcoverSectionProps) {
  const [filePages, setFilePages] = useState<{ bookUid: string; pageCount: number } | null>(null);
  const [unlinkOpen, setUnlinkOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [ratingPending, setRatingPending] = useState(false);
  const [positionPending, setPositionPending] = useState(false);
  const [pendingRating, setPendingRating] = useState<number | null | undefined>(undefined);
  const [pendingStatus, setPendingStatus] = useState<HardcoverStatusValue | null>(null);
  const [statusPending, setStatusPending] = useState(false);
  const online = useOnlineStatus();
  const syncMode = hardcoverSyncMode(useHardcover()?.status);
  const bookUid = book.bookUid ?? null;
  const cachedRating = state.userBook?.rating ?? null;
  const removedOnSite = state.userBook?.removedOnSite === true;
  const cachedStatus = removedOnSite ? null : statusValueOf(state.userBook?.status ?? null);
  const match = state.match;

  useEffect(() => {
    if (pendingRating !== undefined && pendingRating === cachedRating) {
      setPendingRating(undefined);
    }
  }, [pendingRating, cachedRating]);

  useEffect(() => {
    if (pendingStatus !== null && pendingStatus === cachedStatus) {
      setPendingStatus(null);
    }
  }, [pendingStatus, cachedStatus]);

  useEffect(() => {
    if (book.format !== "pdf" || bookUid === null) return;
    let cancelled = false;
    countBookPages(bookUid)
      .then((result) => {
        if (!cancelled && result !== null) {
          setFilePages({ bookUid, pageCount: result.pageCount });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [book.format, bookUid]);

  const localPages =
    filePages !== null && filePages.bookUid === bookUid ? filePages.pageCount : null;

  if (match === null) return null;

  const facts = match.facts;
  const authorYear = [facts.authors.join(", ") || "Unknown author", facts.year]
    .filter((part): part is string | number => part !== null && part !== "")
    .join(" · ");
  const communityRating =
    facts.rating === null
      ? "No community rating yet"
      : `Hardcover rating ${facts.rating.toFixed(1)}${
          facts.ratingsCount === null
            ? ""
            : ` · ${facts.ratingsCount.toLocaleString("en-US")} rating${
                facts.ratingsCount === 1 ? "" : "s"
              }`
        }`;
  const edition = facts.edition;
  const editionRows: [string, string][] =
    edition === null
      ? []
      : [
          ["Format", edition.format ?? "—"],
          ["Pages", edition.pages === null ? "—" : `${edition.pages} pages`],
          ["Publisher", edition.publisher ?? "—"],
          ["ISBN", isbnFor(edition) ?? "—"],
        ];
  const currentEditionId = match.editionId ?? edition?.id ?? null;
  const rating = pendingRating !== undefined ? pendingRating : cachedRating;
  const statusValue = pendingStatus !== null ? pendingStatus : cachedStatus;
  const remotePercent = removedOnSite ? null : remotePercentFor(state.userBook, facts);
  const positionDiffersNow =
    !removedOnSite && positionDiffers(state.userBook, facts, book.progressPercent ?? null);

  const changeRating = (rating: number | null) => {
    if (bookUid === null) return;
    setActionError(null);
    setPendingRating(rating);
    setRatingPending(true);
    void hardcoverSetRating({ bookUid, rating })
      .then((userBook) => setPendingRating(userBook.rating))
      .catch((error) => {
        setPendingRating(undefined);
        setActionError(messageFor(error));
      })
      .finally(() => setRatingPending(false));
  };

  const changeStatus = (raw: string) => {
    const slug = STATUS_OPTIONS.find((option) => option.value === raw)?.value;
    if (slug === undefined || bookUid === null) return;
    setActionError(null);
    setPendingStatus(slug);
    setStatusPending(true);
    const remoteWrite = (async () => {
      // The Read pick queues the finish first: while its push is queued the
      // sync owns the remote insert, so this write must not race ahead of it.
      if (slug === "read") await onFinish();
      return hardcoverSetStatus({ bookUid, status: slug });
    })();
    void remoteWrite
      .then((userBook) => setPendingStatus(statusValueOf(userBook.status)))
      .catch((error) => {
        setPendingStatus(null);
        setActionError(messageFor(error));
      })
      .finally(() => setStatusPending(false));
  };

  const goThere = () => {
    if (bookUid === null || remotePercent === null) return;
    setActionError(null);
    setPositionPending(true);
    void moveToProviderPosition(bookUid, "hardcover", remotePercent)
      .catch((error) => setActionError(messageFor(error)))
      .finally(() => setPositionPending(false));
  };

  const confirmUnlink = () => {
    setUnlinkOpen(false);
    if (bookUid === null) return;
    setActionError(null);
    void unlinkProviderBook(bookUid, "hardcover").catch((error) =>
      setActionError(messageFor(error)),
    );
  };

  return (
    <section data-testid="hardcover-section">
      <SectionHeading
        title="Hardcover"
        help={{
          id: "hardcover-sync-help",
          text: SYNC_COPY[syncMode],
          testId: "hardcover-section-sync",
          buttonTestId: "hardcover-section-sync-toggle",
        }}
      />

      <div className="mt-3 flex flex-col gap-4 sm:flex-row">
        <div data-testid="hardcover-section-cover" className="w-24 shrink-0">
          <BookCover
            book={{ title: facts.title, coverPath: match.coverPath }}
            className="aspect-[2/3] w-24"
            initialClassName="text-3xl"
          />
        </div>

        <div className="min-w-0 flex-1">
          <p data-testid="hardcover-section-title" className="text-base font-medium">
            {facts.title}
          </p>
          <p data-testid="hardcover-section-author" className="text-sm text-muted-foreground">
            {authorYear}
          </p>
          {facts.series !== null && (
            <p className="mt-1 text-sm">
              <span className="text-muted-foreground">Series: </span>
              <span data-testid="hardcover-section-series">
                {facts.series.name}
                {facts.series.position === null || facts.series.position.trim() === ""
                  ? ""
                  : ` · ${facts.series.position}`}
              </span>
            </p>
          )}
          <p className="mt-1 text-sm">
            <span className="text-muted-foreground">Genres: </span>
            <span data-testid="hardcover-section-genres">
              {facts.genres.length === 0 ? "—" : facts.genres.join(", ")}
            </span>
          </p>
          <p data-testid="hardcover-section-rating" className="mt-1 text-sm">
            {communityRating}
          </p>
        </div>
      </div>

      {edition !== null && (
        <div data-testid="hardcover-section-edition" className="mt-4">
          <h4 className="text-sm font-medium text-muted-foreground">Matched Hardcover edition</h4>
          <dl className="mt-1 grid grid-cols-[7rem_1fr] items-baseline gap-x-4 gap-y-1 text-sm">
            {editionRows.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {facts.editions.length > 1 && (
            <label className="mt-2 flex flex-col gap-1 text-sm">
              <span className="font-medium">Switch edition</span>
              <select
                data-testid="hardcover-section-edition-select"
                aria-label="Hardcover edition"
                className="h-9 rounded-md border bg-background px-3 text-sm"
                value={currentEditionId === null ? "" : String(currentEditionId)}
                onChange={(event) => {
                  const editionId = Number(event.target.value);
                  if (bookUid === null || !Number.isInteger(editionId)) return;
                  setActionError(null);
                  void setProviderMatchEdition(bookUid, editionId).catch((error) =>
                    setActionError(messageFor(error)),
                  );
                }}
              >
                {currentEditionId === null && (
                  <option value="" disabled>
                    Choose an edition…
                  </option>
                )}
                {facts.editions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {editionLabel(option)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}

      {book.format === "pdf" && localPages !== null && (
        <p
          data-testid="hardcover-section-file-pages"
          className="mt-2 text-sm text-muted-foreground"
        >
          Your file: {localPages.toLocaleString("en-US")} pages
        </p>
      )}

      <dl className="mt-4 grid grid-cols-[7rem_1fr] items-baseline gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Your rating</dt>
        <dd data-testid="hardcover-section-reader-rating">
          <HardcoverRating
            value={rating}
            disabled={ratingPending || bookUid === null || !online}
            onRatingChange={changeRating}
          />
          <p
            data-testid="hardcover-rating-disclosure"
            className="mt-1 text-sm text-muted-foreground"
          >
            Rating a book that is not in your Hardcover library adds it there as Want to Read.
          </p>
        </dd>
        <dt className="text-muted-foreground">Hardcover status</dt>
        <dd data-testid="hardcover-section-status">
          <select
            data-testid="hardcover-section-status-select"
            aria-label="Hardcover status"
            className="h-8 max-w-56 rounded-md border bg-background px-2 text-sm"
            disabled={statusPending || bookUid === null || !online}
            value={statusValue ?? ""}
            onChange={(event) => changeStatus(event.target.value)}
          >
            {statusValue === null && (
              <option value="" disabled>
                {removedOnSite
                  ? "Removed from your Hardcover library"
                  : "Not in your Hardcover library yet"}
              </option>
            )}
            {STATUS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          {removedOnSite && pendingStatus === null && (
            <p
              data-testid="hardcover-section-status-note"
              className="mt-1 text-sm text-muted-foreground"
            >
              Removed from your Hardcover library. It is no longer on the shelf. Pick a status to
              add it back.
            </p>
          )}
        </dd>
        <dt className="text-muted-foreground">Hardcover position</dt>
        <dd data-testid="hardcover-section-position">
          {removedOnSite ? "—" : remotePositionLabel(state.userBook, facts)}
        </dd>
      </dl>
      {!online && (
        <p data-testid="hardcover-rating-offline" className="mt-1 text-sm text-muted-foreground">
          Connect to the internet to change your rating or status.
        </p>
      )}
      {positionDiffersNow && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="hardcover-go-there"
            disabled={positionPending || bookUid === null}
            onClick={goThere}
          >
            Go there
          </Button>
          <span className="text-muted-foreground">
            Jump to Hardcover&apos;s position and clear the saved place.
          </span>
        </div>
      )}

      {actionError !== null && (
        <p
          data-testid="hardcover-section-error"
          role="alert"
          className="mt-2 text-sm text-destructive"
        >
          {actionError}
        </p>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <Button asChild variant="outline" size="sm">
          <a
            data-testid="hardcover-open"
            href={`https://hardcover.app/id/book/${facts.hardcoverBookId}`}
            target="_blank"
            rel="noreferrer noopener"
          >
            Open on Hardcover
          </a>
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="hardcover-change-match"
          onClick={onChangeMatch}
        >
          Change match
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="hardcover-unlink"
          disabled={bookUid === null}
          onClick={() => setUnlinkOpen(true)}
        >
          Unlink
        </Button>
      </div>

      <Dialog
        open={unlinkOpen}
        onOpenChange={(next) => {
          if (!next) setUnlinkOpen(false);
        }}
      >
        <DialogContent data-testid="hardcover-unlink-dialog" className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Unlink from Hardcover?</DialogTitle>
            <DialogDescription>
              This removes the match on this device. Your Hardcover library and reading history stay
              as they are.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="hardcover-unlink-cancel"
              onClick={() => setUnlinkOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              data-testid="hardcover-unlink-confirm"
              onClick={confirmUnlink}
            >
              Unlink
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
