import { randomUUID } from "node:crypto";

import { net, shell, safeStorage } from "electron";

import { parseExternalHttpUrl } from "../shared/linkPolicy";
import {
  HardcoverAdapter,
  HardcoverMatcher,
  HardcoverProgressSync,
  type HardcoverStateStore,
  type HardcoverStatus,
} from "./hardcover";
import { createHardcoverSecretStore } from "./hardcoverSecrets";
import { createHardcoverSurface } from "./hardcoverSurface";
import { HardcoverRebuildPlanner } from "./hardcoverRebuild";
import { HardcoverRebuildDestination } from "./hardcoverRebuildDestination";
import { HardcoverRecoveryEngine } from "./hardcoverRecovery";
import { HardcoverRebuildBatchReader } from "./hardcoverRebuildBatch";
import {
  clearReadDates,
  createEntry,
  fillReadPosition,
  insertUndatedRead,
  updateEntryStatus,
} from "./hardcoverRebuildWrites";
import type { HardcoverRebuildEvidenceRecord } from "../shared/hardcoverRebuild";
import type { HardcoverRecoveryRunState } from "../shared/hardcoverRecoveryRun";
import { hardcoverTestEndpoints, hardcoverTestRetryLadder } from "./hardcoverTestSeam";
import type { Sidecar } from "./sidecar";

export interface HardcoverWiringOptions {
  /** Where the token store keeps its file, under the app data directory. */
  tokenFilePath: string;
  isPackaged: boolean;
  /** Broadcast one run-state update onto the renderer event channel. */
  emitRun(update: HardcoverRecoveryRunState): void;
}

/**
 * Build the Hardcover stack for one process: the state store, the adapter,
 * the matcher, the progress sync, the rebuild planner and the recovery
 * engine (exoshelf-8sfi.1). The progress sync registers for identity changes
 * after the adapter exists; the adapter may fire them earlier, so the sink
 * starts unset.
 */
export function createHardcoverWiring(
  sidecar: Sidecar,
  options: HardcoverWiringOptions,
): {
  surface: ReturnType<typeof createHardcoverSurface>;
  progress: HardcoverProgressSync;
  rebuild: HardcoverRebuildPlanner;
  recovery: HardcoverRecoveryEngine;
} {
  const state: HardcoverStateStore = {
    read: async () => (await sidecar.call("hardcover_status")) as HardcoverStatus,
    setEnabled: async (enabled) =>
      (await sidecar.call("hardcover_set_enabled", { enabled })) as HardcoverStatus,
    setSession: async (session) =>
      (await sidecar.call("hardcover_set_session", {
        signedIn: session.signedIn,
        username: session.username,
        error: session.error,
        ...(session.accountId === undefined ? {} : { accountId: session.accountId }),
      })) as HardcoverStatus,
    confirmAccount: async () =>
      (await sidecar.call("hardcover_confirm_account")) as HardcoverStatus,
    declineAccount: async () =>
      (await sidecar.call("hardcover_decline_account")) as HardcoverStatus,
  };
  const endpoints = hardcoverTestEndpoints(process.env, options.isPackaged);
  let identityChangedSink: (() => void) | null = null;
  const hardcover = new HardcoverAdapter({
    fetch: (url, init) => net.fetch(url, init),
    openExternal: (url) => {
      const validated = parseExternalHttpUrl(url);
      if (validated === null) throw new Error("Hardcover sign-in produced an invalid URL");
      void shell.openExternal(validated);
    },
    state,
    secrets: createHardcoverSecretStore({ safeStorage, filePath: options.tokenFilePath }),
    ...(endpoints === undefined ? {} : { endpoints }),
    clearAccountCache: () =>
      sidecar.call("clear_provider_match_account_cache", { provider: "hardcover" }),
    onIdentityChanged: () => identityChangedSink?.(),
  });
  const matcher = new HardcoverMatcher({
    graphql: (query, variables) => hardcover.graphql(query, variables),
    fetch: (url, init) => net.fetch(url, init),
    sidecar: { call: (method, params) => sidecar.call(method, params) },
    identity: { epoch: () => hardcover.identityEpoch },
  });
  const progress = new HardcoverProgressSync({
    graphql: (q, v) => hardcover.graphql(q, v),
    sidecar: { call: (m, p) => sidecar.call(m, p) },
    identity: {
      epoch: () => hardcover.identityEpoch,
      isOwner: () => hardcover.isAccountOwner(),
      consent: () => hardcover.futureOnlyConsent(),
    },
  });
  const destination = new HardcoverRebuildDestination({
    graphql: (query, variables) => hardcover.graphqlReadOnly(query, variables),
  });
  const batchReader = new HardcoverRebuildBatchReader({
    graphqlPartial: (query, variables) => hardcover.graphqlReadOnlyPartial(query, variables),
  });
  const writeGraphql = <T>(query: string, variables?: Record<string, unknown>): Promise<T> =>
    hardcover.graphql<T>(query, variables);
  const rebuild = new HardcoverRebuildPlanner({
    loadEvidence: async () =>
      (await sidecar.call("hardcover_rebuild_evidence")) as HardcoverRebuildEvidenceRecord[],
    verifyDestination: () => hardcover.verifyRebuildDestination(),
    verifiedAccountId: () => hardcover.verifiedIdentity,
    identityEpoch: () => hardcover.identityEpoch,
    destinationActive: async (accountId, deviceAccountId) => {
      const current = await state.read();
      return (
        current.enabled &&
        current.signedIn &&
        current.verifiedAccountId === accountId &&
        current.accountId === deviceAccountId
      );
    },
    readDestination: (bookId) => destination.readDestination(bookId),
    readDestinations: (bookIds) => batchReader.readDestinations(bookIds),
    createEntry: (input) => createEntry(writeGraphql, input),
    updateEntryStatus: (userBookId, statusId) =>
      updateEntryStatus(writeGraphql, userBookId, statusId),
    clearReadDates: (readId) => clearReadDates(writeGraphql, readId),
    insertUndatedRead: (userBookId) => insertUndatedRead(writeGraphql, userBookId),
    fillReadPosition: (readId, page) => fillReadPosition(writeGraphql, readId, page),
    newPreviewId: randomUUID,
  });
  const retryLadder = hardcoverTestRetryLadder(process.env, options.isPackaged);
  const recovery = new HardcoverRecoveryEngine({
    readStatus: async () => (await sidecar.call("hardcover_status")) as HardcoverStatus,
    recordConsent: async () =>
      (await sidecar.call("hardcover_set_recovery_consent")) as HardcoverStatus,
    clearConsent: async () =>
      (await sidecar.call("hardcover_clear_recovery_consent")) as HardcoverStatus,
    loadDirtyReads: async (accountId) =>
      (await sidecar.call("hardcover_get_recovery_dirty_reads", {
        accountId,
      })) as Record<number, number[]>,
    saveDirtyReads: async (accountId, reads) => {
      await sidecar.call("hardcover_set_recovery_dirty_reads", { accountId, reads });
    },
    preview: (options) =>
      rebuild.preview(
        options?.confirmedSourceAccountId === undefined
          ? {}
          : { confirmedSourceAccountId: options.confirmedSourceAccountId },
        options?.onlyBooks === undefined ? undefined : { onlyBooks: options.onlyBooks },
      ),
    apply: (previewId, applyOptions) => rebuild.apply(previewId, applyOptions),
    setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    emit: options.emitRun,
    ...(retryLadder === undefined ? {} : { retryLadder }),
  });
  identityChangedSink = () => {
    progress.handleIdentityChanged();
    rebuild.invalidate();
  };
  const surface = createHardcoverSurface(
    hardcover,
    matcher,
    rebuild,
    recovery,
    sidecar,
    (url, init) => net.fetch(url, init),
  );
  return { surface, progress, rebuild, recovery };
}
