import { createContext, useContext } from "react";
import type { HardcoverRecoveryRunState } from "@/lib/bridge";

/** The hands-off recovery run as the renderer sees it (exoshelf-8sfi.6.3). */
export interface HardcoverRecoveryContextValue {
  run: HardcoverRecoveryRunState | null;
  running: boolean;
  /** The auto-trigger fired for the live account pair; consumed by the dialog. */
  autoRequested: boolean;
  clearAutoRequest(): void;
  approve(hardcoverBookId: number): Promise<void>;
  retry(hardcoverBookId?: number): Promise<void>;
  grant(): Promise<void>;
  revoke(): Promise<void>;
}

export const HardcoverRecoveryContext = createContext<HardcoverRecoveryContextValue | null>(null);

export function useHardcoverRecovery(): HardcoverRecoveryContextValue | null {
  return useContext(HardcoverRecoveryContext);
}
