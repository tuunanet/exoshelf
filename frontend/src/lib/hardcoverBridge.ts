/**
 * Hardcover bridge wrappers (slice 2). They live beside `bridge.ts` so that
 * file stays at its pre-slice-2 size; `bridge.ts` re-exports this module.
 */

import { exoshelf } from "./bridge";
import type {
  HardcoverAcceptRequest,
  HardcoverApplyMetadataRequest,
  HardcoverBookMetadata,
  HardcoverComparison,
  HardcoverComparisonRequest,
  HardcoverMatchOutcome,
  HardcoverMatchRequest,
  HardcoverMatchState,
  HardcoverPasteRequest,
  HardcoverRatingRequest,
  HardcoverRebuildApplyRequest,
  HardcoverRebuildApplyResult,
  HardcoverRebuildCancelRequest,
  HardcoverRebuildCancelResult,
  HardcoverRebuildPreview,
  HardcoverRebuildPreviewRequest,
  HardcoverRecoveryConsent,
  HardcoverRecoveryRunState,
  HardcoverSearchRequest,
  HardcoverStatus,
  HardcoverStatusRequest,
  HardcoverSyncChoiceKind,
  HardcoverUserBook,
  HardcoverUserBookRequest,
} from "./bridgeTypes";

async function invoke<T>(method: string, params?: Record<string, unknown>): Promise<T> {
  const bridge = exoshelf();
  return bridge.invoke(method, params) as Promise<T>;
}

function onEvent<T>(name: string, callback: (payload: T) => void): () => void {
  const bridge = exoshelf();
  return bridge.onEvent(name, callback as (payload: unknown) => void);
}

export function getProviderMatchState(bookUid: string): Promise<HardcoverMatchState> {
  return invoke("get_provider_match_state", { bookUid, provider: "hardcover" });
}

export function setProviderMatchEdition(
  bookUid: string,
  editionId: number,
): Promise<HardcoverMatchState> {
  return invoke("set_provider_match_edition", { bookUid, provider: "hardcover", editionId });
}

export function countBookPages(bookUid: string): Promise<{ pageCount: number } | null> {
  return invoke("count_book_pages", { bookUid });
}

export function unlinkProviderBook(bookUid: string, provider: string): Promise<boolean> {
  return invoke("unlink_provider_book", { bookUid, provider });
}

export function moveToProviderPosition(
  bookUid: string,
  provider: string,
  progressPercent: number,
): Promise<void> {
  return invoke("move_to_provider_position", { bookUid, provider, progressPercent });
}

export function hardcoverRebuildPreview(
  request: HardcoverRebuildPreviewRequest,
): Promise<HardcoverRebuildPreview> {
  const bridge = exoshelf();
  return bridge.hardcoverRebuildPreview(request);
}

export function hardcoverRebuildCancel(
  request: HardcoverRebuildCancelRequest,
): Promise<HardcoverRebuildCancelResult> {
  const bridge = exoshelf();
  return bridge.hardcoverRebuildCancel(request);
}

export function hardcoverRebuildApply(
  request: HardcoverRebuildApplyRequest,
): Promise<HardcoverRebuildApplyResult> {
  const bridge = exoshelf();
  return bridge.hardcoverRebuildApply(request);
}

/**
 * The recorded recovery consent (exoshelf-8sfi.6.1): the account pair a
 * hands-off recovery run may bridge. Callers match both ids against the live
 * pair before treating it as consent; a different target account always
 * asks again.
 */
export function readHardcoverRecoveryConsent(): Promise<HardcoverRecoveryConsent | null> {
  const bridge = exoshelf();
  return bridge.hardcoverRecoveryConsent();
}

/**
 * Grant recovery consent for the current pair and start the hands-off run:
 * the safe subset applies without per-book confirmation (exoshelf-8sfi.6.1).
 */
export function grantHardcoverRecoveryConsent(): Promise<HardcoverStatus> {
  const bridge = exoshelf();
  return bridge.hardcoverRecoveryConsentGrant();
}

/** Revoke recovery consent: any active run stops and nothing applies again. */
export function revokeHardcoverRecoveryConsent(): Promise<HardcoverStatus> {
  const bridge = exoshelf();
  return bridge.hardcoverRecoveryConsentRevoke();
}

/**
 * The recovery run so far (exoshelf-8sfi.6.3): phase, every change's row and
 * the books waiting for a per-item decision. A closed dialog reattaches here.
 */
export function readHardcoverRecoveryRun(): Promise<HardcoverRecoveryRunState | null> {
  const bridge = exoshelf();
  return bridge.hardcoverRecoveryRun();
}

/** The reader's explicit approval to add one named book back ("Add anyway"). */
export function approveHardcoverRecoveryBook(
  hardcoverBookId: number,
): Promise<HardcoverRecoveryRunState | null> {
  const bridge = exoshelf();
  return bridge.hardcoverRecoveryApprove({ hardcoverBookId });
}

/** Re-check and re-apply one named book, or every outstanding gap. */
export function retryHardcoverRecovery(
  hardcoverBookId?: number,
): Promise<HardcoverRecoveryRunState | null> {
  const bridge = exoshelf();
  return hardcoverBookId === undefined
    ? bridge.hardcoverRecoveryRetry()
    : bridge.hardcoverRecoveryRetry({ hardcoverBookId });
}

/** Confirm one source account for cached statuses and re-run the run's comparison. */
export function confirmHardcoverRecoverySource(
  sourceAccountId: number,
): Promise<HardcoverRecoveryRunState | null> {
  const bridge = exoshelf();
  return bridge.hardcoverRecoveryConfirmSource({ sourceAccountId });
}

/**
 * Live run updates over the multiplexed event channel. Event rows carry only
 * the changes of that update; merge them into the snapshot by `key`.
 */
export function onHardcoverRecoveryRun(
  callback: (payload: HardcoverRecoveryRunState) => void,
): () => void {
  return onEvent("hardcover-recovery-run", callback);
}

export function hardcoverMatchBook(request: HardcoverMatchRequest): Promise<HardcoverMatchOutcome> {
  const bridge = exoshelf();
  return bridge.hardcoverMatchBook(request);
}

/**
 * Record the reader's sync decision for the signed-in Hardcover account
 * (exoshelf-8sfi.2). Sidecar state: per device and per account, with the
 * consent cutoff that keeps earlier queued turns held forever.
 */
export function setHardcoverSyncChoice(choice: HardcoverSyncChoiceKind): Promise<HardcoverStatus> {
  return invoke<HardcoverStatus>("hardcover_set_sync_choice", { choice });
}

export function hardcoverSearchBooks(request: HardcoverSearchRequest) {
  const bridge = exoshelf();
  return bridge.hardcoverSearchBooks(request);
}

export function hardcoverAcceptMatch(request: HardcoverAcceptRequest) {
  const bridge = exoshelf();
  return bridge.hardcoverAcceptMatch(request);
}

export function hardcoverPasteLink(request: HardcoverPasteRequest): Promise<Record<string, never>> {
  const bridge = exoshelf();
  return bridge.hardcoverPasteLink(request);
}

export function hardcoverReadUserBook(request: HardcoverUserBookRequest) {
  const bridge = exoshelf();
  return bridge.hardcoverReadUserBook(request);
}

export function hardcoverSetRating(request: HardcoverRatingRequest): Promise<HardcoverUserBook> {
  const bridge = exoshelf();
  return bridge.hardcoverSetRating(request);
}

export function hardcoverSetStatus(request: HardcoverStatusRequest): Promise<HardcoverUserBook> {
  const bridge = exoshelf();
  return bridge.hardcoverSetStatus(request);
}

export function hardcoverReadComparison(
  request: HardcoverComparisonRequest,
): Promise<HardcoverComparison> {
  const bridge = exoshelf();
  return bridge.hardcoverReadComparison(request);
}

export function hardcoverApplyMetadata(
  request: HardcoverApplyMetadataRequest,
): Promise<HardcoverBookMetadata> {
  const bridge = exoshelf();
  return bridge.hardcoverApplyMetadata(request);
}

export function onHardcoverChanged(callback: (payload: { bookUid: string }) => void) {
  return Promise.resolve(onEvent<{ bookUid: string }>("hardcover-changed", callback));
}

export function onHardcoverSettingsChanged(callback: () => void): () => void {
  return onEvent("hardcover-settings-changed", callback);
}
