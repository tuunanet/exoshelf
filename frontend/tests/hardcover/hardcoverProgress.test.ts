import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { HardcoverProgressSync } from "../../../electron/main/hardcoverProgress";
import { graphqlRequests, graphqlVariables, harness, UID_A, type Harness } from "./matchingHarness";
import {
  BOOK_ID,
  Clock,
  EDITION,
  MATCH,
  baseOptions,
  makeSync,
  queue,
  settle,
} from "./progressHarness";

describe("Hardcover progress sync", () => {
  let current: Harness;
  let clock: Clock;
  let sync: HardcoverProgressSync;

  beforeEach(async () => {
    clock = new Clock();
    current = await harness(baseOptions());
    current.sidecar.pending.set(UID_A, {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 25,
      queuedAt: "2026-01-01T00:00:00.000Z",
    });
    sync = makeSync(current, clock);
  });

  /** Replace the default harness with one whose library entry has `status`. */
  async function seedStatus(status: string): Promise<void> {
    current = await harness({
      ...baseOptions(),
      library: { [BOOK_ID]: [{ id: 5000, rating: null, status }] },
    });
    sync = makeSync(current, clock);
  }

  /** Queue a fresh turn at `percent`, marking it as an explicit finish on 100. */
  async function queuePercent(percent: number): Promise<void> {
    current.sidecar.pending.set(UID_A, {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: percent,
      queuedAt: "2026-01-01T00:02:00.000Z",
    });
    sync.handleEvent("provider-progress-queued", {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: percent,
      finished: percent >= 100,
    });
    await settle();
  }

  afterEach(async () => {
    sync.stop();
    await current.server.close();
  });

  it("waits the quiet period, sends a page, and acknowledges the version", async () => {
    await queue(sync);
    expect(clock.nextDelay()).toBe(60_000);

    await clock.advance(59_999);
    expect(graphqlRequests(current, "UpdateUserBookRead")).toHaveLength(0);

    await clock.advance(1);
    const reads = graphqlVariables(current, "UpdateUserBookRead");
    expect(reads).toHaveLength(1);
    expect(reads[0]?.object).toEqual({ progress_pages: 100, edition_id: EDITION.id });
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
  });

  it("caps the wait at five minutes even while turns keep coming", async () => {
    await queue(sync);
    for (let elapsed = 0; elapsed < 270; elapsed += 30) {
      await clock.advance(30_000);
      await queue(sync);
    }
    await clock.advance(20_000);
    await queue(sync);
    expect(graphqlRequests(current, "UpdateUserBookRead")).toHaveLength(0);
    expect(clock.nextDelay()).toBe(10_000);

    await clock.advance(10_000);
    expect(graphqlRequests(current, "UpdateUserBookRead")).toHaveLength(1);
  });

  it("keeps a fifteen-second floor between sends", async () => {
    await queue(sync);
    await clock.advance(60_000);
    expect(graphqlRequests(current, "UpdateUserBookRead")).toHaveLength(1);

    current.sidecar.pending.set(UID_A, {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 100,
      queuedAt: "2026-01-01T00:01:00.000Z",
    });
    sync.handleEvent("provider-progress-queued", {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 100,
      finished: true,
    });
    await settle();
    expect(clock.nextDelay()).toBe(15_000);
    await clock.advance(14_999);
    expect(graphqlRequests(current, "UpdateUserBookRead")).toHaveLength(1);
    await clock.advance(1);
    expect(graphqlRequests(current, "UpdateUserBookRead")).toHaveLength(2);
  });

  it("caps a nearly-finished turn one page short of the edition", async () => {
    current.sidecar.pending.set(UID_A, {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 99.9,
      queuedAt: "2026-01-01T00:00:00.000Z",
    });
    sync.handleEvent("provider-progress-queued", {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 99.9,
      finished: false,
    });
    await settle();
    await clock.advance(60_000);

    expect(graphqlVariables(current, "UpdateUserBookRead")[0]?.object).toMatchObject({
      progress_pages: 399,
    });
  });

  it("uses the read edition's page count, not the matched edition's", async () => {
    current = await harness({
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
      library: { [BOOK_ID]: [{ id: 5000, rating: null, status: "Currently Reading" }] },
      reads: {
        [BOOK_ID]: {
          id: 6000,
          progress_pages: 10,
          edition_id: 12,
          edition: { ...EDITION, id: 12, pages: 500 },
        },
      },
    });
    sync = makeSync(current, clock);
    sync.handleEvent("provider-progress-queued", {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 25,
      finished: false,
    });
    await settle();
    await clock.advance(60_000);

    expect(graphqlVariables(current, "UpdateUserBookRead")[0]?.object).toMatchObject({
      progress_pages: 125,
      edition_id: 12,
    });
  });

  it("syncs status only for an audiobook edition", async () => {
    current = await harness({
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
      library: { [BOOK_ID]: [{ id: 5000, rating: null, status: "Want to Read" }] },
      reads: {
        [BOOK_ID]: {
          id: 6000,
          edition_id: 12,
          edition: { ...EDITION, id: 12, edition_format: "audiobook", pages: null },
        },
      },
    });
    sync = makeSync(current, clock);
    sync.handleEvent("provider-progress-queued", {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 25,
      finished: false,
    });
    await settle();
    await clock.advance(60_000);

    expect(graphqlRequests(current, "UpdateUserBookRead")).toHaveLength(0);
    expect(graphqlVariables(current, "UpdateUserBookStatus")[0]?.object).toMatchObject({
      status_id: 2,
    });
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
  });

  it("drains a finish left queued by a previous run at once", async () => {
    current.sidecar.pending.set(UID_A, {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 100,
      queuedAt: "2026-01-01T00:00:00.000Z",
    });
    await sync.start();
    await settle();

    expect(clock.nextDelay()).toBe(0);
    await clock.advance(0);
    expect(graphqlVariables(current, "UpdateUserBookRead")[0]?.object).toMatchObject({
      progress_pages: 400,
    });
    expect(graphqlVariables(current, "UpdateUserBookStatus")[0]?.object).toMatchObject({
      status_id: 3,
    });
  });

  it("returns to the quiet period once the close window expires", async () => {
    sync.handleEvent("reader-closed", { bookUid: UID_A });
    await clock.advance(10_001);

    current.sidecar.pending.set(UID_A, {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 50,
      queuedAt: "2026-01-01T00:00:11.000Z",
    });
    sync.handleEvent("provider-progress-queued", {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 50,
      finished: false,
    });
    await settle();
    expect(clock.nextDelay()).toBe(60_000);
  });

  it("skips a send when the computed page is unchanged", async () => {
    await queue(sync);
    await clock.advance(60_000);
    expect(graphqlRequests(current, "UpdateUserBookRead")).toHaveLength(1);

    current.sidecar.pending.set(UID_A, {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 25,
      queuedAt: "2026-01-01T00:01:00.000Z",
    });
    sync.handleEvent("provider-progress-queued", {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 25,
      finished: false,
    });
    await settle();
    await clock.advance(60_000);
    expect(graphqlRequests(current, "UpdateUserBookRead")).toHaveLength(1);
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
  });

  it("sends the last page and Read on Mark as finished, at once", async () => {
    current.sidecar.pending.set(UID_A, {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 100,
      queuedAt: "2026-01-01T00:00:00.000Z",
    });
    sync.handleEvent("provider-progress-queued", {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 100,
      finished: true,
    });
    await settle();
    expect(clock.nextDelay()).toBe(0);

    await clock.advance(0);
    const reads = graphqlVariables(current, "UpdateUserBookRead");
    expect(reads).toHaveLength(1);
    expect(reads[0]?.object).toMatchObject({ progress_pages: 400 });
    const statuses = graphqlVariables(current, "UpdateUserBookStatus");
    expect(statuses).toHaveLength(1);
    expect(statuses[0]?.object).toMatchObject({ status_id: 3, edition_id: EDITION.id });
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
  });

  it("keeps a failed turn queued and retries on the ladder", async () => {
    current.server.enqueueGraphql({ status: 503, body: "unavailable" });
    await queue(sync);
    await clock.advance(60_000);
    expect(current.sidecar.pending.has(UID_A)).toBe(true);
    expect(clock.nextDelay()).toBe(60_000);

    current.server.enqueueGraphql({ status: 503, body: "unavailable" });
    await clock.advance(60_000);
    expect(clock.nextDelay()).toBe(300_000);
    expect(current.sidecar.pending.has(UID_A)).toBe(true);
  });

  it("awaits Retry-After on 429 without consuming a ladder step", async () => {
    current.server.enqueueGraphql({ status: 429, headers: { "retry-after": "120" } });
    await queue(sync);
    await clock.advance(60_000);
    expect(clock.nextDelay()).toBe(120_000);

    current.server.enqueueGraphql({ status: 503, body: "unavailable" });
    await clock.advance(120_000);
    expect(clock.nextDelay()).toBe(60_000);
  });

  it("drains at once when the final save lands after reader close", async () => {
    sync.handleEvent("reader-closed", { bookUid: UID_A });
    await settle();

    sync.handleEvent("provider-progress-queued", {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 25,
      finished: false,
    });
    await settle();
    expect(clock.nextDelay()).toBe(0);

    await clock.advance(0);
    expect(graphqlRequests(current, "UpdateUserBookRead")).toHaveLength(1);
  });

  it("keeps a turn queued while the match is missing and drains it after the match arrives", async () => {
    current = await harness({
      sidecar: {
        match: null,
        pending: [
          {
            bookUid: UID_A,
            provider: "hardcover",
            progressPercent: 25,
            queuedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
      library: { [BOOK_ID]: [{ id: 5000, rating: null, status: "Currently Reading" }] },
      reads: {
        [BOOK_ID]: { id: 6000, edition_id: EDITION.id, edition: EDITION },
      },
    });
    sync = makeSync(current, clock);
    sync.handleEvent("provider-progress-queued", {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 25,
      finished: false,
    });
    await settle();
    await clock.advance(60_000);

    expect(current.sidecar.pending.has(UID_A)).toBe(true);
    expect(graphqlRequests(current, "UpdateUserBookRead")).toHaveLength(0);

    await current.sidecar.call("set_provider_match", {
      bookUid: UID_A,
      provider: "hardcover",
      editionId: EDITION.id,
      facts: MATCH.facts,
    });
    sync.handleEvent("hardcover-changed", { bookUid: UID_A });
    await settle();
    expect(clock.nextDelay()).toBe(0);

    await clock.advance(0);
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
    expect(graphqlRequests(current, "UpdateUserBookRead")).toHaveLength(1);
  });

  it("inserts an open read when the library entry has none", async () => {
    current = await harness({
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
      library: { [BOOK_ID]: [{ id: 5000, rating: null, status: "Currently Reading" }] },
    });
    sync = makeSync(current, clock);
    sync.handleEvent("provider-progress-queued", {
      bookUid: UID_A,
      provider: "hardcover",
      progressPercent: 25,
      finished: false,
    });
    await settle();
    await clock.advance(60_000);

    const inserted = graphqlVariables(current, "InsertUserBookRead");
    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.userBookRead).toMatchObject({
      progress_pages: 100,
      edition_id: EDITION.id,
    });
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
  });

  it("drains a turn left queued by a previous run on start", async () => {
    await sync.start();
    await settle();
    expect(clock.nextDelay()).toBe(60_000);
    await clock.advance(60_000);
    expect(graphqlRequests(current, "UpdateUserBookRead")).toHaveLength(1);
  });

  it("sends a Paused book the page position and no status", async () => {
    await seedStatus("Paused");
    await queue(sync);
    await clock.advance(60_000);

    expect(graphqlRequests(current, "UpdateUserBookStatus")).toHaveLength(0);
    const reads = graphqlVariables(current, "UpdateUserBookRead");
    expect(reads).toHaveLength(1);
    expect(reads[0]?.object).toMatchObject({ progress_pages: 100 });
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
  });

  it("sends a Did Not Finish book the page position and no status", async () => {
    await seedStatus("Did Not Finish");
    await queue(sync);
    await clock.advance(60_000);

    expect(graphqlRequests(current, "UpdateUserBookStatus")).toHaveLength(0);
    expect(graphqlVariables(current, "UpdateUserBookRead")[0]?.object).toMatchObject({
      progress_pages: 100,
    });
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
  });

  it("keeps a Read book Read and sends the page position", async () => {
    await seedStatus("Read");
    await queue(sync);
    await clock.advance(60_000);

    expect(graphqlRequests(current, "UpdateUserBookStatus")).toHaveLength(0);
    expect(graphqlVariables(current, "UpdateUserBookRead")[0]?.object).toMatchObject({
      progress_pages: 100,
    });
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
  });

  it("writes Read with the finish date over Paused on an explicit finish", async () => {
    await seedStatus("Paused");
    await queuePercent(100);
    expect(clock.nextDelay()).toBe(0);
    await clock.advance(0);

    const reads = graphqlVariables(current, "UpdateUserBookRead");
    expect(reads).toHaveLength(1);
    expect(reads[0]?.object).toMatchObject({ progress_pages: 400, finished_at: "1970-01-01" });
    const statuses = graphqlVariables(current, "UpdateUserBookStatus");
    expect(statuses).toHaveLength(1);
    expect(statuses[0]?.object).toMatchObject({ status_id: 3, edition_id: EDITION.id });
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
  });

  it("writes Read with the finish date over Did Not Finish on an explicit finish", async () => {
    await seedStatus("Did Not Finish");
    await queuePercent(100);
    expect(clock.nextDelay()).toBe(0);
    await clock.advance(0);

    expect(graphqlVariables(current, "UpdateUserBookRead")[0]?.object).toMatchObject({
      progress_pages: 400,
      finished_at: "1970-01-01",
    });
    expect(graphqlVariables(current, "UpdateUserBookStatus")[0]?.object).toMatchObject({
      status_id: 3,
    });
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
  });

  it("upgrades Want to Read to Currently Reading on the first progress", async () => {
    await seedStatus("Want to Read");
    await queue(sync);
    await clock.advance(60_000);

    const statuses = graphqlVariables(current, "UpdateUserBookStatus");
    expect(statuses).toHaveLength(1);
    expect(statuses[0]?.object).toMatchObject({ status_id: 2, edition_id: EDITION.id });
    expect(graphqlVariables(current, "UpdateUserBookRead")[0]?.object).toMatchObject({
      progress_pages: 100,
    });
  });

  it("adds an unshelved book as Currently Reading on the first progress", async () => {
    current = await harness({ ...baseOptions(), library: {} });
    sync = makeSync(current, clock);
    await queue(sync);
    await clock.advance(60_000);

    const inserted = graphqlVariables(current, "InsertProgressUserBook");
    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.object).toMatchObject({ book_id: BOOK_ID, status_id: 2 });
    expect(graphqlVariables(current, "InsertUserBookRead")[0]?.userBookRead).toMatchObject({
      progress_pages: 100,
    });
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
  });

  it("re-checks the remote status before the upgrade and respects a newer Paused", async () => {
    const options = {
      ...baseOptions(),
      library: { [BOOK_ID]: [{ id: 5000, rating: null, status: "Want to Read" }] },
    };
    current = await harness(options);
    sync = makeSync(current, clock);
    await queue(sync);
    await clock.advance(60_000);
    expect(graphqlVariables(current, "UpdateUserBookStatus")[0]?.object).toMatchObject({
      status_id: 2,
    });

    // The reader shelves the book as Paused on the site while the sync still
    // caches Want to Read.
    options.library[BOOK_ID]![0]!.status = "Paused";
    await queuePercent(50);
    await clock.advance(60_000);

    expect(graphqlRequests(current, "UpdateUserBookStatus")).toHaveLength(1);
    expect(graphqlRequests(current, "UpdateUserBookRead")).toHaveLength(2);
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
  });

  it("falls back to the cached status when the pre-write fetch fails and still pushes", async () => {
    const options = {
      ...baseOptions(),
      library: { [BOOK_ID]: [{ id: 5000, rating: null, status: "Want to Read" }] },
    };
    current = await harness(options);
    sync = makeSync(current, clock);
    await queue(sync);
    await clock.advance(60_000);
    expect(graphqlRequests(current, "UpdateUserBookStatus")).toHaveLength(1);

    options.library[BOOK_ID]![0]!.status = "Paused";
    current.server.enqueueGraphql({ status: 503, body: "unavailable" });
    await queuePercent(50);
    await clock.advance(60_000);

    // The cached Want to Read drove the upgrade and the position went out.
    expect(graphqlRequests(current, "UpdateUserBookStatus")).toHaveLength(2);
    expect(graphqlRequests(current, "UpdateUserBookRead")).toHaveLength(2);
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
  });
});
