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
import { consentMatchesPair, useHardcoverRecovery } from "@/state/hardcoverRecoveryState";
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
  status,
  openRunSignal,
  onRunSignalConsumed,
}: {
  status: HardcoverStatus;
  openRunSignal: number;
  onRunSignalConsumed(): void;
}) {
  const recovery = useHardcoverRecovery();
  const run = recovery?.run ?? null;
  const runActive = recovery?.running === true;
  const [state, setState] = useState<DialogState | null>(null);
  const [view, setView] = useState<DialogView>("comparison");
  const [consentAsk, setConsentAsk] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);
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

  const open = (nextView: DialogView, askConsent = false) => {
    setView(nextView);
    setConsentAsk(askConsent);
    setConsentError(null);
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
    setConsentAsk(false);
    setConsentError(null);
    setState(null);
  };

  const consent = async () => {
    if (recovery === null) return;
    setConsentBusy(true);
    setConsentError(null);
    try {
      await recovery.grant();
      setConsentAsk(false);
      setView("run");
    } catch (cause) {
      setConsentError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setConsentBusy(false);
    }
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
      open("comparison", true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recovery?.autoRequested, runActive]);

  const preview = state?.preview ?? null;
  const showRun = view === "run";
  const showConsentAsk =
    !showRun &&
    consentAsk &&
    status.writeHold === "different_account" &&
    !consentMatchesPair(status);
  const canApply =
    preview !== null &&
    state !== null &&
    !showConsentAsk &&
    !state.applying &&
    state.result === null &&
    preview.totals.addEntry + preview.totals.fillBlankStatus + preview.totals.positions > 0;
  const canRetry =
    preview !== null && state !== null && !state.applying && state.result?.retryAvailable === true;
  const canRetryRun = view === "run" && run !== null && (run.totals?.failed ?? 0) > 0;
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
            {showConsentAsk ? (
              <section
                data-testid="hardcover-recovery-consent-ask"
                className="mb-4 rounded-md border border-amber-500/40 p-3 text-sm"
              >
                <p className="font-medium">Recover this library to the new account?</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  ExoShelf adds the missing entries, restores statuses and fills date-free positions
                  hands-off. You can revoke recovery consent in Settings.
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Recovering your library won’t change your automatic sync settings.
                </p>
                <Button
                  type="button"
                  size="sm"
                  className="mt-2"
                  data-testid="hardcover-recovery-consent-grant"
                  disabled={consentBusy}
                  onClick={() => void consent()}
                >
                  {consentBusy ? "Working…" : "Recover this library"}
                </Button>
                {consentError ? (
                  <p role="alert" className="mt-2 text-sm text-destructive">
                    {consentError}
                  </p>
                ) : null}
              </section>
            ) : null}
            {showRun ? (
              run !== null ? (
                <HardcoverRecoveryRunView
                  run={run}
                  onApprove={(bookId) => void recovery?.approve(bookId)}
                  onCheck={(bookId) => void recovery?.retry(bookId)}
                  onConfirmSource={(sourceAccountId) =>
                    void recovery?.confirmSource(sourceAccountId)
                  }
                />
              ) : (
                <p role="status">Starting recovery…</p>
              )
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
              {showConsentAsk && !consentBusy ? "Not now" : "Close"}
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
      status={status}
      openRunSignal={openRunSignal}
      onRunSignalConsumed={onRunSignalConsumed}
    />
  );
}
