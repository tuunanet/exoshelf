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
  type HardcoverRebuildPreview,
  type HardcoverStatus,
} from "@/lib/bridge";
import { useHardcoverRecovery } from "@/state/hardcoverRecoveryState";
import { HardcoverRebuildComparison, ApplyResults } from "./HardcoverRebuildComparison";
import { HardcoverRecoveryRunView } from "./HardcoverRecoveryRunView";

type DialogView = "comparison" | "run";

interface DialogState {
  preview: HardcoverRebuildPreview | null;
  busy: boolean;
  error: string | null;
  applying: boolean;
  result: HardcoverRebuildApplyResult | null;
}

const BLANK_STATE: DialogState = {
  preview: null,
  busy: false,
  error: null,
  applying: false,
  result: null,
};

function cancelId(previewId: string | null): void {
  if (previewId === null) return;
  void hardcoverRebuildCancel({ previewId }).catch(() => undefined);
}

function AccountRebuildDialog({
  openRunSignal,
  onRunSignalConsumed,
}: {
  openRunSignal: number;
  onRunSignalConsumed(): void;
}) {
  const recovery = useHardcoverRecovery();
  const run = recovery?.run ?? null;
  const runActive = recovery?.running === true;
  const [state, setState] = useState<DialogState | null>(null);
  const [view, setView] = useState<DialogView>("comparison");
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

  const open = (nextView: DialogView) => {
    setView(nextView);
    if (state !== null) return;
    setState({ ...BLANK_STATE });
    if (nextView === "comparison") void startPreview(null);
  };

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

  useEffect(() => {
    if (openRunSignal > 0) {
      onRunSignalConsumed();
      open("run");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRunSignal]);

  useEffect(() => {
    if (recovery?.autoRequested === true && !runActive) {
      recovery.clearAutoRequest();
      open("comparison");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recovery?.autoRequested, runActive]);

  const preview = state?.preview ?? null;
  const canApply =
    preview !== null &&
    state !== null &&
    !state.applying &&
    state.result === null &&
    preview.totals.addEntry + preview.totals.fillBlankStatus + preview.totals.positions > 0;
  const canRetry =
    preview !== null && state !== null && !state.applying && state.result?.retryAvailable === true;
  const canRetryRun = view === "run" && run !== null && (run.totals?.failed ?? 0) > 0;
  const showRun = view === "run" && run !== null;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        data-testid="hardcover-rebuild-open"
        disabled={runActive}
        onClick={() => open("comparison")}
      >
        Compare with Hardcover
      </Button>
      {run !== null ? (
        <Button
          type="button"
          variant="outline"
          data-testid="hardcover-recovery-open"
          onClick={() => open("run")}
        >
          View recovery
        </Button>
      ) : null}
      <Dialog
        open={state !== null}
        onOpenChange={(next) => {
          if (!next) cancel();
        }}
      >
        <DialogContent data-testid="hardcover-rebuild-dialog" className="sm:max-w-[640px]">
          <DialogHeader>
            <DialogTitle>{showRun ? "Hardcover recovery" : "Hardcover comparison"}</DialogTitle>
            <DialogDescription>
              {showRun
                ? "Recovery applies the safe changes without asking about each book."
                : "This comparison won’t change either library."}
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-[60vh] overflow-y-auto pr-1">
            {state?.busy && !showRun ? <p role="status">Comparing books…</p> : null}
            {state?.applying ? <p role="status">Applying the approved changes…</p> : null}
            {state?.error ? (
              <p role="alert" className="text-sm text-destructive">
                {state.error}
              </p>
            ) : null}
            {showRun && run !== null ? (
              <HardcoverRecoveryRunView
                run={run}
                onApprove={(bookId) => void recovery?.approve(bookId)}
                onCheck={(bookId) => void recovery?.retry(bookId)}
              />
            ) : null}
            {preview && !showRun ? (
              state?.result ? (
                <ApplyResults result={state.result} />
              ) : (
                <HardcoverRebuildComparison
                  preview={preview}
                  busy={state?.busy === true}
                  onConfirmSource={(sourceAccountId) => void startPreview(sourceAccountId)}
                />
              )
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
            {canRetryRun ? (
              <Button
                type="button"
                size="sm"
                data-testid="hardcover-recovery-retry"
                onClick={() => void recovery?.retry()}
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

export function HardcoverRebuildDialog({
  status,
  openRunSignal = 0,
  onRunSignalConsumed = () => undefined,
}: {
  status: HardcoverStatus;
  openRunSignal?: number;
  onRunSignalConsumed?(): void;
}) {
  if (!status.enabled || !status.signedIn || status.verifiedAccountId === null) return null;
  return (
    <AccountRebuildDialog
      key={[status.accountId ?? "unbound", status.verifiedAccountId].join(":")}
      openRunSignal={openRunSignal}
      onRunSignalConsumed={onRunSignalConsumed}
    />
  );
}
