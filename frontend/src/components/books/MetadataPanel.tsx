import { useEffect, useState } from "react";
import { Loader2, RefreshCw, RotateCcw, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { getProviderMatchState, hardcoverReadComparison, onHardcoverChanged } from "@/lib/bridge";
import { showsHardcoverSurfaces, useHardcover } from "@/state/hardcoverState";
import type { Book, BookMetadata } from "@/types/domain";
import type { HardcoverComparison } from "../../../../electron/shared/hardcoverCompare";
import type { BookMetadataCuration } from "@/hooks/useBookMetadata";
import { CoverField } from "./metadata/CoverField";
import { HardcoverCompareDialog } from "./metadata/HardcoverCompareDialog";
import { MetadataFieldGrid } from "./metadata/MetadataFieldGrid";
import { fromForm, toForm, type MetadataFormState } from "./metadata/metadataForm";

export interface MetadataPanelProps {
  book: Book;
  curation: BookMetadataCuration;
}

/**
 * The detail view's single metadata form (issue #58, simplified). One set of
 * fields, one Save: the backend persists the edits and writes the fields the
 * format supports into the file behind a one-time `.bak` backup; fields the
 * format cannot store stay as library edits. The cover block curates the
 * library cover only — the book file's own cover is never touched.
 */
export function MetadataPanel({ book, curation }: MetadataPanelProps) {
  const {
    metadata,
    loading,
    saving,
    embedding,
    error,
    embedError,
    embedSuccess,
    reset,
    changeCover,
    restoreCover,
    embed,
    applyOverrides,
  } = curation;
  const hardcover = useHardcover();
  const showHardcover = showsHardcoverSurfaces(hardcover?.status ?? null);
  const [form, setForm] = useState<MetadataFormState | null>(null);
  const [formSource, setFormSource] = useState<BookMetadata | null>(null);
  const [hardcoverMatch, setHardcoverMatch] = useState<{
    bookUid: string;
    hardcoverBookId: number;
  } | null>(null);
  const [comparison, setComparison] = useState<HardcoverComparison | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [copyAppliedFor, setCopyAppliedFor] = useState<number | null>(null);
  const bookUid = book.bookUid ?? null;

  useEffect(() => {
    if (!showHardcover || bookUid === null) {
      setHardcoverMatch(null);
      return;
    }
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    const load = () => {
      getProviderMatchState(bookUid)
        .then((state) => {
          if (cancelled) return;
          setHardcoverMatch(
            state.match === null
              ? null
              : { bookUid, hardcoverBookId: state.match.facts.hardcoverBookId },
          );
        })
        .catch(() => {
          if (!cancelled) setHardcoverMatch(null);
        });
    };
    void load();
    void onHardcoverChanged((payload) => {
      if (payload.bookUid === bookUid) void load();
    }).then((fn) => {
      if (cancelled) fn();
      else unsubscribe = fn;
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [bookUid, showHardcover]);

  // Sync the draft whenever the curation view changes (initial load, save,
  // reset) — adjusted during render, not in an effect, so typing is never
  // clobbered and book switches never leak a stale draft.
  if (metadata !== formSource) {
    setFormSource(metadata);
    setForm(metadata ? toForm(metadata.effective) : null);
  }

  const set = <K extends keyof MetadataFormState>(field: K, value: MetadataFormState[K]) => {
    setForm((current) => (current ? { ...current, [field]: value } : current));
  };

  const baseline = metadata ? toForm(metadata.effective) : null;
  const dirty =
    form !== null && baseline !== null && JSON.stringify(form) !== JSON.stringify(baseline);
  const anyOverridden = metadata ? Object.values(metadata.overridden).some(Boolean) : false;
  const copyApplied = copyAppliedFor === book.id;
  const canSubmit =
    form !== null && form.title.trim() !== "" && (dirty || (copyApplied && anyOverridden));

  const onSave = async () => {
    if (!form || !canSubmit) return;
    await embed(fromForm(form));
    setCopyAppliedFor(null);
  };

  const onCancel = () => {
    setForm(baseline);
  };

  const openComparison = async () => {
    if (hardcoverMatch === null) return;
    setCompareLoading(true);
    setCompareError(null);
    try {
      setComparison(await hardcoverReadComparison(hardcoverMatch));
    } catch (err) {
      setCompareError(err instanceof Error ? err.message : String(err));
    } finally {
      setCompareLoading(false);
    }
  };

  const formatLabel = book.format.toUpperCase();

  return (
    <div data-testid="metadata-panel" className="mt-6">
      <div
        data-testid="metadata-card"
        className="rounded-lg border bg-card p-5 text-card-foreground"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Edit Metadata</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Edit this book&apos;s details. Saving writes what the {formatLabel} format supports
              into the file; the rest stays in your library.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {showHardcover && hardcoverMatch !== null && hardcoverMatch.bookUid === bookUid && (
              <Button
                variant="outline"
                size="sm"
                data-testid="metadata-panel-hardcover"
                title="Compare this book's library metadata with Hardcover and copy the fields you pick"
                disabled={dirty || compareLoading || saving || embedding}
                onClick={() => void openComparison()}
              >
                {compareLoading ? (
                  <Loader2 data-icon="inline-start" className="size-4 animate-spin" />
                ) : (
                  <RefreshCw data-icon="inline-start" />
                )}
                Update from Hardcover…
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              data-testid="metadata-panel-reset"
              title="Restore the book file's values. Your library edits are removed; the file itself is never touched."
              disabled={!metadata || saving || embedding || loading || !anyOverridden}
              onClick={() => void reset()}
            >
              <RotateCcw data-icon="inline-start" />
              Discard library edits
            </Button>
          </div>
        </div>

        {compareError !== null && (
          <p
            data-testid="metadata-panel-hardcover-error"
            role="alert"
            className="mt-2 text-sm text-destructive"
          >
            {compareError}
          </p>
        )}

        {loading || !metadata || !form ? (
          <p
            data-testid="metadata-panel-loading"
            className="flex items-center gap-2 py-6 text-sm text-muted-foreground"
          >
            {error ? (
              <span data-testid="metadata-panel-error" role="alert" className="text-destructive">
                {error}
              </span>
            ) : (
              <>
                <Loader2 className="size-4 animate-spin" />
                Loading metadata…
              </>
            )}
          </p>
        ) : (
          <>
            <div className="mt-4 flex items-start gap-2 rounded-md border border-sky-500/40 bg-sky-500/10 p-2.5 text-xs text-sky-900 dark:text-sky-100">
              <div className="flex flex-col gap-1.5">
                <p>
                  Saving writes these values into the {formatLabel} file. Other machines get them
                  only when they receive the file. Fields {formatLabel} cannot store stay as library
                  edits.
                </p>
                <p data-testid="metadata-panel-backup-note">
                  The first save creates a one-time <span className="font-mono">.bak</span> copy
                  next to the book; later saves keep it. If the book folder is cloud-synced, the
                  backup travels with it, and deleting it there removes it on every machine.
                  ExoShelf cannot recreate the original after that.
                </p>
              </div>
            </div>

            {/* An implicit auto column grows to its widest item, and one long chip dragged
                every field past the card. grid-cols-1 keeps the column at the card's width. */}
            <div className="mt-4 grid grid-cols-1 gap-4">
              <MetadataFieldGrid form={form} metadata={metadata} onChange={set} />
            </div>

            <Separator className="my-4" />

            <CoverField
              metadata={metadata}
              onChangeCover={changeCover}
              onRestoreCover={restoreCover}
            />
          </>
        )}

        {embedError && (
          <p
            data-testid="metadata-panel-save-error"
            className="mt-4 text-sm text-destructive"
            role="alert"
          >
            {embedError}
          </p>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          {embedSuccess && !embedError && (
            <span
              data-testid="metadata-panel-saved"
              role="status"
              className="mr-auto text-sm text-emerald-600 dark:text-emerald-400"
            >
              {anyOverridden
                ? `Saved. Fields ${formatLabel} cannot store stay as library edits.`
                : `Saved. Written into the ${formatLabel} file.`}
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            data-testid="metadata-panel-cancel"
            disabled={!form || !dirty || saving || embedding}
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            data-testid="metadata-panel-save"
            title={`Save changes; storeable fields are written into the ${formatLabel} (a one-time .bak backup is kept)`}
            disabled={!canSubmit || saving || embedding || loading}
            onClick={() => void onSave()}
          >
            {embedding ? (
              <Loader2 data-icon="inline-start" className="size-4 animate-spin" />
            ) : (
              <Save data-icon="inline-start" />
            )}
            Save
          </Button>
        </div>
      </div>

      {comparison !== null && metadata !== null && form !== null && hardcoverMatch !== null && (
        <HardcoverCompareDialog
          open
          comparison={comparison}
          metadata={metadata}
          current={fromForm(form)}
          onOpenChange={(open) => {
            if (!open) setComparison(null);
          }}
          onApply={async (target, applyCover) => {
            const metadataChanged =
              form !== null && JSON.stringify(target) !== JSON.stringify(fromForm(form));
            await applyOverrides(hardcoverMatch.bookUid, target, applyCover);
            if (metadataChanged) setCopyAppliedFor(book.id);
            setComparison(null);
          }}
        />
      )}
    </div>
  );
}
