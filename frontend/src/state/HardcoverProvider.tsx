import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getHardcoverStatus, onHardcoverSettingsChanged, type HardcoverStatus } from "@/lib/bridge";
import { HardcoverContext, type HardcoverContextValue } from "./hardcoverState";

/** Shares current per-device state and follows changes detected in main. */
export function HardcoverProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<HardcoverStatus | null>(null);
  const requestSeq = useRef(0);

  const refresh = useCallback(async (invalidate = false) => {
    const seq = ++requestSeq.current;
    try {
      const next = await getHardcoverStatus();
      if (requestSeq.current === seq) setStatus(next);
    } catch {
      if (invalidate && requestSeq.current === seq) setStatus(null);
    }
  }, []);

  const updateStatus = useCallback((next: HardcoverStatus) => {
    requestSeq.current += 1;
    setStatus(next);
  }, []);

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
    () => ({ status, setStatus: updateStatus, refresh }),
    [status, refresh, updateStatus],
  );

  return <HardcoverContext.Provider value={value}>{children}</HardcoverContext.Provider>;
}
