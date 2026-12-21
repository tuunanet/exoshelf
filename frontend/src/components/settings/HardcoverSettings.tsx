import { useCallback, useRef, useState } from "react";

import {
  confirmHardcoverAccount,
  declineHardcoverAccount,
  setHardcoverEnabled,
  signInHardcover,
  signOutHardcover,
  type HardcoverStatus,
} from "@/lib/bridge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useHardcover } from "@/state/hardcoverState";

type BusyKind = "sign-in" | "other" | "prompt";

const HOLD_COPY: Record<Exclude<HardcoverStatus["writeHold"], "none">, string> = {
  different_account:
    "Paused: a different Hardcover account is signed in. The reading progress held on this device belongs to your previous account, so nothing is sent until that account signs back in. Your books and links are untouched.",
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
 * Sign in action), Sign out, the last connection error, and the account-hold
 * explanations with the one-time legacy ownership prompt. Off hides every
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

  const connectionError = error ?? status?.error ?? null;
  const hold = status?.writeHold ?? "none";
  const holdCopy = hold === "none" ? null : HOLD_COPY[hold];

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
    </div>
  );
}
