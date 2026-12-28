import {
  isHardcoverRecoveryBookRequest,
  isHardcoverRecoveryRetryRequest,
  isHardcoverRecoverySourceRequest,
  type HardcoverRecoveryBookRequest,
  type HardcoverRecoveryRetryRequest,
  type HardcoverRecoveryRunState,
  type HardcoverRecoverySourceRequest,
} from "../shared/hardcoverRecoveryRun";
import { IPC_CHANNELS } from "../shared/pathSchema";
import type { HardcoverRecoveryConsent, HardcoverStatus } from "../shared/hardcoverStatus";
import { SidecarError } from "./sidecar";

export interface RecoveryIpcEvent {
  readonly senderFrame?: { readonly url: string } | null;
}

/**
 * The recovery surface: consent (exoshelf-8sfi.6.1) plus the run view and its
 * per-item decisions (exoshelf-8sfi.6.3). Consent calls carry no body; the
 * per-item approvals name exactly one book.
 */
export interface RecoveryIpcSurface {
  recoveryConsent(): Promise<HardcoverRecoveryConsent | null>;
  recoveryGrant(): Promise<HardcoverStatus>;
  recoveryRevoke(): Promise<HardcoverStatus>;
  recoveryRun(): Promise<HardcoverRecoveryRunState | null>;
  recoveryApprove(request: HardcoverRecoveryBookRequest): Promise<HardcoverRecoveryRunState | null>;
  recoveryRetry(request: HardcoverRecoveryRetryRequest): Promise<HardcoverRecoveryRunState | null>;
  recoveryConfirmSource(
    request: HardcoverRecoverySourceRequest,
  ): Promise<HardcoverRecoveryRunState | null>;
}

/** Consent-style calls carry no request body: the pair is derived in the sidecar. */
function isBodylessRequest(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0)
  );
}

export function registerRecoveryIpc(
  register: (
    channel: string,
    handler: (event: RecoveryIpcEvent, request: unknown) => unknown,
  ) => void,
  recovery: RecoveryIpcSurface,
  requireAppSender: (event: RecoveryIpcEvent) => void,
): void {
  const handle = (channel: string, message: string, run: () => Promise<unknown>): void => {
    register(channel, async (event, request) => {
      requireAppSender(event);
      if (!isBodylessRequest(request)) throw new SidecarError(message);
      return run();
    });
  };
  const handleWith = <T>(
    channel: string,
    accept: (value: unknown) => value is T,
    message: string,
    run: (request: T) => Promise<unknown>,
  ): void => {
    register(channel, async (event, request) => {
      requireAppSender(event);
      if (!accept(request)) throw new SidecarError(message);
      return run(request);
    });
  };
  const consent = "invalid recovery consent request";
  handle(IPC_CHANNELS.hardcoverRecoveryConsent, consent, recovery.recoveryConsent);
  handle(IPC_CHANNELS.hardcoverRecoveryConsentGrant, consent, recovery.recoveryGrant);
  handle(IPC_CHANNELS.hardcoverRecoveryConsentRevoke, consent, recovery.recoveryRevoke);
  handle(IPC_CHANNELS.hardcoverRecoveryRun, "invalid recovery run request", recovery.recoveryRun);
  handleWith(
    IPC_CHANNELS.hardcoverRecoveryApprove,
    isHardcoverRecoveryBookRequest,
    "invalid recovery approval request",
    recovery.recoveryApprove,
  );
  handleWith(
    IPC_CHANNELS.hardcoverRecoveryRetry,
    isHardcoverRecoveryRetryRequest,
    "invalid recovery retry request",
    recovery.recoveryRetry,
  );
  handleWith(
    IPC_CHANNELS.hardcoverRecoveryConfirmSource,
    isHardcoverRecoverySourceRequest,
    "invalid recovery source request",
    recovery.recoveryConfirmSource,
  );
}
