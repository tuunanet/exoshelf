import type {
  HardcoverRebuildDestinationEntry,
  HardcoverRebuildEvidenceRecord,
} from "../shared/hardcoverRebuild";
import type { HardcoverRebuildDestinationResult } from "./hardcoverRebuildBatch";

/**
 * One apply run's runner-side options: recovery runs carry their durable
 * write-then-clear debt, retry passes address only failed books, and the
 * engine adds its own stop condition (revoke) to every guard.
 */
export interface HardcoverRebuildApplyRunOptions {
  dirtyReads?: Map<number, number[]>;
  onlyBooks?: ReadonlySet<number>;
  guard?(): Promise<void>;
}

/** Everything the rebuild planner needs from its wiring. */
export interface HardcoverRebuildDeps {
  loadEvidence(): Promise<HardcoverRebuildEvidenceRecord[]>;
  verifyDestination(): Promise<{
    accountId: number;
    username: string | null;
    deviceAccountId: number | null;
  }>;
  verifiedAccountId(): number | null;
  identityEpoch(): number;
  destinationActive(accountId: number, deviceAccountId: number | null): Promise<boolean>;
  readDestination(bookId: number): Promise<HardcoverRebuildDestinationEntry[]>;
  readDestinations(
    bookIds: readonly number[],
  ): Promise<Map<number, HardcoverRebuildDestinationResult>>;
  createEntry(input: {
    bookId: number;
    statusId: number;
    editionId: number | null;
  }): Promise<number>;
  updateEntryStatus(userBookId: number, statusId: number): Promise<void>;
  clearReadDates(readId: number): Promise<void>;
  insertUndatedRead(userBookId: number): Promise<number>;
  fillReadPosition(readId: number, page: number): Promise<void>;
  newPreviewId(): string;
}
