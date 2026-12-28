import type {
  HardcoverRecoveryConsent,
  HardcoverStatus,
} from "../../electron/shared/hardcoverStatus";
import type {
  HardcoverRebuildApplyRequest,
  HardcoverRebuildApplyResult,
  HardcoverRebuildCancelRequest,
  HardcoverRebuildCancelResult,
  HardcoverRebuildPreview,
  HardcoverRebuildPreviewRequest,
} from "../../electron/shared/hardcoverRebuild";

/**
 * Minimal ambient typing for the renderer's preload bridge, as visible to
 * the E2E specs (`window.exoshelf.invoke` — annotations/progress suites use
 * it for database-level setup). The full contract lives in
 * frontend/src/lib/bridge.ts; only what the specs call is declared here.
 */
declare global {
  interface Window {
    exoshelf?: {
      invoke: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
      hardcoverSignOut: () => Promise<unknown>;
      hardcoverRebuildPreview: (
        request: HardcoverRebuildPreviewRequest,
      ) => Promise<HardcoverRebuildPreview>;
      hardcoverRebuildCancel: (
        request: HardcoverRebuildCancelRequest,
      ) => Promise<HardcoverRebuildCancelResult>;
      hardcoverRebuildApply: (
        request: HardcoverRebuildApplyRequest,
      ) => Promise<HardcoverRebuildApplyResult>;
      hardcoverRecoveryConsent: () => Promise<HardcoverRecoveryConsent | null>;
      hardcoverRecoveryConsentGrant: () => Promise<HardcoverStatus>;
      hardcoverRecoveryConsentRevoke: () => Promise<HardcoverStatus>;
    };
  }
}

export {};
