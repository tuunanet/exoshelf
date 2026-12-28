import { IPC_CHANNELS } from "../shared/pathSchema";
import type { HardcoverRecoveryConsent, HardcoverStatus } from "../shared/hardcoverStatus";
import { SidecarError } from "./sidecar";

export interface RecoveryIpcEvent {
  readonly senderFrame?: { readonly url: string } | null;
}

/** The recovery consent surface: read, grant and revoke (exoshelf-8sfi.6.1). */
export interface RecoveryIpcSurface {
  recoveryConsent(): Promise<HardcoverRecoveryConsent | null>;
  recoveryGrant(): Promise<HardcoverStatus>;
  recoveryRevoke(): Promise<HardcoverStatus>;
}

/** Consent calls carry no request body: the pair is derived in the sidecar. */
function isConsentRequest(value: unknown): boolean {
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
  const handle = (channel: string, run: RecoveryIpcSurface[keyof RecoveryIpcSurface]): void => {
    register(channel, async (event, request) => {
      requireAppSender(event);
      if (!isConsentRequest(request)) throw new SidecarError("invalid recovery consent request");
      return run();
    });
  };
  handle(IPC_CHANNELS.hardcoverRecoveryConsent, recovery.recoveryConsent);
  handle(IPC_CHANNELS.hardcoverRecoveryConsentGrant, recovery.recoveryGrant);
  handle(IPC_CHANNELS.hardcoverRecoveryConsentRevoke, recovery.recoveryRevoke);
}
