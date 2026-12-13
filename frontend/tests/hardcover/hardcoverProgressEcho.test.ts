import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { HardcoverProgressSync } from "../../../electron/main/hardcoverProgress";
import {
  graphqlRequests,
  graphqlVariables,
  harness,
  UID_A,
  type Harness,
  type HarnessOptions,
} from "./matchingHarness";
import { BOOK_ID, Clock, EDITION, MATCH, makeSync, queue } from "./progressHarness";

/**
 * The session caches a book's read record for its whole run; when that record
 * stops echoing position writes (finished or deleted on the site), the sync
 * must recover on its own instead of failing until the app restarts
 * (exoshelf-q46d.5).
 */
describe("Hardcover progress stale read record", () => {
  let clock: Clock;
  let current: Harness;
  let sync: HardcoverProgressSync;

  beforeEach(() => {
    clock = new Clock();
  });

  afterEach(async () => {
    sync.stop();
    await current.server.close();
  });

  function echoHarness(reads: NonNullable<HarnessOptions["reads"]>): Promise<Harness> {
    return harness({
      sidecar: {
        match: MATCH,
        pending: [
          {
            bookUid: UID_A,
            provider: "hardcover",
            progressPercent: 25,
            queuedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
      library: { [BOOK_ID]: [{ id: 5000, rating: null, status: "Paused" }] },
      reads,
      deadReadIds: [6000],
    });
  }

  it("re-fetches read state once and retries when the cached read record stops echoing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    current = await echoHarness({
      [BOOK_ID]: [
        { id: 6000, progress_pages: 10, edition_id: EDITION.id, edition: EDITION },
        { id: 6100, progress_pages: 10, edition_id: EDITION.id, edition: EDITION },
      ],
    });
    sync = makeSync(current, clock);
    await queue(sync);
    await clock.advance(60_000);

    expect(graphqlRequests(current, "ReaderProgress")).toHaveLength(2);
    const reads = graphqlVariables(current, "UpdateUserBookRead");
    expect(reads).toHaveLength(2);
    expect(reads[0]?.id).toBe(6000);
    expect(reads[1]?.id).toBe(6100);
    expect(reads[1]?.object).toMatchObject({ progress_pages: 100, edition_id: EDITION.id });
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
    expect(clock.nextDelay()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("stale");
    warn.mockRestore();
  });

  it("treats a null read echo as a stale cache and rotates to a fresh open read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    current = await echoHarness({
      [BOOK_ID]: [{ id: 6000, progress_pages: 10, edition_id: EDITION.id, edition: EDITION }, null],
    });
    sync = makeSync(current, clock);
    await queue(sync);
    await clock.advance(60_000);

    expect(graphqlRequests(current, "ReaderProgress")).toHaveLength(2);
    expect(graphqlVariables(current, "UpdateUserBookRead")).toHaveLength(1);
    const inserted = graphqlVariables(current, "InsertUserBookRead");
    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.userBookRead).toMatchObject({
      progress_pages: 100,
      edition_id: EDITION.id,
    });
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
    expect(clock.nextDelay()).toBeNull();
    warn.mockRestore();
  });

  it("retries the position once on a stale echo, then re-enters the retry ladder", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    current = await echoHarness({
      [BOOK_ID]: { id: 6000, progress_pages: 10, edition_id: EDITION.id, edition: EDITION },
    });
    sync = makeSync(current, clock);
    await queue(sync);
    await clock.advance(60_000);

    const reads = graphqlVariables(current, "UpdateUserBookRead");
    expect(reads).toHaveLength(2);
    expect(reads[0]?.id).toBe(6000);
    expect(reads[1]?.id).toBe(6000);
    expect(graphqlRequests(current, "ReaderProgress")).toHaveLength(2);
    expect(current.sidecar.pending.has(UID_A)).toBe(true);
    expect(clock.nextDelay()).toBe(60_000);
    warn.mockRestore();
  });
});
