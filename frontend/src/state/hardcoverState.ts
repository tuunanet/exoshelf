import { createContext, useContext } from "react";
import type { HardcoverStatus, HardcoverSyncChoiceKind } from "@/lib/bridge";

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

export function hardcoverSyncMode(
  status: HardcoverStatus | null | undefined,
): HardcoverSyncChoiceKind | "normal" | "undecided" | "held" {
  if (!status?.enabled || !status.signedIn || status.verifiedAccountId === null) return "held";
  if (status.writeHold === "none") return "normal";
  if (status.writeHold !== "different_account") return "held";
  return status.syncChoice?.accountId === status.verifiedAccountId
    ? status.syncChoice.choice
    : "undecided";
}
