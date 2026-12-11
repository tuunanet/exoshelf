import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { getHardcoverStatus, type HardcoverStatus } from "@/lib/bridge";
import { HardcoverContext, type HardcoverContextValue } from "./hardcoverState";

/**
 * Loads the per-device Hardcover state once for the whole shell and lets the
 * settings pane publish what a switch toggle, sign-in, or sign-out returned.
 * A failed read leaves the surfaces hidden; the next mount recovers.
 */
export function HardcoverProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<HardcoverStatus | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await getHardcoverStatus());
    } catch {
      // A failed status read must not break the shell.
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const value = useMemo<HardcoverContextValue>(
    () => ({ status, setStatus, refresh }),
    [status, refresh],
  );

  return <HardcoverContext.Provider value={value}>{children}</HardcoverContext.Provider>;
}
