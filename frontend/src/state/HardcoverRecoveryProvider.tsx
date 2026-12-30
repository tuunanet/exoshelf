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

function isSettling(status: HardcoverStatus): boolean {
  return status.enabled && status.signedIn && status.verifiedAccountId === null;
}

function inSituation(status: HardcoverStatus): boolean {
  return (
    status.enabled &&
    status.signedIn &&
    status.verifiedAccountId !== null &&
    status.writeHold === "different_account"
  );
}

function pairKeyOf(status: HardcoverStatus): string {
  return `${status.accountId ?? "unbound"}->${status.verifiedAccountId}`;
}

export function HardcoverRecoveryProvider({ children }: { children: ReactNode }) {
  const hardcover = useHardcover();
  const dispatch = useAppDispatch();
  const [run, setRun] = useState<HardcoverRecoveryRunState | null>(null);
  const [autoRequested, setAutoRequested] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const seq = useRef(0);
  const items = useRef(new Map<string, HardcoverRecoveryRunState["items"][number]>());
  const firedPairs = useRef(new Set<string>());
  const baseline = useRef<{ situation: boolean; pairKey: string } | null>(null);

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
  // a different verified account is signed in) auto-opens the comparison only
  // when entered inside this session, never on the first status of a mount.
  // Each pair fires at most once per session while consent and run guards hold.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      const status = hardcover?.status;
      if (!status) {
        setAutoRequested(false);
        return;
      }
      if (isSettling(status)) return;
      const pairKey = pairKeyOf(status);
      const situation = inSituation(status);
      const previous = baseline.current;
      if (previous === null) {
        baseline.current = { situation, pairKey };
        setAutoRequested(false);
        return;
      }
      if (!loaded) return;
      baseline.current = { situation, pairKey };
      if (!situation) {
        setAutoRequested(false);
        return;
      }
      const entered = !previous.situation || previous.pairKey !== pairKey;
      const eligible = !consentMatchesPair(status) && !isRunning(run);
      if (!entered || !eligible) {
        if (!eligible) setAutoRequested(false);
        return;
      }
      if (firedPairs.current.has(pairKey)) return;
      firedPairs.current.add(pairKey);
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
