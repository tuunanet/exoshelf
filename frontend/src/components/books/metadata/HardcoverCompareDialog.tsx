import { useState } from "react";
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
import { coverFileUrl } from "@/lib/bridge";
import type { MetadataFields } from "@/types/domain";
import type { HardcoverComparison } from "../../../../../electron/shared/hardcoverCompare";

type RowKey =
  | "title"
  | "subtitle"
  | "authors"
  | "publisher"
  | "language"
  | "isbn"
  | "publicationDate"
  | "series"
  | "description"
  | "subjects";

interface Row {
  key: RowKey;
  label: string;
  current: string;
  remote: string;
  enabled: boolean;
}

export interface HardcoverCompareDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  comparison: HardcoverComparison;
  metadata: { coverPath: string | null };
  current: MetadataFields;
  onApply: (form: MetadataFields, applyCover: boolean) => Promise<void>;
}

const LABELS: Record<RowKey, string> = {
  title: "Title",
  subtitle: "Subtitle",
  authors: "Authors",
  publisher: "Publisher",
  language: "Language",
  isbn: "ISBN",
  publicationDate: "Publication date",
  series: "Series",
  description: "Description",
  subjects: "Subjects / Tags",
};

function text(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function listText(values: string[] | null | undefined): string {
  return (values ?? [])
    .map(text)
    .filter((value) => value !== "")
    .join(", ");
}

function sameText(left: string, right: string): boolean {
  return left === right;
}

function seriesText(name: string, index: number | null): string {
  const title = text(name);
  if (title === "") return "";
  return index === null ? title : `${title} #${index}`;
}

function stringRow(
  key: RowKey,
  current: string | null | undefined,
  remote: string | null | undefined,
): Row {
  const left = text(current);
  const right = text(remote);
  return {
    key,
    label: LABELS[key],
    current: left,
    remote: right,
    enabled: right !== "" && !sameText(left, right),
  };
}

function listRow(
  key: "authors" | "subjects",
  current: string[] | null | undefined,
  remote: string[] | null | undefined,
): Row {
  const left = listText(current);
  const right = listText(remote);
  return {
    key,
    label: LABELS[key],
    current: left,
    remote: right,
    enabled: right !== "" && !sameText(left, right),
  };
}

function seriesRow(current: MetadataFields, remote: HardcoverComparison["fields"]): Row {
  const left = seriesText(text(current.series), current.seriesIndex);
  const right = seriesText(text(remote.series), remote.seriesIndex);
  const same = sameText(text(current.series), text(remote.series));
  return {
    key: "series",
    label: LABELS.series,
    current: left,
    remote: right,
    enabled: right !== "" && !(same && current.seriesIndex === remote.seriesIndex),
  };
}

function rowsFor(current: MetadataFields, remote: HardcoverComparison["fields"]): Row[] {
  return [
    stringRow("title", current.title, remote.title),
    stringRow("subtitle", current.subtitle, remote.subtitle),
    listRow("authors", current.authors, remote.authors),
    stringRow("publisher", current.publisher, remote.publisher),
    stringRow("language", current.language, remote.language),
    stringRow("isbn", current.isbn, remote.isbn),
    stringRow("publicationDate", current.publicationDate, remote.publicationDate),
    seriesRow(current, remote),
    stringRow("description", current.description, remote.description),
    listRow("subjects", current.subjects, remote.subjects),
  ];
}

function selectedRows(rows: Row[]): Record<RowKey, boolean> {
  return Object.fromEntries(rows.map((row) => [row.key, false])) as Record<RowKey, boolean>;
}

function targetForm(
  base: MetadataFields,
  remote: HardcoverComparison["fields"],
  selected: Record<RowKey, boolean>,
): MetadataFields {
  const target = { ...base };
  if (selected.title && remote.title !== null) target.title = remote.title;
  if (selected.subtitle) target.subtitle = remote.subtitle;
  if (selected.authors && remote.authors !== null) target.authors = remote.authors;
  if (selected.publisher) target.publisher = remote.publisher;
  if (selected.language) target.language = remote.language;
  if (selected.isbn) target.isbn = remote.isbn;
  if (selected.publicationDate) target.publicationDate = remote.publicationDate;
  if (selected.series && remote.series !== null) {
    target.series = remote.series;
    target.seriesIndex = remote.seriesIndex;
  }
  if (selected.description) target.description = remote.description;
  if (selected.subjects && remote.subjects !== null) target.subjects = remote.subjects;
  return target;
}

export function HardcoverCompareDialog({
  open,
  onOpenChange,
  comparison,
  metadata,
  current,
  onApply,
}: HardcoverCompareDialogProps) {
  const rows = rowsFor(current, comparison.fields);
  const [selected, setSelected] = useState<Record<RowKey, boolean>>(() => selectedRows(rows));
  const coverAvailable = comparison.coverPath !== null;
  const [cover, setCover] = useState(coverAvailable && metadata.coverPath === null);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const anySelected = Object.values(selected).some(Boolean) || cover;

  const toggle = (key: RowKey, value: boolean) => {
    setSelected((state) => ({ ...state, [key]: value }));
  };

  const apply = async () => {
    setApplying(true);
    setApplyError(null);
    try {
      await onApply(targetForm(current, comparison.fields, selected), cover);
      onOpenChange(false);
    } catch (error) {
      setApplyError(error instanceof Error ? error.message : String(error));
    } finally {
      setApplying(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="hardcover-compare-dialog" className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Update from Hardcover</DialogTitle>
          <DialogDescription>
            Pick the values to copy into this book&apos;s library metadata. The book file is not
            changed, and nothing is sent back to Hardcover.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[60vh] overflow-y-auto pr-1">
          {rows.map((row) => (
            <div
              key={row.key}
              data-testid={`hardcover-compare-row-${row.key}`}
              className="flex items-start gap-3 border-b py-3 last:border-b-0"
            >
              <Checkbox
                data-testid={`hardcover-compare-check-${row.key}`}
                checked={selected[row.key]}
                disabled={!row.enabled}
                aria-label={`Copy ${row.label} from Hardcover`}
                onCheckedChange={(value) => toggle(row.key, value === true)}
              />
              <div className="min-w-0 flex-1">
                <div className="font-medium">{row.label}</div>
                {row.key === "subjects" && (
                  <p
                    data-testid="hardcover-compare-subjects-note"
                    className="text-xs text-muted-foreground"
                  >
                    Hardcover calls these genre tags; they are a different vocabulary from your
                    subjects.
                  </p>
                )}
                <div className="mt-1 grid gap-2 text-sm sm:grid-cols-2">
                  <div className="min-w-0">
                    <div className="text-xs text-muted-foreground">In ExoShelf</div>
                    <div
                      data-testid={`hardcover-compare-current-${row.key}`}
                      className="break-words"
                    >
                      {row.current === "" ? "—" : row.current}
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs text-muted-foreground">On Hardcover</div>
                    <div
                      data-testid={`hardcover-compare-remote-${row.key}`}
                      className="break-words"
                    >
                      {row.remote === "" ? "—" : row.remote}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ))}

          <div
            data-testid="hardcover-compare-row-cover"
            className="flex items-start gap-3 border-t py-3"
          >
            <Checkbox
              data-testid="hardcover-compare-cover-check"
              checked={cover}
              disabled={!coverAvailable}
              aria-label="Copy the cover from Hardcover"
              onCheckedChange={(value) => setCover(value === true)}
            />
            <div className="min-w-0 flex-1">
              <div className="font-medium">Cover</div>
              <div className="mt-1 grid gap-2 text-sm sm:grid-cols-2">
                <div className="min-w-0">
                  <div className="text-xs text-muted-foreground">In ExoShelf</div>
                  {metadata.coverPath === null ? (
                    <div data-testid="hardcover-compare-current-cover">—</div>
                  ) : (
                    <img
                      data-testid="hardcover-compare-current-cover"
                      src={coverFileUrl(metadata.coverPath)}
                      alt=""
                      className="h-16 w-11 rounded border object-cover"
                    />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="text-xs text-muted-foreground">On Hardcover</div>
                  {coverAvailable ? (
                    <img
                      data-testid="hardcover-compare-remote-cover"
                      src={coverFileUrl(comparison.coverPath ?? "")}
                      alt=""
                      className="h-16 w-11 rounded border object-cover"
                    />
                  ) : (
                    <div data-testid="hardcover-compare-remote-cover">—</div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {applyError !== null && (
          <p
            data-testid="hardcover-compare-error"
            role="alert"
            className="text-sm text-destructive"
          >
            {applyError}
          </p>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="hardcover-compare-cancel"
            disabled={applying}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            data-testid="hardcover-compare-apply"
            disabled={applying || !anySelected}
            onClick={() => void apply()}
          >
            Apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
