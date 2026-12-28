import { createContext, useContext } from "react";
import type { HardcoverRecoveryRunState, HardcoverStatus } from "@/lib/bridge";

export function consentMatchesPair(status: HardcoverStatus): boolean {
  const consent = status.recoveryConsent;
  return (
    consent !== null &&
    consent.deviceAccountId === status.accountId &&
    consent.targetAccountId === status.verifiedAccountId
  );
}

/** The hands-off recovery run as the renderer sees it (exoshelf-8sfi.6.3). */
export interface HardcoverRecoveryContextValue {
  run: HardcoverRecoveryRunState | null;
  running: boolean;
  /** The auto-trigger fired for the live account pair; consumed by the dialog. */
  autoRequested: boolean;
  clearAutoRequest(): void;
  approve(hardcoverBookId: number): Promise<void>;
  retry(hardcoverBookId?: number): Promise<void>;
  confirmSource(sourceAccountId: number): Promise<void>;
  grant(): Promise<void>;
  revoke(): Promise<void>;
}

export const HardcoverRecoveryContext = createContext<HardcoverRecoveryContextValue | null>(null);

export function useHardcoverRecovery(): HardcoverRecoveryContextValue | null {
  return useContext(HardcoverRecoveryContext);
}
