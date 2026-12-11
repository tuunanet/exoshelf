import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { HardcoverProgressSync } from "../../../electron/main/hardcoverProgress";
import { graphqlRequests, graphqlVariables, harness, UID_A, type Harness } from "./matchingHarness";

const BOOK_ID = 777;
const EDITION = {
  id: 11,
  edition_format: "Hardcover",
  pages: 400,
  reading_format_id: 1,
  audio_seconds: null,
};
const MATCH = {
  editionId: EDITION.id,
  facts: {
    hardcoverBookId: BOOK_ID,
    slug: "dune",
    title: "Dune",
    authors: ["Frank Herbert"],
    year: 1965,
    series: null,
    genres: [],
    rating: null,
    ratingsCount: null,
    edition: {
      id: EDITION.id,
      format: "Hardcover",
      pages: EDITION.pages,
      publisher: null,
      isbn13: null,
      isbn10: null,
      releaseYear: 1965,
    },
    editions: [
      {
        id: EDITION.id,
        format: "Hardcover",
        pages: EDITION.pages,
        publisher: null,
        isbn13: null,
        isbn10: null,
        releaseYear: 1965,
      },
    ],
  },
  coverPath: null,
};

interface ManualTimer {
  at: number;
  fn: () => void;
}

class Clock {
  now = 0;
  private nextId = 1;
  private readonly timers = new Map<number, ManualTimer>();

  readonly setTimer = (fn: () => void, ms: number): unknown => {
    const id = this.nextId++;
    this.timers.set(id, { at: this.now + ms, fn });
    return id;
  };

  readonly clearTimer = (handle: unknown): void => {
    this.timers.delete(handle as number);
  };

  nextDelay(): number | null {
    const timed = [...this.timers.values()].map((timer) => timer.at);
    if (timed.length === 0) return null;
    return Math.min(...timed) - this.now;
  }

  async advance(ms: number): Promise<void> {
    this.now += ms;
    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= this.now)
        .sort((a, b) => a[1].at - b[1].at);
      if (due.length === 0) break;
      for (const [id, timer] of due) {
        this.timers.delete(id);
        timer.fn();
      }
      await settle();
    }
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 15));
}

function makeSync(current: Harness, clock: Clock): HardcoverProgressSync {
  return new HardcoverProgressSync({
    graphql: (query, variables) => current.adapter.graphql(query, variables),
    sidecar: current.sidecar,
    now: () => clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
}

function baseOptions() {
  return {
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
    library: {
      [BOOK_ID]: [{ id: 5000, rating: null, status: "Currently Reading" }],
    },
    reads: {
      [BOOK_ID]: {
        id: 6000,
        progress_pages: 10,
        edition_id: EDITION.id,
        edition: EDITION,
      },
    },
  };
}

async function queue(sync: HardcoverProgressSync, finished = false): Promise<void> {
  sync.handleEvent("provider-progress-queued", {
    bookUid: UID_A,
    provider: "hardcover",
    progressPercent: 25,
    finished,
  });
  await settle();
}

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

  afterEach(async () => {
    sync.stop();
    await current.server.close();
  });

  it("waits the quiet period, sends a page, and acknowledges the version", async () => {
    await queue(sync);
    expect(clock.nextDelay()).toBe(60_000);

    await clock.advance(59_999);
    expect(graphqlRequests(current, "UpsertUserBookRead")).toHaveLength(0);

    await clock.advance(1);
    const reads = graphqlVariables(current, "UpsertUserBookRead");
    expect(reads).toHaveLength(1);
    expect(reads[0]?.datesRead).toEqual([{ progress_pages: 100, edition_id: EDITION.id }]);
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
    expect(graphqlRequests(current, "UpsertUserBookRead")).toHaveLength(0);
    expect(clock.nextDelay()).toBe(10_000);

    await clock.advance(10_000);
    expect(graphqlRequests(current, "UpsertUserBookRead")).toHaveLength(1);
  });

  it("keeps a fifteen-second floor between sends", async () => {
    await queue(sync);
    await clock.advance(60_000);
    expect(graphqlRequests(current, "UpsertUserBookRead")).toHaveLength(1);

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
    expect(graphqlRequests(current, "UpsertUserBookRead")).toHaveLength(1);
    await clock.advance(1);
    expect(graphqlRequests(current, "UpsertUserBookRead")).toHaveLength(2);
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

    expect(graphqlVariables(current, "UpsertUserBookRead")[0]?.datesRead).toMatchObject([
      { progress_pages: 399 },
    ]);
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

    expect(graphqlVariables(current, "UpsertUserBookRead")[0]?.datesRead).toMatchObject([
      { progress_pages: 125, edition_id: 12 },
    ]);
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

    expect(graphqlRequests(current, "UpsertUserBookRead")).toHaveLength(0);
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
    expect(graphqlVariables(current, "UpsertUserBookRead")[0]?.datesRead).toMatchObject([
      { progress_pages: 400 },
    ]);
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
    expect(graphqlRequests(current, "UpsertUserBookRead")).toHaveLength(1);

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
    expect(graphqlRequests(current, "UpsertUserBookRead")).toHaveLength(1);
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
    const reads = graphqlVariables(current, "UpsertUserBookRead");
    expect(reads).toHaveLength(1);
    expect(reads[0]?.datesRead).toMatchObject([{ progress_pages: 400 }]);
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
    expect(graphqlRequests(current, "UpsertUserBookRead")).toHaveLength(1);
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
    expect(graphqlRequests(current, "UpsertUserBookRead")).toHaveLength(0);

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
    expect(graphqlRequests(current, "UpsertUserBookRead")).toHaveLength(1);
  });

  it("drains a turn left queued by a previous run on start", async () => {
    await sync.start();
    await settle();
    expect(clock.nextDelay()).toBe(60_000);
    await clock.advance(60_000);
    expect(graphqlRequests(current, "UpsertUserBookRead")).toHaveLength(1);
  });
});
