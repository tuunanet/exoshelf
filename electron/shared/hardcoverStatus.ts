export type HardcoverCanonicalStatus = "want_to_read" | "reading" | "read" | "paused" | "dropped";

export const HARDCOVER_STATUS_LABELS = {
  want_to_read: "Want to Read",
  reading: "Currently Reading",
  read: "Read",
  paused: "Paused",
  dropped: "Did Not Finish",
} as const satisfies Record<HardcoverCanonicalStatus, string>;

const CANONICAL_BY_LABEL: Record<string, HardcoverCanonicalStatus> = {
  "want to read": "want_to_read",
  want_to_read: "want_to_read",
  "currently reading": "reading",
  currently_reading: "reading",
  reading: "reading",
  read: "read",
  finished: "read",
  paused: "paused",
  dnf: "dropped",
  dropped: "dropped",
  "did not finish": "dropped",
  did_not_finish: "dropped",
};

export function normalizeHardcoverStatus(label: string): HardcoverCanonicalStatus | null {
  return CANONICAL_BY_LABEL[label.trim().toLowerCase()] ?? null;
}

export function progressStatusLabel(
  finished: boolean,
): (typeof HARDCOVER_STATUS_LABELS)["read" | "reading"] {
  return finished ? HARDCOVER_STATUS_LABELS.read : HARDCOVER_STATUS_LABELS.reading;
}

/**
 * The reader's sync decisions. `future_only` sends only progress and
 * finishes queued after the consent to that account; `paused` keeps
 * automatic writes off.
 */
export type HardcoverSyncChoiceKind = "future_only" | "paused";

/**
 * The reader's recorded sync decision for one Hardcover account
 * (exoshelf-8sfi.2). `accountId` is the verified account the decision
 * belongs to — a different signed-in account never sees or inherits it.
 */
export interface HardcoverSyncChoice {
  accountId: number;
  choice: HardcoverSyncChoiceKind;
  /** RFC 3339 cutoff: pending turns queued before it are never sent. */
  consentedAt: string;
}

/**
 * The recorded recovery consent (exoshelf-8sfi.6.1): the account pair a
 * hands-off recovery run may bridge — the account this device's held work is
 * bound to and the signed-in account receiving the recovered library. A
 * different target account always asks again, so callers must match both ids
 * against the live pair before treating the record as consent.
 */
export interface HardcoverRecoveryConsent {
  deviceAccountId: number;
  targetAccountId: number;
  /** RFC 3339 grant time; a reused record keeps its first stamp. */
  consentedAt: string;
}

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
  /**
   * The recorded sync decision, whoever it belongs to (exoshelf-8sfi.2).
   * Callers must check `accountId` against `verifiedAccountId` before
   * treating it as the signed-in account's choice.
   */
  syncChoice: HardcoverSyncChoice | null;
  /**
   * The recorded recovery consent, whoever pair it names (exoshelf-8sfi.6.1).
   * Callers must match `deviceAccountId` to `accountId` and `targetAccountId`
   * to `verifiedAccountId` before treating it as live consent.
   */
  recoveryConsent: HardcoverRecoveryConsent | null;
}
