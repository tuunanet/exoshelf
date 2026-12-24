import { HARDCOVER_PROVIDER, READ_STATUS_ID, WANT_TO_READ_STATUS_ID } from "./hardcoverConstants";
import { statusIdOf, type ReadState } from "./hardcoverProgressRows";

export interface HardcoverProgressDeps {
  graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
  sidecar: { call(method: string, params?: Record<string, unknown>): Promise<unknown> };
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /**
   * The verified-account identity (exoshelf-8sfi.1). While absent (legacy
   * tests) every drain runs; while present, a drain only runs when the
   * verified account owns this device's held work, and an identity change
   * mid-flight aborts the send without acknowledging the pending row.
   */
  identity?: ProgressIdentity;
}

export interface ProgressIdentity {
  /** Monotonic epoch; changes whenever the verified account identity changes. */
  epoch(): number;
  /** True when the verified account owns this device's held work. */
  isOwner(): Promise<boolean>;
  /**
   * The consent cutoff of an active future-only decision (exoshelf-8sfi.2),
   * or null while writes stay held.
   */
  consent(): Promise<string | null>;
}

/** Thrown when the verified identity changed mid-send: drop everything. */
export class IdentityChangedError extends Error {
  constructor() {
    super("the verified Hardcover account changed during the send");
    this.name = "IdentityChangedError";
  }
}

export interface BookState {
  firstQueuedAt: number | null;
  lastEventAt: number | null;
  lastSentAt: number | null;
  lastSentPage: number | null;
  lastSentFinished: boolean;
  attempt: number;
  timer: unknown;
  sending: boolean;
  immediate: boolean;
  immediateUntil: number | null;
  readState: ReadState | null;
}

export interface SendResult {
  sent: boolean;
  unchanged: boolean;
  deferred: boolean;
  suppressed: boolean;
  page: number | null;
  finished: boolean;
}

export function suppressedResult(): SendResult {
  return {
    sent: false,
    unchanged: false,
    deferred: false,
    suppressed: true,
    page: null,
    finished: false,
  };
}

export function suppressedPush(): { page: null; suppressed: true } {
  return { page: null, suppressed: true };
}

export async function markRemovedOnSite(
  sidecar: HardcoverProgressDeps["sidecar"],
  bookUid: string,
  hardcoverBookId: number,
): Promise<void> {
  await sidecar.call("set_provider_match_user_book", {
    bookUid,
    provider: HARDCOVER_PROVIDER,
    hardcoverBookId,
    rating: null,
    status: null,
    userBookId: null,
    progress: null,
    progressPages: null,
    editionId: null,
    removedOnSite: true,
  });
}

export function statusWriteAllowed(finished: boolean, statusLabel: string | null): boolean {
  return finished
    ? statusIdOf(statusLabel) !== READ_STATUS_ID
    : statusIdOf(statusLabel) === WANT_TO_READ_STATUS_ID;
}
