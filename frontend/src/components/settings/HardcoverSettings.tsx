import { useCallback, useRef, useState } from "react";

import {
  setHardcoverEnabled,
  signInHardcover,
  signOutHardcover,
  type HardcoverStatus,
} from "@/lib/bridge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useHardcover } from "@/state/hardcoverState";

type BusyKind = "sign-in" | "other";

/**
 * Settings > Hardcover. One per-device switch, the signed-in account (or a
 * Sign in action), Sign out, and the last connection error. Off hides every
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

  const connectionError = error ?? status?.error ?? null;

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
