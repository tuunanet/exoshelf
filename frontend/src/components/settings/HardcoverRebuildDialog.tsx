import { useEffect, useRef, useState } from "react";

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
  hardcoverRebuildApply,
  hardcoverRebuildCancel,
  hardcoverRebuildPreview,
  type HardcoverRebuildApplyResult,
  type HardcoverRebuildBlankField,
  type HardcoverRebuildExceptionKind,
  type HardcoverRebuildItem,
  type HardcoverRebuildPreview,
  type HardcoverStatus,
} from "@/lib/bridge";

const RESULT_LABEL = {
  "add-entry": "Missing from Hardcover",
  "fill-blank-status": "Missing reading status",
  preserve: "Unchanged",
  exclude: "Skipped",
};

const DESTINATION_LABEL: Record<HardcoverRebuildItem["destination"], string> = {
  missing: "Missing",
  existing: "Existing",
  "not-checked": "Not checked",
  "lookup-failed": "Couldn’t check",
};

const READ_STATE_LABEL: Record<HardcoverRebuildItem["readState"], string> = {
  "not-checked": "Not checked",
  "no-read": "No reading history",
  "blank-position": "No saved position",
  "populated-position": "Saved",
  "multiple-reads": "Multiple reading sessions",
};

const EXCEPTION_LABEL: Record<HardcoverRebuildExceptionKind, string> = {
  "ambiguous-evidence": "Conflicting book details",
  "deliberate-removal": "Possibly removed",
  "lookup-failed": "Couldn’t check Hardcover",
  "source-confirmation-required": "Confirm the account",
  "source-unavailable": "Account unavailable",
  "invalid-evidence": "Unusable book details",
  "pending-progress": "Waiting to sync",
};

const BLANK_FIELD_LABEL: Record<HardcoverRebuildBlankField, string> = {
  status: "Status",
  rating: "Rating",
  edition: "Edition",
  position: "Position",
};

function cancelId(previewId: string | null): void {
  if (previewId === null) return;
  void hardcoverRebuildCancel({ previewId }).catch(() => undefined);
}

interface DialogState {
  preview: HardcoverRebuildPreview | null;
  busy: boolean;
  error: string | null;
  applying: boolean;
  result: HardcoverRebuildApplyResult | null;
}

function canConfirmSource(issue: HardcoverRebuildPreview["exceptions"][number]) {
  return (
    issue.kind === "source-confirmation-required" &&
    issue.sourceAccountId !== null &&
    issue.sourceAccountId > 0
  );
}

const OUTCOME_LABEL: Record<HardcoverRebuildApplyResult["outcomes"][number]["outcome"], string> = {
  completed: "Completed",
  skipped: "Skipped",
  failed: "Failed",
};

const CHANGE_LABEL: Record<HardcoverRebuildApplyResult["outcomes"][number]["change"], string> = {
  entry: "Missing entry",
  status: "Reading status",
  position: "Position",
};

function ApplyResults({ result }: { result: HardcoverRebuildApplyResult }) {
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

function summarySentence(totals: HardcoverRebuildPreview["totals"]): string {
  const parts: string[] = [];
  if (totals.addEntry > 0) parts.push("add the missing entries");
  if (totals.fillBlankStatus > 0) parts.push("restore the missing statuses");
  if (totals.positions > 0) parts.push("fill the missing positions");
  const joined =
    parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
  return `ExoShelf can ${joined} below.`;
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

function AccountRebuildDialog() {
  const [state, setState] = useState<DialogState | null>(null);
  const requestSeq = useRef(0);
  const latestPreviewId = useRef<string | null>(null);

  useEffect(
    () => () => {
      requestSeq.current += 1;
      const previewId = latestPreviewId.current;
      latestPreviewId.current = null;
      cancelId(previewId);
    },
    [],
  );

  const startPreview = async (sourceAccountId: number | null) => {
    const seq = ++requestSeq.current;
    const previousPreviewId = latestPreviewId.current;
    latestPreviewId.current = null;
    cancelId(previousPreviewId);
    setState({ preview: null, busy: true, error: null, applying: false, result: null });
    try {
      const preview = await hardcoverRebuildPreview(
        sourceAccountId === null ? {} : { confirmedSourceAccountId: sourceAccountId },
      );
      if (requestSeq.current !== seq) {
        cancelId(preview.previewId);
        return;
      }
      latestPreviewId.current = preview.previewId;
      setState({ preview, busy: false, error: null, applying: false, result: null });
    } catch (cause) {
      if (requestSeq.current !== seq) return;
      setState({
        preview: null,
        busy: false,
        error: cause instanceof Error ? cause.message : String(cause),
        applying: false,
        result: null,
      });
    }
  };

  const apply = async () => {
    const previewId = latestPreviewId.current;
    if (previewId === null) return;
    setState((current) => (current === null ? null : { ...current, applying: true, error: null }));
    try {
      const result = await hardcoverRebuildApply({ previewId });
      setState((current) => (current === null ? null : { ...current, applying: false, result }));
    } catch (cause) {
      setState((current) =>
        current === null
          ? null
          : {
              ...current,
              applying: false,
              error: cause instanceof Error ? cause.message : String(cause),
            },
      );
    }
  };

  const cancel = () => {
    requestSeq.current += 1;
    const previewId = latestPreviewId.current;
    latestPreviewId.current = null;
    cancelId(previewId);
    setState(null);
  };

  const preview = state?.preview ?? null;
  const canApply =
    preview !== null &&
    state !== null &&
    !state.applying &&
    state.result === null &&
    preview.totals.addEntry + preview.totals.fillBlankStatus + preview.totals.positions > 0;
  const canRetry =
    preview !== null && state !== null && !state.applying && state.result?.retryAvailable === true;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        data-testid="hardcover-rebuild-open"
        onClick={() => void startPreview(null)}
      >
        Compare with Hardcover
      </Button>
      <Dialog
        open={state !== null}
        onOpenChange={(open) => {
          if (!open) cancel();
        }}
      >
        <DialogContent data-testid="hardcover-rebuild-dialog" className="sm:max-w-[640px]">
          <DialogHeader>
            <DialogTitle>Hardcover comparison</DialogTitle>
            <DialogDescription>This comparison won’t change either library.</DialogDescription>
          </DialogHeader>

          <div className="max-h-[60vh] overflow-y-auto pr-1">
            {state?.busy ? <p role="status">Comparing books…</p> : null}
            {state?.applying ? <p role="status">Applying the approved changes…</p> : null}
            {state?.error ? (
              <p role="alert" className="text-sm text-destructive">
                {state.error}
              </p>
            ) : null}
            {preview ? (
              <div className="flex flex-col gap-4">
                <p data-testid="hardcover-rebuild-destination" className="text-sm font-medium">
                  Hardcover account: {preview.destination.username ?? "Unknown username"} (#
                  {preview.destination.accountId})
                </p>
                {state?.result ? (
                  <ApplyResults result={state.result} />
                ) : (
                  <>
                    <ComparisonSummary totals={preview.totals} />
                    {preview.items.length > 0 ? (
                      <section aria-label="Books in this comparison">
                        <h3 className="font-medium">Books</h3>
                        <ul className="mt-2 flex flex-col gap-3">
                          {preview.items.map((item) => (
                            <li
                              key={`${item.hardcoverBookId ?? "unknown"}-${item.bookUids.join("-")}`}
                              className="rounded-md border p-3 text-sm"
                            >
                              <p className="font-medium">{item.titles.join(", ") || "Untitled"}</p>
                              <p>{RESULT_LABEL[item.action]}</p>
                              {item.action === "exclude" ? (
                                <p>Hardcover: {DESTINATION_LABEL[item.destination]}</p>
                              ) : null}
                              {(item.action === "add-entry" ||
                                item.action === "fill-blank-status") &&
                              item.proposedStatus ? (
                                <p>Suggested status: {item.proposedStatus}</p>
                              ) : null}
                              {item.positionProposal ? (
                                <p>Suggested position: page {item.positionProposal.page}</p>
                              ) : null}
                              {item.editionId !== null ? (
                                <p>Matched edition: {item.editionId}</p>
                              ) : null}
                              <p>Reading progress: {READ_STATE_LABEL[item.readState]}</p>
                              {item.blankFields.length > 0 ? (
                                <p>
                                  Missing on Hardcover:{" "}
                                  {item.blankFields
                                    .map((field) => BLANK_FIELD_LABEL[field])
                                    .join(", ")}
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
                                <p className="text-xs text-muted-foreground">
                                  {item.exclusionReason}
                                </p>
                              ) : null}
                              {item.positionSkipReason ? (
                                <p className="text-xs text-muted-foreground">
                                  {item.positionSkipReason}
                                </p>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      </section>
                    ) : null}
                  </>
                )}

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
                          <p className="text-xs text-muted-foreground">
                            {EXCEPTION_LABEL[exception.kind]}
                          </p>
                          {canConfirmSource(exception) ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="mt-2"
                              disabled={state?.busy === true}
                              onClick={() => void startPreview(exception.sourceAccountId)}
                            >
                              Compare using statuses from account #{exception.sourceAccountId}
                            </Button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                    {preview.exceptions.some(canConfirmSource) ? (
                      <p className="mt-2 text-xs text-muted-foreground">
                        ExoShelf uses those statuses only for this comparison. Your sync settings
                        stay the same.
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
            ) : null}
          </div>

          <DialogFooter>
            {canApply ? (
              <Button
                type="button"
                size="sm"
                data-testid="hardcover-rebuild-apply"
                onClick={() => void apply()}
              >
                Apply
              </Button>
            ) : null}
            {canRetry ? (
              <Button
                type="button"
                size="sm"
                data-testid="hardcover-rebuild-retry"
                onClick={() => void apply()}
              >
                Retry
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="hardcover-rebuild-close"
              onClick={cancel}
            >
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function HardcoverRebuildDialog({ status }: { status: HardcoverStatus }) {
  if (!status.enabled || !status.signedIn || status.verifiedAccountId === null) return null;
  const identityKey = [
    status.enabled,
    status.signedIn,
    status.verifiedAccountId,
    status.accountId ?? "unbound",
  ].join(":");
  return <AccountRebuildDialog key={identityKey} />;
}
