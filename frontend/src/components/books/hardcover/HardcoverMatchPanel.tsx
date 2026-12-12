import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { BookCover } from "../BookCover";
import { SectionHeading } from "../SectionHeading";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { HardcoverCandidate } from "../../../../../electron/shared/hardcoverMatch";
import type { Book } from "@/types/domain";
import type { HardcoverMatchController } from "@/hooks/useHardcoverMatch";

export interface HardcoverMatchPanelProps {
  book: Book;
  match: HardcoverMatchController;
  changing: boolean;
  onCancelChange: () => void;
  onAccepted: () => void;
}

function toMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function candidateLine(candidate: HardcoverCandidate): string {
  return [candidate.author, candidate.year].filter((part) => part != null).join(" · ");
}

function CandidateCard({
  candidate,
  busy,
  onAccept,
}: {
  candidate: HardcoverCandidate;
  busy: boolean;
  onAccept: (hardcoverBookId: number) => void;
}) {
  return (
    <Card data-testid={`hardcover-candidate-${candidate.hardcoverBookId}`} size="sm">
      <CardContent className="flex items-center gap-3">
        <BookCover
          book={{ title: candidate.title, coverPath: candidate.coverPath }}
          className="h-20 w-14 shrink-0 text-xl"
        />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{candidate.title}</p>
          <p className="text-xs text-muted-foreground">{candidateLine(candidate)}</p>
        </div>
        <Button
          size="sm"
          data-testid={`hardcover-accept-${candidate.hardcoverBookId}`}
          disabled={busy}
          onClick={() => onAccept(candidate.hardcoverBookId)}
        >
          Accept
        </Button>
      </CardContent>
    </Card>
  );
}

/**
 * The no-match surface: automatic matching progress, one-click suggestions,
 * manual search, and a pasted link. A matched book shows this panel only after
 * "Change match" (or when the match disappears).
 */
export function HardcoverMatchPanel({
  book,
  match,
  changing,
  onCancelChange,
  onAccepted,
}: HardcoverMatchPanelProps) {
  const [showManual, setShowManual] = useState(false);
  const [searchTitle, setSearchTitle] = useState(book.title);
  const [searchAuthor, setSearchAuthor] = useState(book.author ?? "");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<HardcoverCandidate[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [pasteUrl, setPasteUrl] = useState("");
  const [pasting, setPasting] = useState(false);
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [acceptingId, setAcceptingId] = useState<number | null>(null);
  const [acceptError, setAcceptError] = useState<string | null>(null);

  const accept = async (hardcoverBookId: number) => {
    setAcceptingId(hardcoverBookId);
    setAcceptError(null);
    try {
      await match.accept(hardcoverBookId);
      onAccepted();
    } catch (err) {
      setAcceptError(toMessage(err));
    } finally {
      setAcceptingId(null);
    }
  };

  const submitSearch = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setShowManual(true);
    setSearching(true);
    setSearchError(null);
    try {
      setResults(await match.search(searchTitle.trim(), searchAuthor.trim()));
    } catch (err) {
      setSearchError(toMessage(err));
    } finally {
      setSearching(false);
    }
  };

  const submitPaste = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPasting(true);
    setPasteError(null);
    try {
      await match.paste(pasteUrl.trim());
      setPasteUrl("");
      onAccepted();
    } catch (err) {
      setPasteError(toMessage(err));
    } finally {
      setPasting(false);
    }
  };

  const suggestions = match.outcome?.outcome === "suggestions" ? match.outcome.candidates : [];
  const notFound = match.outcome?.outcome === "not-found";
  const showSuggestions = suggestions.length > 0 && !showManual && !changing;
  const title = changing ? "Change Hardcover match" : "Hardcover";

  return (
    <section data-testid="hardcover-match-panel">
      <SectionHeading
        title={title}
        trailing={
          changing ? (
            <Button
              size="sm"
              variant="ghost"
              data-testid="hardcover-match-cancel"
              onClick={onCancelChange}
            >
              Cancel
            </Button>
          ) : undefined
        }
      />

      {match.error ? (
        <div
          data-testid="hardcover-match-error"
          role="alert"
          className="mt-3 rounded-md border border-destructive/40 bg-destructive/5 p-3"
        >
          <p className="text-sm font-medium text-destructive">Couldn't reach Hardcover</p>
          <p className="mt-1 text-xs text-muted-foreground">{match.error}</p>
          <Button
            size="sm"
            variant="outline"
            className="mt-2"
            data-testid="hardcover-match-retry"
            onClick={() => void match.retry()}
          >
            Try again
          </Button>
        </div>
      ) : match.matching ? (
        <p
          data-testid="hardcover-matching"
          className="mt-3 flex items-center gap-2 text-sm text-muted-foreground"
        >
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          Matching on Hardcover…
        </p>
      ) : showSuggestions ? (
        <>
          <p className="mt-1 text-sm text-muted-foreground">
            Is this the right book? Accepting links your copy to it.
          </p>
          <div className="mt-3 flex flex-col gap-2">
            {suggestions.map((candidate) => (
              <CandidateCard
                key={candidate.hardcoverBookId}
                candidate={candidate}
                busy={acceptingId === candidate.hardcoverBookId}
                onAccept={(id) => void accept(id)}
              />
            ))}
          </div>
          <Button
            size="sm"
            variant="ghost"
            className="mt-2"
            data-testid="hardcover-search-instead"
            onClick={() => setShowManual(true)}
          >
            Search Hardcover instead
          </Button>
        </>
      ) : (
        <>
          {changing ? (
            <p className="mt-1 text-sm text-muted-foreground">
              Search for the right book or paste a link to it.
            </p>
          ) : notFound ? (
            <p data-testid="hardcover-not-found" className="mt-1 text-sm text-muted-foreground">
              Nothing found on Hardcover. Search by title and author, or paste a link.
            </p>
          ) : (
            <p className="mt-1 text-sm text-muted-foreground">
              Match this book to a Hardcover record.
            </p>
          )}

          <form
            data-testid="hardcover-search-form"
            onSubmit={submitSearch}
            className="mt-3 flex flex-wrap items-end gap-2"
          >
            <div className="min-w-40 flex-1">
              <Label htmlFor={`hardcover-search-title-${book.id}`}>Title</Label>
              <Input
                id={`hardcover-search-title-${book.id}`}
                data-testid="hardcover-search-title"
                className="mt-1"
                value={searchTitle}
                onChange={(event) => setSearchTitle(event.target.value)}
              />
            </div>
            <div className="min-w-36 flex-1">
              <Label htmlFor={`hardcover-search-author-${book.id}`}>Author</Label>
              <Input
                id={`hardcover-search-author-${book.id}`}
                data-testid="hardcover-search-author"
                className="mt-1"
                value={searchAuthor}
                onChange={(event) => setSearchAuthor(event.target.value)}
              />
            </div>
            <Button
              size="sm"
              type="submit"
              data-testid="hardcover-search-submit"
              disabled={searching || searchTitle.trim() === ""}
            >
              {searching && <Loader2 data-icon="inline-start" className="size-4 animate-spin" />}
              Search
            </Button>
          </form>
          {searchError && (
            <p data-testid="hardcover-search-error" className="mt-2 text-xs text-destructive">
              {searchError}
            </p>
          )}
          {results !== null && (
            <div data-testid="hardcover-search-results" className="mt-3 flex flex-col gap-2">
              {results.length === 0 ? (
                <p className="text-sm text-muted-foreground">No matches on Hardcover.</p>
              ) : (
                results.map((candidate) => (
                  <CandidateCard
                    key={candidate.hardcoverBookId}
                    candidate={candidate}
                    busy={acceptingId === candidate.hardcoverBookId}
                    onAccept={(id) => void accept(id)}
                  />
                ))
              )}
            </div>
          )}

          <form
            data-testid="hardcover-paste-form"
            onSubmit={submitPaste}
            className="mt-4 flex flex-wrap items-end gap-2"
          >
            <div className="min-w-56 flex-1">
              <Label htmlFor={`hardcover-paste-url-${book.id}`}>Paste a Hardcover link</Label>
              <Input
                id={`hardcover-paste-url-${book.id}`}
                data-testid="hardcover-paste-url"
                className="mt-1"
                placeholder="https://hardcover.app/books/…"
                value={pasteUrl}
                onChange={(event) => setPasteUrl(event.target.value)}
              />
            </div>
            <Button
              size="sm"
              type="submit"
              data-testid="hardcover-paste-submit"
              disabled={pasting || pasteUrl.trim() === ""}
            >
              {pasting && <Loader2 data-icon="inline-start" className="size-4 animate-spin" />}
              Use link
            </Button>
          </form>
          {pasteError && (
            <p data-testid="hardcover-paste-error" className="mt-2 text-xs text-destructive">
              {pasteError}
            </p>
          )}
        </>
      )}

      {acceptError && (
        <p data-testid="hardcover-accept-error" className="mt-2 text-xs text-destructive">
          {acceptError}
        </p>
      )}
    </section>
  );
}
