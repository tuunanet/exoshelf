import { useState } from "react";

import { Button } from "@/components/ui/button";
import type {
  HardcoverRebuildApplyResult,
  HardcoverRebuildItem,
  HardcoverRebuildPreview,
} from "@/lib/bridge";
import {
  BLANK_FIELD_LABEL,
  CHANGE_LABEL,
  DESTINATION_LABEL,
  EXCEPTION_LABEL,
  OUTCOME_LABEL,
  READ_STATE_LABEL,
  RESULT_LABEL,
  canConfirmSource,
  summarySentence,
} from "./hardcoverRebuildLabels";

export function ApplyResults({ result }: { result: HardcoverRebuildApplyResult }) {
  return (
    <>
      <div data-testid="hardcover-rebuild-apply-totals" className="grid grid-cols-3 gap-2 text-sm">
        <p>Completed: {result.completed}</p>
        <p>Skipped: {result.skipped}</p>
        <p>Failed: {result.failed}</p>
      </div>
      <section aria-label="Changes on Hardcover">
        <h3 className="font-medium">Changes on Hardcover</h3>
        <ul className="mt-2 flex flex-col gap-3">
          {result.outcomes.map((outcome, index) => (
            <li
              key={`${outcome.hardcoverBookId ?? "unknown"}-${index}`}
              className="rounded-md border p-3 text-sm"
            >
              <p className="font-medium">{outcome.titles.join(", ") || "Untitled"}</p>
              <p>{CHANGE_LABEL[outcome.change]}</p>
              <p>{OUTCOME_LABEL[outcome.outcome]}</p>
              {outcome.reason ? (
                <p className="text-xs text-muted-foreground">{outcome.reason}</p>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function ItemCard({ item }: { item: HardcoverRebuildItem }) {
  return (
    <li
      key={`${item.hardcoverBookId ?? "unknown"}-${item.bookUids.join("-")}`}
      className="rounded-md border p-3 text-sm"
    >
      <p className="font-medium">{item.titles.join(", ") || "Untitled"}</p>
      <p>{RESULT_LABEL[item.action]}</p>
      {item.action === "exclude" ? <p>Hardcover: {DESTINATION_LABEL[item.destination]}</p> : null}
      {(item.action === "add-entry" || item.action === "fill-blank-status") &&
      item.proposedStatus ? (
        <p>Suggested status: {item.proposedStatus}</p>
      ) : null}
      {item.positionProposal ? <p>Suggested position: page {item.positionProposal.page}</p> : null}
      {item.editionId !== null ? <p>Matched edition: {item.editionId}</p> : null}
      <p>Reading progress: {READ_STATE_LABEL[item.readState]}</p>
      {item.blankFields.length > 0 ? (
        <p>
          Missing on Hardcover:{" "}
          {item.blankFields.map((field) => BLANK_FIELD_LABEL[field]).join(", ")}
        </p>
      ) : null}
      {item.preservedValues.map((value) => (
        <p key={value}>On Hardcover: {value}</p>
      ))}
      {item.evidence.map((value) => (
        <p key={value} className="text-xs text-muted-foreground">
          {value}
        </p>
      ))}
      {item.exclusionReason ? (
        <p className="text-xs text-muted-foreground">{item.exclusionReason}</p>
      ) : null}
      {item.positionSkipReason ? (
        <p className="text-xs text-muted-foreground">{item.positionSkipReason}</p>
      ) : null}
    </li>
  );
}

function ComparisonSummary({ totals }: { totals: HardcoverRebuildPreview["totals"] }) {
  const hasSuggestions = totals.addEntry > 0 || totals.fillBlankStatus > 0 || totals.positions > 0;
  const empty = !hasSuggestions && totals.preserved === 0 && totals.exceptions === 0;
  return (
    <>
      <div
        data-testid="hardcover-rebuild-totals"
        className={
          empty
            ? "flex flex-wrap gap-x-3 text-xs text-muted-foreground"
            : "grid grid-cols-2 gap-2 text-sm"
        }
      >
        <p>Suggested additions: {totals.addEntry}</p>
        <p>Missing statuses: {totals.fillBlankStatus}</p>
        <p>Missing positions: {totals.positions}</p>
        <p>Unchanged: {totals.preserved}</p>
        <p>Skipped: {totals.excluded}</p>
        {!empty ? <p>Things to check: {totals.exceptions}</p> : null}
      </div>
      {empty ? (
        <div
          data-testid="hardcover-rebuild-empty"
          className="rounded-md border p-3 text-sm"
          role="status"
        >
          <p className="font-medium">No books to compare</p>
          <p>
            Check that each book has a Hardcover match and saved reading progress on this device.
          </p>
        </div>
      ) : hasSuggestions ? (
        <>
          {totals.addEntry > 0 || totals.fillBlankStatus > 0 ? (
            <p data-testid="hardcover-rebuild-date-note" className="text-sm">
              Statuses are restored without reading dates. Hardcover briefly records the change and
              ExoShelf clears the dates right after.
            </p>
          ) : null}
          <p className="text-sm">{summarySentence(totals)}</p>
        </>
      ) : totals.exceptions === 0 ? (
        <p className="text-sm">Nothing needs updating for the books we compared.</p>
      ) : null}
      {totals.exceptions > 0 ? (
        <p className="text-sm">
          See Things to check for details about books or progress ExoShelf couldn’t compare.
        </p>
      ) : null}
    </>
  );
}

function UnchangedGroup({ items }: { items: HardcoverRebuildItem[] }) {
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;
  return (
    <details
      data-testid="hardcover-rebuild-unchanged"
      className="rounded-md border p-3 text-sm"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium select-none">
        Unchanged ({items.length})
      </summary>
      {open ? (
        <ul className="mt-2 flex flex-col gap-3">
          {items.map((item) => (
            <ItemCard
              key={`${item.hardcoverBookId ?? "unknown"}-${item.bookUids.join("-")}`}
              item={item}
            />
          ))}
        </ul>
      ) : null}
    </details>
  );
}

export function HardcoverRebuildComparison({
  preview,
  busy,
  onConfirmSource,
}: {
  preview: HardcoverRebuildPreview;
  busy: boolean;
  onConfirmSource(sourceAccountId: number): void;
}) {
  const missing = preview.items.filter(
    (item) => item.action === "add-entry" || item.action === "fill-blank-status",
  );
  const skipped = preview.items.filter((item) => item.action === "exclude");
  const unchanged = preview.items.filter((item) => item.action === "preserve");
  return (
    <div className="flex flex-col gap-4">
      <p data-testid="hardcover-rebuild-destination" className="text-sm font-medium">
        Hardcover account: {preview.destination.username ?? "Unknown username"} (#
        {preview.destination.accountId})
      </p>
      <ComparisonSummary totals={preview.totals} />
      {missing.length > 0 ? (
        <section aria-label="Missing from Hardcover">
          <h3 className="font-medium">Missing from Hardcover</h3>
          <ul className="mt-2 flex flex-col gap-3">
            {missing.map((item) => (
              <ItemCard
                key={`${item.hardcoverBookId ?? "unknown"}-${item.bookUids.join("-")}`}
                item={item}
              />
            ))}
          </ul>
        </section>
      ) : null}
      <UnchangedGroup items={unchanged} />
      {skipped.length > 0 ? (
        <section aria-label="Skipped books">
          <h3 className="font-medium">Skipped</h3>
          <ul className="mt-2 flex flex-col gap-3">
            {skipped.map((item) => (
              <ItemCard
                key={`${item.hardcoverBookId ?? "unknown"}-${item.bookUids.join("-")}`}
                item={item}
              />
            ))}
          </ul>
        </section>
      ) : null}

      {preview.exceptions.length > 0 ? (
        <section aria-label="Things to check">
          <h3 className="font-medium">Things to check</h3>
          <ul className="mt-2 flex flex-col gap-3">
            {preview.exceptions.map((exception, index) => (
              <li
                key={`${exception.kind}-${exception.hardcoverBookId ?? "unknown"}-${index}`}
                className="rounded-md border border-amber-500/40 p-3 text-sm"
              >
                <p className="font-medium">{exception.titles.join(", ")}</p>
                <p>{exception.message}</p>
                <p className="text-xs text-muted-foreground">{EXCEPTION_LABEL[exception.kind]}</p>
                {canConfirmSource(exception) ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="mt-2"
                    disabled={busy}
                    onClick={() => {
                      if (exception.sourceAccountId !== null) {
                        onConfirmSource(exception.sourceAccountId);
                      }
                    }}
                  >
                    Compare using statuses from account #{exception.sourceAccountId}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          {preview.exceptions.some(canConfirmSource) ? (
            <p className="mt-2 text-xs text-muted-foreground">
              ExoShelf uses those statuses only for this comparison. Your sync settings stay the
              same.
            </p>
          ) : null}
        </section>
      ) : null}

      <section aria-label="Comparison details">
        <details data-testid="hardcover-rebuild-limitations">
          <summary className="cursor-pointer text-sm font-medium select-none">
            What does this comparison include?
          </summary>
          <ul className="mt-2 list-disc pl-5 text-xs text-muted-foreground">
            {preview.limitations.map((limitation) => (
              <li key={limitation}>{limitation}</li>
            ))}
          </ul>
        </details>
      </section>
    </div>
  );
}
