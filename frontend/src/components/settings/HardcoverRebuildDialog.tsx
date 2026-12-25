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
  hardcoverRebuildCancel,
  hardcoverRebuildPreview,
  type HardcoverRebuildBlankField,
  type HardcoverRebuildExceptionKind,
  type HardcoverRebuildItem,
  type HardcoverRebuildPreview,
  type HardcoverStatus,
} from "@/lib/bridge";

const ACTION_LABEL = {
  "add-entry": "Add missing entry",
  "fill-blank-status": "Fill blank status",
  preserve: "Preserve existing values",
  exclude: "Excluded",
};

const DESTINATION_LABEL: Record<HardcoverRebuildItem["destination"], string> = {
  missing: "Missing",
  existing: "Existing",
  "not-checked": "Not checked",
  "lookup-failed": "Lookup failed",
};

const READ_STATE_LABEL: Record<HardcoverRebuildItem["readState"], string> = {
  "not-checked": "Not checked",
  "no-read": "No read",
  "blank-position": "Blank position",
  "populated-position": "Position populated",
  "multiple-reads": "Multiple reads",
};

const EXCEPTION_LABEL: Record<HardcoverRebuildExceptionKind, string> = {
  "ambiguous-evidence": "Conflicting evidence",
  "deliberate-removal": "Possible deliberate removal",
  "lookup-failed": "Destination lookup failed",
  "source-confirmation-required": "Source confirmation needed",
  "source-unavailable": "Source unavailable",
  "invalid-evidence": "Invalid evidence",
  "pending-progress": "Pending local progress",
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
    setState({ preview: null, busy: true, error: null });
    try {
      const preview = await hardcoverRebuildPreview(
        sourceAccountId === null ? {} : { confirmedSourceAccountId: sourceAccountId },
      );
      if (requestSeq.current !== seq) {
        cancelId(preview.previewId);
        return;
      }
      latestPreviewId.current = preview.previewId;
      setState({ preview, busy: false, error: null });
    } catch (cause) {
      if (requestSeq.current !== seq) return;
      setState({
        preview: null,
        busy: false,
        error: cause instanceof Error ? cause.message : String(cause),
      });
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
  return (
    <>
      <Button
        type="button"
        variant="outline"
        data-testid="hardcover-rebuild-open"
        onClick={() => void startPreview(null)}
      >
        Preview my Hardcover rebuild
      </Button>
      <Dialog
        open={state !== null}
        onOpenChange={(open) => {
          if (!open) cancel();
        }}
      >
        <DialogContent data-testid="hardcover-rebuild-dialog" className="sm:max-w-[640px]">
          <DialogHeader>
            <DialogTitle>Preview Hardcover rebuild</DialogTitle>
            <DialogDescription>
              Review local evidence and the verified destination. This preview uses the existing
              sign-in only for read requests and does not refresh tokens or rewrite sign-in state.
              It makes no remote changes and does not alter local progress, caches, queues, pending
              automatic sync, or sync consent.
            </DialogDescription>
          </DialogHeader>

          <p
            data-testid="hardcover-rebuild-readonly"
            className="text-sm font-medium text-amber-700 dark:text-amber-400"
          >
            This preview is read-only and does not rebuild anything.
          </p>

          <div className="max-h-[60vh] overflow-y-auto pr-1">
            {state?.busy ? <p role="status">Building read-only preview…</p> : null}
            {state?.error ? (
              <p role="alert" className="text-sm text-destructive">
                {state.error}
              </p>
            ) : null}
            {preview ? (
              <div className="flex flex-col gap-4">
                <p data-testid="hardcover-rebuild-destination" className="text-sm font-medium">
                  Destination: {preview.destination.username ?? "Unknown username"} (#
                  {preview.destination.accountId})
                </p>
                <div
                  data-testid="hardcover-rebuild-totals"
                  className="grid grid-cols-2 gap-2 text-sm"
                >
                  <p>Add missing entries: {preview.totals.addEntry}</p>
                  <p>Fill blank statuses: {preview.totals.fillBlankStatus}</p>
                  <p>Preserved entries: {preview.totals.preserved}</p>
                  <p>Excluded records: {preview.totals.excluded}</p>
                  <p>Exceptions: {preview.totals.exceptions}</p>
                </div>

                <section aria-label="Books in this preview">
                  <h3 className="font-medium">Books</h3>
                  {preview.items.length === 0 ? (
                    <div
                      data-testid="hardcover-rebuild-empty"
                      className="mt-2 rounded-md border p-3 text-sm"
                      role="status"
                    >
                      <p className="font-medium">No eligible local evidence found</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Match-only books, zero-progress records, and unsupported evidence are
                        excluded from this preview.
                      </p>
                    </div>
                  ) : (
                    <ul className="mt-2 flex flex-col gap-3">
                      {preview.items.map((item) => (
                        <li
                          key={`${item.hardcoverBookId ?? "unknown"}-${item.bookUids.join("-")}`}
                          className="rounded-md border p-3 text-sm"
                        >
                          <p className="font-medium">{item.titles.join(", ") || "Untitled"}</p>
                          <p>Action: {ACTION_LABEL[item.action]}</p>
                          <p>Destination entry: {DESTINATION_LABEL[item.destination]}</p>
                          {(item.action === "add-entry" || item.action === "fill-blank-status") &&
                          item.proposedStatus ? (
                            <p>Suggested status: {item.proposedStatus}</p>
                          ) : null}
                          {item.editionId !== null ? (
                            <p>Matched edition: {item.editionId}</p>
                          ) : null}
                          <p>Read state: {READ_STATE_LABEL[item.readState]}</p>
                          {item.blankFields.length > 0 ? (
                            <p>
                              Blank fields:{" "}
                              {item.blankFields.map((field) => BLANK_FIELD_LABEL[field]).join(", ")}
                            </p>
                          ) : null}
                          {item.preservedValues.map((value) => (
                            <p key={value}>Preserved: {value}</p>
                          ))}
                          {item.evidence.map((value) => (
                            <p key={value} className="text-xs text-muted-foreground">
                              {value}
                            </p>
                          ))}
                          {item.exclusionReason ? (
                            <p className="text-xs text-muted-foreground">{item.exclusionReason}</p>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                {preview.exceptions.length > 0 ? (
                  <section aria-label="Preview exceptions">
                    <h3 className="font-medium">Exceptions</h3>
                    <ul className="mt-2 flex flex-col gap-3">
                      {preview.exceptions.map((exception, index) => (
                        <li
                          key={`${exception.kind}-${exception.hardcoverBookId ?? "unknown"}-${index}`}
                          className="rounded-md border border-amber-500/40 p-3 text-sm"
                        >
                          <p className="font-medium">{exception.titles.join(", ")}</p>
                          <p>{exception.message}</p>
                          <p className="text-xs text-muted-foreground">
                            Type: {EXCEPTION_LABEL[exception.kind]}
                          </p>
                          {exception.kind === "source-confirmation-required" &&
                          exception.sourceAccountId !== null &&
                          exception.sourceAccountId > 0 ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="mt-2"
                              disabled={state?.busy === true}
                              onClick={() => void startPreview(exception.sourceAccountId)}
                            >
                              Confirm source #{exception.sourceAccountId} for this preview
                            </Button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-xs text-muted-foreground">
                      Source confirmation applies only to this preview. It does not change automatic
                      sync consent.
                    </p>
                  </section>
                ) : null}

                <section aria-label="Preview limitations">
                  <details data-testid="hardcover-rebuild-limitations">
                    <summary className="cursor-pointer text-sm font-medium select-none">
                      Limitations and safety notes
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
