import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { HardcoverProgressSync } from "../../../electron/main/hardcoverProgress";
import { graphqlRequests, graphqlVariables, harness, UID_A, type Harness } from "./matchingHarness";
import { BOOK_ID, Clock, EDITION, baseOptions, makeSync, queue, settle } from "./progressHarness";

describe("Hardcover status guard", () => {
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
