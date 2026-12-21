/**
 * The renderer-facing Hardcover state: the per-device switch, the last
 * sign-in, and the account-ownership state (exoshelf-8sfi.1). `accountId` is
 * the device binding — the account this device's held Hardcover work belongs
 * to; `verifiedAccountId` is the id the signed-in token last verified as.
 */
export interface HardcoverStatus {
  enabled: boolean;
  signedIn: boolean;
  username: string | null;
  error: string | null;
  accountId: number | null;
  verifiedAccountId: number | null;
  /**
   * Why automatic writes are held: a different account is signed in, the
   * identity is not verified yet, or the one-time legacy prompt is open or
   * was declined. `none` means the verified account owns this device's work.
   */
  writeHold:
    | "none"
    | "different_account"
    | "unverified"
    | "legacy_pending"
    | "legacy_declined"
    | "unbound";
}
