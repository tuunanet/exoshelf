import { useState } from "react";

import { Button } from "@/components/ui/button";
import type { HardcoverRecoveryRunState } from "@/lib/bridge";
import { HardcoverBookRow } from "./HardcoverBookRow";
import { canConfirmSource, EXCEPTION_LABEL } from "./hardcoverRebuildLabels";

const PHASE_LABEL: Record<HardcoverRecoveryRunState["phase"], string> = {
  comparing: "Comparing with Hardcover…",
  applying: "Applying changes",
  retrying: "Retrying the books that failed",
  done: "Recovery finished",
  stopped: "Recovery stopped",
};

const STATE_LABEL: Record<HardcoverRecoveryRunState["items"][number]["state"], string> = {
  pending: "Waiting",
  active: "Working",
  done: "Done",
  skipped: "Skipped",
  failed: "Failed",
};

function AttentionRow({
  issue,
  onApprove,
  onCheck,
  onConfirmSource,
}: {
  issue: HardcoverRecoveryRunState["attention"][number];
  onApprove(bookId: number): void;
  onCheck(bookId: number): void;
  onConfirmSource(sourceAccountId: number): void;
}) {
  return (
    <HardcoverBookRow as="li" titles={issue.titles} className="border-amber-500/40">
      <p>{issue.message}</p>
      <p className="text-xs text-muted-foreground">{EXCEPTION_LABEL[issue.kind]}</p>
      {issue.addable && issue.hardcoverBookId !== null ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-2"
          data-testid="hardcover-recovery-approve"
          onClick={() => {
            if (issue.hardcoverBookId !== null) onApprove(issue.hardcoverBookId);
          }}
        >
          Add anyway
        </Button>
      ) : null}
      {canConfirmSource(issue) ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-2"
          data-testid="hardcover-recovery-confirm-source"
          onClick={() => {
            if (issue.sourceAccountId !== null) onConfirmSource(issue.sourceAccountId);
          }}
        >
          Compare using statuses from account #{issue.sourceAccountId}
        </Button>
      ) : null}
      {issue.checkable && issue.hardcoverBookId !== null ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-2"
          data-testid="hardcover-recovery-check"
          onClick={() => {
            if (issue.hardcoverBookId !== null) onCheck(issue.hardcoverBookId);
          }}
        >
          Check again
        </Button>
      ) : null}
    </HardcoverBookRow>
  );
}

export function HardcoverRecoveryRunView({
  run,
  onApprove,
  onCheck,
  onConfirmSource,
}: {
  run: HardcoverRecoveryRunState;
  onApprove(bookId: number): void;
  onCheck(bookId: number): void;
  onConfirmSource(sourceAccountId: number): void;
}) {
  const outstanding = run.items.filter(
    (row) => row.state === "pending" || row.state === "active" || row.state === "failed",
  );
  const finished = run.items.filter((row) => row.state === "done");
  const [doneOpen, setDoneOpen] = useState(false);
  return (
    <div data-testid="hardcover-recovery-view" className="flex flex-col gap-4">
      <p data-testid="hardcover-recovery-phase" className="text-sm font-medium" role="status">
        {PHASE_LABEL[run.phase]}
      </p>
      {run.stopped !== null ? (
        <p
          data-testid="hardcover-recovery-stopped"
          role="alert"
          className="text-sm text-destructive"
        >
          {run.stopped}
        </p>
      ) : null}
      {run.totals !== null ? (
        <div data-testid="hardcover-recovery-progress" className="flex flex-wrap gap-x-3 text-sm">
          <p>Done: {run.totals.completed}</p>
          <p>Skipped: {run.totals.skipped}</p>
          <p>Failed: {run.totals.failed}</p>
          {run.totals.retryAfterMs !== null ? (
            <p className="text-xs text-muted-foreground">
              Retry after {Math.round(run.totals.retryAfterMs / 1000)}s
            </p>
          ) : null}
        </div>
      ) : null}

      {outstanding.map((row) => (
        <HardcoverBookRow key={row.key} titles={row.titles}>
          <p>
            {STATE_LABEL[row.state]}
            {row.reason ? `: ${row.reason}` : ""}
          </p>
          {row.state === "failed" ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-2"
              data-testid="hardcover-recovery-retry-item"
              onClick={() => row.hardcoverBookId !== null && onCheck(row.hardcoverBookId)}
            >
              Retry this book
            </Button>
          ) : null}
        </HardcoverBookRow>
      ))}

      {finished.length > 0 ? (
        <details
          data-testid="hardcover-recovery-done"
          className="rounded-md border p-3 text-sm"
          open={doneOpen}
          onToggle={(event) => setDoneOpen(event.currentTarget.open)}
        >
          <summary className="cursor-pointer font-medium select-none">
            {finished.length} {finished.length === 1 ? "change" : "changes"} applied
          </summary>
          {doneOpen ? (
            <ul className="mt-2 flex flex-col gap-2">
              {finished.map((row) => (
                <li key={row.key}>
                  {row.titles.join(", ") || "Untitled"}
                  {row.reason ? (
                    <span className="text-muted-foreground"> — {row.reason}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </details>
      ) : null}

      {run.attention.length > 0 ? (
        <section aria-label="Books waiting for a decision">
          <h3 className="font-medium">Waiting for your decision</h3>
          <ul className="mt-2 flex flex-col gap-3">
            {run.attention.map((issue, index) => (
              <AttentionRow
                key={`${issue.kind}-${issue.hardcoverBookId ?? "unknown"}-${index}`}
                issue={issue}
                onApprove={onApprove}
                onCheck={onCheck}
                onConfirmSource={onConfirmSource}
              />
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
