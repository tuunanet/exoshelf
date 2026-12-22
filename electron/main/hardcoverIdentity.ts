import type { HardcoverStateStore, HardcoverStatus } from "./hardcoverTypes";

/** The `me` profile: the stable numeric account identity, plus display data. */
export interface MeProfile {
  id: number | null;
  username: string | null;
  onboarded: boolean | null;
}

/**
 * `me` is a list in Hardcover's schema (`[users!]!`), while older answers
 * looked like an object: accept both and keep null on an empty result
 * (exoshelf-qcax.7). `id` is the stable numeric account identity; a missing
 * or invalid id means the identity cannot be verified.
 */
export function readMeProfile(data: { me?: unknown }): MeProfile {
  const me = Array.isArray(data.me) ? data.me[0] : data.me;
  const profile = me as
    | { id?: unknown; username?: unknown; onboarded?: unknown }
    | null
    | undefined;
  const id = profile?.id;
  const username = profile?.username;
  return {
    id: typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null,
    username: typeof username === "string" && username.trim().length > 0 ? username : null,
    onboarded: typeof profile?.onboarded === "boolean" ? profile.onboarded : null,
  };
}

/**
 * The verified Hardcover account identity (exoshelf-8sfi.1). The verified id
 * resets whenever the identity cannot be verified (sign-out, revocation,
 * probe failure), and the epoch guards in-flight sends across that change.
 * A username is display data and never decides either.
 */
export class AccountIdentity {
  private verified: number | null = null;
  private epoch = 0;

  constructor(private readonly onIdentityChanged?: () => void) {}

  /** Monotonic epoch that changes whenever the verified identity changes. */
  get identityEpoch(): number {
    return this.epoch;
  }

  /** The verified account id of the stored token, or null while unverified. */
  get verifiedIdentity(): number | null {
    return this.verified;
  }

  /**
   * True when the verified account is the account this device's held
   * Hardcover work is bound to. Automatic writes run only in this state.
   */
  async isOwner(state: HardcoverStateStore): Promise<boolean> {
    if (this.verified === null) return false;
    const current = await state.read();
    return current.accountId === this.verified;
  }

  setVerified(id: number | null): void {
    if (this.verified === id) return;
    this.verified = id;
    this.epoch += 1;
    this.onIdentityChanged?.();
  }

  /**
   * Bind a verified sign-in when the device has no binding and no held work
   * to ask about: a fresh install (or one whose held work was already
   * answered) belongs to the account the reader just signed into. A legacy
   * install with held work keeps the hold until the one-time prompt answers.
   * Returns true when it bound, so the caller can re-read the state.
   */
  async bindIfUnbound(status: HardcoverStatus, state: HardcoverStateStore): Promise<boolean> {
    if (status.accountId !== null || status.verifiedAccountId === null) return false;
    if (status.writeHold !== "unbound") return false;
    await state.confirmAccount().catch(() => undefined);
    return true;
  }

  /** The one-time legacy prompt's confirm action: bind and adopt held work. */
  async confirm(state: HardcoverStateStore): Promise<HardcoverStatus> {
    const status = await state.confirmAccount();
    this.onIdentityChanged?.();
    return status;
  }

  /** Decline the legacy ownership prompt; the held work stays held. */
  decline(state: HardcoverStateStore): Promise<HardcoverStatus> {
    return state.declineAccount();
  }

  /**
   * The consent cutoff of an active future-only decision (exoshelf-8sfi.2),
   * or null while automatic writes stay held. The decision must belong to
   * the live verified account on a device whose held work is bound to a
   * different account — that is the only state consent can lift — so an
   * unverified session, a legacy hold, or a record left by another account
   * all keep the hold.
   */
  async futureOnlyConsent(state: HardcoverStateStore): Promise<string | null> {
    const status = await state.read();
    if (this.verified === null || status.accountId === this.verified) return null;
    if (status.writeHold !== "different_account") return null;
    const record = status.syncChoice;
    if (!record || record.accountId !== this.verified) return null;
    return record.choice === "future_only" ? record.consentedAt : null;
  }
}
