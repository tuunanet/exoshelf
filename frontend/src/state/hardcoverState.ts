import { createContext, useContext } from "react";
import type { HardcoverStatus } from "@/lib/bridge";

/** The shared Hardcover status every surface and the settings pane read. */
export interface HardcoverContextValue {
  status: HardcoverStatus | null;
  hasSwitchedAccounts?: boolean;
  setStatus: (status: HardcoverStatus) => void;
  refresh: () => Promise<void>;
}

export const HardcoverContext = createContext<HardcoverContextValue | null>(null);

export function useHardcover(): HardcoverContextValue | null {
  return useContext(HardcoverContext);
}

/** Off, or on without a sign-in, hides every Hardcover surface. */
export function showsHardcoverSurfaces(status: HardcoverStatus | null): boolean {
  return status?.enabled === true && status.signedIn === true;
}
