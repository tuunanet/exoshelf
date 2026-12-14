import { HARDCOVER_PROVIDER, READ_STATUS_ID, WANT_TO_READ_STATUS_ID } from "./hardcoverConstants";
import { statusIdOf, type ReadState } from "./hardcoverProgressRows";

export interface HardcoverProgressDeps {
  graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
  sidecar: { call(method: string, params?: Record<string, unknown>): Promise<unknown> };
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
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
): Promise<void> {
  await sidecar.call("set_provider_match_user_book", {
    bookUid,
    provider: HARDCOVER_PROVIDER,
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
