import { useCallback, useRef, useState } from "react";

import {
  confirmHardcoverAccount,
  declineHardcoverAccount,
  setHardcoverEnabled,
  setHardcoverSyncChoice,
  signInHardcover,
  signOutHardcover,
  type HardcoverStatus,
  type HardcoverSyncChoiceKind,
} from "@/lib/bridge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useHardcover } from "@/state/hardcoverState";
import { consentMatchesPair, useHardcoverRecovery } from "@/state/hardcoverRecoveryState";
import { HardcoverRebuildDialog } from "@/components/settings/HardcoverRebuildDialog";

type BusyKind = "sign-in" | "other" | "prompt" | "choice";

function ComparisonSettings({ status }: { status: HardcoverStatus }) {
  const switched = useHardcover()?.hasSwitchedAccounts;
  const recovery = useHardcoverRecovery();
  const [openRunSignal, setOpenRunSignal] = useState(0);
  const [busy, setBusy] = useState<"start" | "revoke" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const recover = async () => {
    setBusy("start");
    setError(null);
    try {
      await recovery?.grant();
      setOpenRunSignal((signal) => signal + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const revoke = async () => {
    setBusy("revoke");
    setError(null);
    try {
      await recovery?.revoke();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const comparison = (
    <>
      <h3 className="text-sm font-medium">Missing books on Hardcover?</h3>
      <p className="mt-1 mb-3 text-xs text-muted-foreground">
        Check which books you’ve started or finished on this device are missing from your Hardcover
        library.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <HardcoverRebuildDialog
          status={status}
          openRunSignal={openRunSignal}
          onRunSignalConsumed={() => setOpenRunSignal(0)}
        />
        <Button
          type="button"
          variant="outline"
          data-testid="hardcover-recovery-start"
          disabled={busy !== null || recovery?.running === true}
          onClick={() => void recover()}
        >
          {busy === "start" ? "Working…" : "Recover this library"}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {status.recoveryConsent !== null ? (
        <div data-testid="hardcover-recovery-consent" className="mt-3 border-t pt-3">
          <p className="text-xs text-muted-foreground">
            {consentMatchesPair(status)
              ? "Hands-off recovery for this account pair is allowed. Revoking stops a running recovery and stops it from applying anything further."
              : `Recovery consent is saved for a different account pair (#${status.recoveryConsent.deviceAccountId} → #${status.recoveryConsent.targetAccountId}). It is not active for this account.`}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2"
            data-testid="hardcover-recovery-revoke"
            disabled={busy !== null}
            onClick={() => void revoke()}
          >
            {busy === "revoke" ? "Working…" : "Revoke recovery consent"}
          </Button>
        </div>
      ) : null}
    </>
  );
  return switched ? (
    <section className="rounded-lg border p-4">{comparison}</section>
  ) : (
    <details className="rounded-lg border p-4">
      <summary className="cursor-pointer text-sm font-medium">Advanced</summary>
      <div className="mt-3">{comparison}</div>
    </details>
  );
}

const HOLD_COPY: Record<
  Exclude<HardcoverStatus["writeHold"], "none" | "different_account">,
  string
> = {
  unverified:
    "Paused: ExoShelf could not verify which Hardcover account is signed in, so nothing is sent. Check your connection, or sign in again.",
  legacy_pending:
    "This device holds reading progress and cached activity from an earlier Hardcover sign-in, but no recorded account.",
  legacy_declined:
    "Held: progress from an earlier Hardcover sign-in stays on this device and is never sent automatically.",
  unbound:
    "This account is not linked to this device's held Hardcover progress yet. Sign in once more to link it.",
};

/**
 * Settings > Hardcover. One per-device switch, the signed-in account (or a
 * Sign in action), Sign out, the last connection error, the account-hold
 * explanations, the one-time legacy ownership prompt, and the explicit sync
 * decision a different verified account asks for (exoshelf-8sfi.2): future-
 * only sync or an intentional pause, never a silent default. Off hides every
 * Hardcover surface and stops the adapter; it keeps the sign-in and the
 * matched books. See CONTEXT.md ("Hardcover switch", "Sign out").
 */
export function HardcoverSettings() {
  const hardcover = useHardcover();
  const status = hardcover?.status ?? null;
  const setStatus = hardcover?.setStatus;
  const refresh = hardcover?.refresh;
  const [busy, setBusy] = useState<BusyKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestSeq = useRef(0);

  const run = useCallback(
    async (
      task: () => Promise<HardcoverStatus>,
      onError?: () => Promise<void>,
      kind: BusyKind = "other",
    ) => {
      const seq = ++requestSeq.current;
      setBusy(kind);
      setError(null);
      try {
        const next = await task();
        if (requestSeq.current === seq) setStatus?.(next);
      } catch (cause) {
        if (requestSeq.current !== seq) return;
        setError(cause instanceof Error ? cause.message : String(cause));
        if (onError) await onError();
      } finally {
        if (requestSeq.current === seq) setBusy(null);
      }
    },
    [setStatus],
  );

  const setEnabled = useCallback(
    (enabled: boolean) => void run(() => setHardcoverEnabled(enabled)),
    [run],
  );

  const signIn = useCallback(() => void run(signInHardcover, refresh, "sign-in"), [run, refresh]);

  const signOut = useCallback(() => void run(signOutHardcover), [run]);

  const confirmOwnership = useCallback(
    () => void run(confirmHardcoverAccount, undefined, "prompt"),
    [run],
  );

  const declineOwnership = useCallback(
    () => void run(declineHardcoverAccount, undefined, "prompt"),
    [run],
  );

  const chooseSync = useCallback(
    (choice: HardcoverSyncChoiceKind) =>
      void run(() => setHardcoverSyncChoice(choice), undefined, "choice"),
    [run],
  );

  const connectionError = error ?? status?.error ?? null;
  const hold = status?.writeHold ?? "none";
  const holdCopy = hold === "none" || hold === "different_account" ? null : HOLD_COPY[hold];
  const record = status?.syncChoice ?? null;
  const choiceOwnsAccount =
    hold === "different_account" &&
    record !== null &&
    status !== null &&
    record.accountId === status.verifiedAccountId;
  const futureOnly = choiceOwnsAccount && record?.choice === "future_only";
  const pausedByChoice = choiceOwnsAccount && record?.choice === "paused";
  const destinationId = `#${status?.verifiedAccountId ?? "?"}`;
  const destination = status?.username
    ? `${status.username} (${destinationId})`
    : `account ${destinationId}`;
  const choiceHeadline = futureOnly
    ? "Future-only sync is on."
    : pausedByChoice
      ? "Syncing is paused — your choice."
      : "Automatic syncing is paused until you choose.";
  const choiceDetail = futureOnly
    ? "New reading progress and finishes sync to this account. The progress held for your previous account is never sent."
    : pausedByChoice
      ? "Nothing is sent until you change this. The progress held for your previous account is never sent."
      : "Reading progress on this device can sync here, or stay paused. Pick one: sync future reading only, or keep syncing paused. Earlier progress is never sent either way.";

  return (
    <div data-testid="hardcover-settings" className="mt-6 flex flex-col gap-6">
      <section className="rounded-lg border p-4">
        <label className="flex items-start gap-2">
          <Checkbox
            data-testid="hardcover-enabled"
            checked={status?.enabled ?? false}
            disabled={busy !== null || status === null}
            onCheckedChange={(checked) => setEnabled(checked === true)}
          />
          <span className="min-w-0">
            <span className="block text-sm font-medium">Enable Hardcover</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              Off hides every Hardcover feature on this device and stops all requests to Hardcover.
              Your sign-in and matched books stay, so turning it back on is instant.
            </span>
          </span>
        </label>
      </section>

      {status?.enabled ? (
        <section className="rounded-lg border p-4">
          {status.signedIn ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  Signed in as{" "}
                  <span data-testid="hardcover-username">{status.username ?? "your account"}</span>
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Signing out forgets the token and this account's cached data on this device. Your
                  matched books stay.
                </p>
              </div>
              <Button
                data-testid="hardcover-sign-out"
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={signOut}
              >
                Sign out
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium">Not signed in</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {busy === "sign-in"
                    ? "Waiting for you to finish in your browser. If the tab closed or you finished setting up Hardcover there, restart sign-in."
                    : "Sign in through your browser to read and update your Hardcover data. ExoShelf asks only for catalog, library, and your own account."}
                </p>
              </div>
              <Button
                data-testid="hardcover-sign-in"
                size="sm"
                disabled={busy === "other"}
                onClick={signIn}
              >
                {busy === "sign-in" ? "Restart sign-in" : "Sign in"}
              </Button>
            </div>
          )}
        </section>
      ) : null}

      {status?.enabled && status.signedIn && hold === "different_account" ? (
        <section
          data-testid="hardcover-sync-choice"
          className={
            futureOnly
              ? "rounded-lg border p-4"
              : "rounded-lg border border-amber-500/40 bg-amber-500/10 p-4"
          }
        >
          <p data-testid="hardcover-sync-state" className="text-sm font-medium">
            {choiceHeadline}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Verified destination:{" "}
            <span data-testid="hardcover-sync-destination" className="font-medium text-foreground">
              {destination}
            </span>
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{choiceDetail}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              data-testid="hardcover-sync-future"
              size="sm"
              aria-pressed={futureOnly}
              disabled={busy !== null}
              onClick={() => chooseSync("future_only")}
            >
              {busy === "choice" ? "Working…" : "Sync future reading only"}
            </Button>
            <Button
              data-testid="hardcover-sync-pause"
              size="sm"
              variant="outline"
              aria-pressed={pausedByChoice}
              disabled={busy !== null}
              onClick={() => chooseSync("paused")}
            >
              {busy === "choice" ? "Working…" : "Keep syncing paused"}
            </Button>
          </div>
        </section>
      ) : null}

      {status?.signedIn && hold === "legacy_pending" ? (
        <section
          data-testid="hardcover-legacy-prompt"
          className="rounded-lg border p-4"
          role="dialog"
          aria-label="Held progress ownership"
        >
          <p className="text-sm font-medium">{holdCopy}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Should ExoShelf send that held work to{" "}
            <span className="font-medium">{status.username ?? "the signed-in account"}</span>? If it
            belongs to a different account, keep it paused — it is never sent or deleted either way.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              data-testid="hardcover-legacy-confirm"
              size="sm"
              disabled={busy !== null}
              onClick={confirmOwnership}
            >
              {busy === "prompt" ? "Working…" : "Yes, it's mine"}
            </Button>
            <Button
              data-testid="hardcover-legacy-decline"
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={declineOwnership}
            >
              Keep it paused
            </Button>
          </div>
        </section>
      ) : null}

      {status?.signedIn && hold !== "none" && hold !== "legacy_pending" && holdCopy ? (
        <p
          data-testid="hardcover-hold"
          role="alert"
          className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-400"
        >
          {holdCopy}
        </p>
      ) : null}

      {connectionError ? (
        <p
          data-testid="hardcover-error"
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
        >
          {connectionError}
        </p>
      ) : null}

      {status?.enabled && status.signedIn && status.verifiedAccountId !== null ? (
        <ComparisonSettings key={status.verifiedAccountId} status={status} />
      ) : null}
    </div>
  );
}
