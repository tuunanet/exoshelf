import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import {
  approveHardcoverRecoveryBook,
  confirmHardcoverRecoverySource,
  grantHardcoverRecoveryConsent,
  onHardcoverRecoveryRun,
  readHardcoverRecoveryRun,
  retryHardcoverRecovery,
  revokeHardcoverRecoveryConsent,
  type HardcoverRecoveryRunState,
  type HardcoverStatus,
} from "@/lib/bridge";
import { isRecoveryRunActive } from "../../../electron/shared/hardcoverRecoveryRun";
import { useHardcover } from "@/state/hardcoverState";
import { useAppDispatch } from "@/state/appState";
import {
  consentMatchesPair,
  HardcoverRecoveryContext,
  type HardcoverRecoveryContextValue,
} from "@/state/hardcoverRecoveryState";

function isRunning(run: HardcoverRecoveryRunState | null): boolean {
  return isRecoveryRunActive(run);
}

export function HardcoverRecoveryProvider({ children }: { children: ReactNode }) {
  const hardcover = useHardcover();
  const dispatch = useAppDispatch();
  const [run, setRun] = useState<HardcoverRecoveryRunState | null>(null);
  const [autoRequested, setAutoRequested] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const seq = useRef(0);
  const items = useRef(new Map<string, HardcoverRecoveryRunState["items"][number]>());
  const firedPair = useRef<string | null>(null);

  const adopt = useCallback((snapshot: HardcoverRecoveryRunState) => {
    if (snapshot.seq < seq.current) return;
    seq.current = snapshot.seq;
    items.current = new Map(snapshot.items.map((item) => [item.key, item]));
    setRun(snapshot);
  }, []);

  const merge = useCallback((update: HardcoverRecoveryRunState) => {
    if (update.seq <= seq.current) return;
    seq.current = update.seq;
    for (const item of update.items) items.current.set(item.key, item);
    setRun({ ...update, items: [...items.current.values()] });
  }, []);

  /* oxlint-disable react/set-state-in-effect -- the snapshot read seeds state once */
  useEffect(() => {
    let live = true;
    void readHardcoverRecoveryRun()
      .then((snapshot) => {
        if (live && snapshot !== null) adopt(snapshot);
      })
      .catch(() => undefined)
      .finally(() => {
        if (live) setLoaded(true);
      });
    const unlisten = onHardcoverRecoveryRun((update) => merge(update));
    return () => {
      live = false;
      unlisten();
    };
  }, [adopt, merge]);
  /* oxlint-enable react/set-state-in-effect */

  // The two-account situation (device holds work bound to a previous account,
  // a different verified account is signed in) runs the comparison once per
  // pair per session and lands the reader in Settings. A live consent record
  // or a live run means recovery already handled this pair.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      const status = hardcover?.status;
      const pairKey = status ? `${status.accountId ?? "unbound"}->${status.verifiedAccountId}` : "";
      const situation =
        status !== undefined &&
        status !== null &&
        status.enabled &&
        status.signedIn &&
        status.verifiedAccountId !== null &&
        status.writeHold === "different_account" &&
        !consentMatchesPair(status) &&
        !isRunning(run);
      if (!situation) {
        firedPair.current = null;
        setAutoRequested(false);
        return;
      }
      if (!loaded || firedPair.current === pairKey || pairKey === "") return;
      firedPair.current = pairKey;
      setAutoRequested(true);
      dispatch({ type: "open-settings", section: "accounts" });
    })();
    return () => {
      cancelled = true;
    };
  }, [dispatch, hardcover, loaded, run]);

  const approve = useCallback(
    async (hardcoverBookId: number) => {
      const next = await approveHardcoverRecoveryBook(hardcoverBookId);
      if (next !== null) adopt(next);
    },
    [adopt],
  );

  const retry = useCallback(
    async (hardcoverBookId?: number) => {
      const next = await retryHardcoverRecovery(hardcoverBookId);
      if (next !== null) adopt(next);
    },
    [adopt],
  );

  const confirmSource = useCallback(
    async (sourceAccountId: number) => {
      const next = await confirmHardcoverRecoverySource(sourceAccountId);
      if (next !== null) adopt(next);
    },
    [adopt],
  );

  const adoptStatus = useCallback(
    (next: HardcoverStatus) => {
      hardcover?.setStatus(next);
    },
    [hardcover],
  );

  const grant = useCallback(async () => {
    adoptStatus(await grantHardcoverRecoveryConsent());
    const snapshot = await readHardcoverRecoveryRun().catch(() => null);
    if (snapshot !== null) adopt(snapshot);
  }, [adopt, adoptStatus]);

  const revoke = useCallback(async () => {
    adoptStatus(await revokeHardcoverRecoveryConsent());
  }, [adoptStatus]);

  const value = useMemo<HardcoverRecoveryContextValue>(
    () => ({
      run,
      running: isRunning(run),
      autoRequested,
      clearAutoRequest: () => setAutoRequested(false),
      approve,
      retry,
      confirmSource,
      grant,
      revoke,
    }),
    [run, autoRequested, approve, retry, confirmSource, grant, revoke],
  );

  return (
    <HardcoverRecoveryContext.Provider value={value}>{children}</HardcoverRecoveryContext.Provider>
  );
}
