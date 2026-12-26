import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getHardcoverStatus, onHardcoverSettingsChanged, type HardcoverStatus } from "@/lib/bridge";
import { HardcoverContext, type HardcoverContextValue } from "./hardcoverState";

const SWITCHED_ACCOUNTS = "exoshelf.hardcover.hasSwitchedAccounts";

function rememberedSwitch(): boolean {
  try {
    return localStorage.getItem(SWITCHED_ACCOUNTS) === "true";
  } catch {
    return false;
  }
}

/** Shares current per-device state and follows changes detected in main. */
export function HardcoverProvider({ children }: { children: ReactNode }) {
  const [status, saveStatus] = useState<HardcoverStatus | null>(null);
  const [hasSwitchedAccounts, setHasSwitchedAccounts] = useState(rememberedSwitch);
  const requestSeq = useRef(0);

  const setStatus = useCallback((next: HardcoverStatus | null) => {
    saveStatus(next);
    if (!next?.enabled || !next.signedIn || next.verifiedAccountId === null) return;
    if (
      next.writeHold === "different_account" ||
      (next.syncChoice !== null && next.syncChoice.accountId !== next.verifiedAccountId)
    ) {
      setHasSwitchedAccounts(true);
    }
  }, []);

  useEffect(() => {
    if (!hasSwitchedAccounts) return;
    try {
      localStorage.setItem(SWITCHED_ACCOUNTS, "true");
    } catch {
      // Keep the switch in memory when storage is unavailable.
    }
  }, [hasSwitchedAccounts]);

  const refresh = useCallback(
    async (invalidate = false) => {
      const seq = ++requestSeq.current;
      try {
        const next = await getHardcoverStatus();
        if (requestSeq.current === seq) setStatus(next);
      } catch {
        if (invalidate && requestSeq.current === seq) setStatus(null);
      }
    },
    [setStatus],
  );

  const updateStatus = useCallback(
    (next: HardcoverStatus) => {
      requestSeq.current += 1;
      setStatus(next);
    },
    [setStatus],
  );

  /* oxlint-disable react/set-state-in-effect -- status writes follow awaited reads */
  useEffect(() => {
    void refresh();
    const unlisten = onHardcoverSettingsChanged(() => void refresh(true));
    return () => {
      requestSeq.current += 1;
      unlisten();
    };
  }, [refresh]);
  /* oxlint-enable react/set-state-in-effect */

  const value = useMemo<HardcoverContextValue>(
    () => ({ status, hasSwitchedAccounts, setStatus: updateStatus, refresh }),
    [status, hasSwitchedAccounts, refresh, updateStatus],
  );

  return <HardcoverContext.Provider value={value}>{children}</HardcoverContext.Provider>;
}
