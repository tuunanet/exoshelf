import type { HardcoverRebuildDestinationEntry } from "../shared/hardcoverRebuild";
import { firstMe } from "./hardcoverFacts";
import {
  REBUILD_DESTINATION_BATCH_SIZE,
  buildRebuildDestinationsQuery,
} from "./hardcoverConstants";
import { parseDestinationEntryRows } from "./hardcoverRebuildDestination";

/**
 * One book's destination lookup inside a batched read. `ok: false` means the
 * lookup failed — it never means the book is absent from Hardcover.
 */
export type HardcoverRebuildDestinationResult =
  | { ok: true; entries: HardcoverRebuildDestinationEntry[] }
  | { ok: false; error: unknown };

interface GraphqlPartialResult {
  data?: unknown;
  errors?: Array<{ message?: unknown; path?: unknown }>;
}

interface RebuildBatchDeps {
  graphqlPartial<T>(
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<{ data?: T; errors?: Array<{ message?: unknown; path?: unknown }> }>;
}

function aliasError(
  errors: Array<{ message?: unknown; path?: unknown }>,
  alias: string,
): Error | null {
  for (const entry of errors) {
    const path = entry.path;
    if (Array.isArray(path) && path[path.length - 1] === alias) {
      const message = typeof entry.message === "string" ? entry.message : "unknown error";
      return new Error(`Hardcover error: ${message}`);
    }
  }
  return null;
}

function aliasResult(
  me: Record<string, unknown> | null,
  alias: string,
  bookId: number,
  errors: Array<{ message?: unknown; path?: unknown }>,
): HardcoverRebuildDestinationResult {
  const rows = me === null ? undefined : me[alias];
  if (rows === undefined || rows === null) {
    return {
      ok: false,
      error:
        aliasError(errors, alias) ?? new Error("Hardcover destination lookup returned no result."),
    };
  }
  try {
    return { ok: true, entries: parseDestinationEntryRows(rows, bookId) };
  } catch (error) {
    return { ok: false, error };
  }
}

/**
 * Destination reads for many books, ~REBUILD_DESTINATION_BATCH_SIZE per
 * aliased request (exoshelf-8sfi.6.2). Every requested book gets a result;
 * per-alias failures isolate to their book and a whole-request failure
 * (timeout, 429, network) fails that chunk's books closed without stopping
 * the remaining chunks.
 */
export class HardcoverRebuildBatchReader {
  constructor(private readonly deps: RebuildBatchDeps) {}

  async readDestinations(
    bookIds: readonly number[],
  ): Promise<Map<number, HardcoverRebuildDestinationResult>> {
    const results = new Map<number, HardcoverRebuildDestinationResult>();
    const requested: number[] = [];
    for (const bookId of bookIds) {
      if (!Number.isSafeInteger(bookId) || bookId <= 0) {
        results.set(bookId, {
          ok: false,
          error: new Error("Hardcover destination book id is invalid."),
        });
        continue;
      }
      requested.push(bookId);
    }
    for (let start = 0; start < requested.length; start += REBUILD_DESTINATION_BATCH_SIZE) {
      const chunk = requested.slice(start, start + REBUILD_DESTINATION_BATCH_SIZE);
      await this.readChunk(chunk, results);
    }
    return results;
  }

  private async readChunk(
    chunk: number[],
    results: Map<number, HardcoverRebuildDestinationResult>,
  ): Promise<void> {
    const variables: Record<string, unknown> = {};
    chunk.forEach((bookId, index) => {
      variables[`b${index}`] = bookId;
    });
    let response: GraphqlPartialResult;
    try {
      response = await this.deps.graphqlPartial<unknown>(
        buildRebuildDestinationsQuery(chunk.length),
        variables,
      );
    } catch (error) {
      for (const bookId of chunk) results.set(bookId, { ok: false, error });
      return;
    }
    const errors = response.errors ?? [];
    const me =
      response.data === undefined
        ? null
        : firstMe<Record<string, unknown>>(
            response.data as { me?: Record<string, unknown> | Record<string, unknown>[] | null },
          );
    chunk.forEach((bookId, index) => {
      results.set(bookId, aliasResult(me, `b${index}`, bookId, errors));
    });
  }
}
