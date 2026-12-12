import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { EditionBook } from "@/lib/bridge";
import { cn } from "@/lib/utils";
import type { CollectionSummary } from "@/types/domain";
import { candidateLabel, filterEditionCandidates } from "./editionPicker";

interface LinkEditionDialogProps {
  open: boolean;
  currentTitle?: string;
  candidates: EditionBook[];
  /** Loaded collection summaries; the scope list narrows candidates by membership. */
  collections: CollectionSummary[];
  busy: boolean;
  error: string | null;
  onConfirm: (source: EditionBook) => void;
  onCancel: () => void;
}

/**
 * Confirmation for a cross-edition link (ADR 0014 D9). The two books stay
 * separate identities and the link transfers no state, so this dialog names
 * what it does and does not do before the user commits.
 *
 * Candidates render as a filterable list instead of a native `<select>`: in a
 * large library an unfiltered dropdown is unusable, so the query narrows by
 * the displayed title or author and the collection scope narrows by
 * membership. The committed candidate is always a visible row — filtering a
 * selected candidate out disarms the confirm button.
 */
export function LinkEditionDialog({
  open,
  currentTitle,
  candidates,
  collections,
  busy,
  error,
  onConfirm,
  onCancel,
}: LinkEditionDialogProps) {
  const [query, setQuery] = useState("");
  const [scopeIds, setScopeIds] = useState<number[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const filtered = useMemo(
    () => filterEditionCandidates(candidates, { query, scopeIds, collections }),
    [candidates, collections, query, scopeIds],
  );
  const selected = filtered.find((candidate) => String(candidate.id) === selectedId) ?? null;
  const activeCandidate = activeIndex < filtered.length ? filtered[activeIndex] : undefined;
  const active = activeCandidate === undefined ? -1 : activeIndex;
  const allScoped = scopeIds.length === 0;

  // Keep the highlighted row inside the scroll viewport (same as the palette).
  useEffect(() => {
    if (activeCandidate === undefined) return;
    document
      .getElementById(`link-edition-option-${activeCandidate.id}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeCandidate]);

  const toggleScope = (collectionId: number, checked: boolean) => {
    setScopeIds((ids) =>
      checked ? [...ids, collectionId] : ids.filter((id) => id !== collectionId),
    );
    setActiveIndex(0);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent data-testid="link-edition-dialog" className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Link another edition?</DialogTitle>
          <DialogDescription>
            {currentTitle === undefined
              ? "Confirm that another book is a different edition of the same work."
              : `Confirm that another book is the same work as ${currentTitle}.`}{" "}
            ExoShelf keeps both books as separate identities.
          </DialogDescription>
        </DialogHeader>

        {candidates.length === 0 ? (
          <p data-testid="link-edition-empty" className="text-sm text-muted-foreground">
            {busy
              ? "Loading other books…"
              : "No other books are available to link. If the other edition is not in ExoShelf yet, import it or relink its file first, then link it here."}
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Other edition</span>
              <Input
                data-testid="link-edition-search"
                type="text"
                role="combobox"
                aria-expanded={true}
                placeholder="Filter by title or author"
                autoComplete="off"
                value={query}
                aria-controls="link-edition-list"
                aria-activedescendant={
                  activeCandidate === undefined
                    ? undefined
                    : `link-edition-option-${activeCandidate.id}`
                }
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown" && active < filtered.length - 1) {
                    event.preventDefault();
                    setActiveIndex(active + 1);
                  } else if (event.key === "ArrowUp" && active > 0) {
                    event.preventDefault();
                    setActiveIndex(active - 1);
                  } else if (event.key === "Enter" && activeCandidate !== undefined) {
                    event.preventDefault();
                    setSelectedId(String(activeCandidate.id));
                  }
                }}
              />
            </label>

            {collections.length > 0 && (
              <div data-testid="link-edition-scope" className="flex flex-col gap-1.5 text-sm">
                <label className="flex items-center gap-2">
                  <Checkbox
                    data-testid="link-edition-scope-all"
                    checked={allScoped}
                    onCheckedChange={() => {
                      setScopeIds([]);
                      setActiveIndex(0);
                    }}
                  />
                  <span>All collections</span>
                </label>
                <div className="flex flex-col gap-1.5">
                  {collections.map((collection) => (
                    <label key={collection.id} className="flex items-center gap-2">
                      <Checkbox
                        data-testid={`link-edition-scope-${collection.id}`}
                        checked={scopeIds.includes(collection.id)}
                        onCheckedChange={(checked) => {
                          toggleScope(collection.id, checked === true);
                        }}
                      />
                      <span className="min-w-0 truncate">{collection.name}</span>
                    </label>
                  ))}
                </div>
                {!allScoped && (
                  <p className="text-xs text-muted-foreground">
                    Detached Reading history records belong to no collection and are only offered
                    under All collections.
                  </p>
                )}
              </div>
            )}

            <div
              id="link-edition-list"
              role="listbox"
              aria-label="Other edition"
              data-testid="link-edition-list"
              className="max-h-56 overflow-y-auto rounded-md border p-1"
            >
              {filtered.map((candidate, index) => {
                const selectedHere = selected !== null && selected.id === candidate.id;
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    role="option"
                    id={`link-edition-option-${candidate.id}`}
                    data-testid={`link-edition-option-${candidate.id}`}
                    aria-selected={selectedHere}
                    onClick={() => setSelectedId(String(candidate.id))}
                    className={cn(
                      "block w-full truncate rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent/60",
                      "aria-selected:bg-accent",
                      index === active && "ring-3 ring-ring/50",
                    )}
                  >
                    {candidateLabel(candidate)}
                  </button>
                );
              })}
              {filtered.length === 0 && (
                <p
                  role="status"
                  data-testid="link-edition-no-match"
                  className="px-2 py-3 text-sm text-muted-foreground"
                >
                  No books match this filter.
                </p>
              )}
            </div>
          </div>
        )}

        <div className="rounded-md border bg-muted/40 p-3 text-sm">
          <p className="font-medium">What linking does</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
            <li>Records that the two books are editions of one work.</li>
            <li>
              Changes no reading state: each edition keeps its own position and provider link.
            </li>
            <li data-testid="link-edition-annotation-note">
              Annotations stay with the other edition; they do not move automatically.
            </li>
          </ul>
        </div>

        {error !== null ? (
          <p data-testid="link-edition-error" role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="link-edition-cancel"
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            data-testid="link-edition-confirm"
            disabled={selected === null || busy}
            onClick={() => {
              if (selected !== null) onConfirm(selected);
            }}
          >
            {busy ? "Linking…" : "Link editions"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
