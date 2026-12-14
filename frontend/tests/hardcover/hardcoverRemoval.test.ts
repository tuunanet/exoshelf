import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { HardcoverProgressSync } from "../../../electron/main/hardcoverProgress";
import {
  graphqlRequests,
  graphqlVariables,
  harness,
  seed,
  UID_A,
  type Harness,
  type HarnessOptions,
} from "./matchingHarness";
import { BOOK_ID, Clock, baseOptions, makeSync, queue, settle } from "./progressHarness";

async function cachedUserBook(current: Harness): Promise<Record<string, unknown> | null> {
  const state = (await current.sidecar.call("get_provider_match_state", {
    bookUid: UID_A,
    provider: "hardcover",
  })) as { userBook: Record<string, unknown> | null };
  return state.userBook;
}

describe("Hardcover removal suppression", () => {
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

  async function warmUp(options: HarnessOptions): Promise<void> {
    current = await harness(options);
    sync = makeSync(current, clock);
    await queue(sync);
    await clock.advance(60_000);
    expect(graphqlVariables(current, "UpdateUserBookRead")).toHaveLength(1);
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
  }

  async function queueTurn(percent: number): Promise<void> {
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

  it("does not re-insert a book removed from the shelf and holds its position across the retry ladder", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const options: HarnessOptions = baseOptions();
    await warmUp(options);

    options.library = {};
    options.reads = {};
    options.deadReadIds = [6000];
    await queueTurn(50);
    await clock.advance(60_000);

    expect(graphqlRequests(current, "InsertProgressUserBook")).toHaveLength(0);
    expect(await cachedUserBook(current)).toMatchObject({ removedOnSite: true });
    expect(current.sidecar.pending.has(UID_A)).toBe(true);

    for (const delay of [60_000, 300_000, 900_000, 3_600_000, 21_600_000, 86_400_000]) {
      await clock.advance(delay);
    }
    expect(graphqlRequests(current, "InsertProgressUserBook")).toHaveLength(0);
    expect(current.sidecar.pending.has(UID_A)).toBe(true);
    warn.mockRestore();
  });

  it("still inserts a book that was never shelved on its first progress", async () => {
    const options: HarnessOptions = {
      ...baseOptions(),
      library: {},
      reads: {},
    };
    current = await harness(options);
    sync = makeSync(current, clock);
    await queue(sync);
    await clock.advance(60_000);

    expect(graphqlRequests(current, "InsertProgressUserBook")).toHaveLength(1);
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
  });

  it("suppresses re-insertion when a new session first sees the removed entry", async () => {
    const options: HarnessOptions = baseOptions();
    await warmUp(options);
    sync.stop();

    options.library = {};
    options.reads = {};
    sync = makeSync(current, clock);
    await queueTurn(50);
    await clock.advance(60_000);

    expect(graphqlRequests(current, "InsertProgressUserBook")).toHaveLength(0);
    expect(await cachedUserBook(current)).toMatchObject({ removedOnSite: true });
    expect(current.sidecar.pending.has(UID_A)).toBe(true);
  });

  it("clears the marker on a deliberate status pick and syncs the held position", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const options: HarnessOptions = baseOptions();
    await warmUp(options);
    options.library = {};
    options.reads = {};
    options.deadReadIds = [6000];
    await queueTurn(50);
    await clock.advance(60_000);
    expect(await cachedUserBook(current)).toMatchObject({ removedOnSite: true });

    await current.matcher.setStatus({ bookUid: UID_A, status: "paused" });

    expect(graphqlVariables(current, "InsertStatusUserBook")[0]?.object).toMatchObject({
      book_id: BOOK_ID,
      status_id: 4,
    });
    expect(await cachedUserBook(current)).toMatchObject({
      status: "Paused",
      userBookId: 8100,
      removedOnSite: false,
    });

    sync.handleEvent("hardcover-changed", { bookUid: UID_A });
    await clock.advance(60_000);

    expect(graphqlRequests(current, "InsertProgressUserBook")).toHaveLength(0);
    expect(graphqlVariables(current, "InsertUserBookRead").at(-1)).toMatchObject({
      userBookId: 8100,
      userBookRead: { progress_pages: 200 },
    });
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
    warn.mockRestore();
  });

  it("still syncs a held position that matches the last page sent before removal", async () => {
    const options: HarnessOptions = baseOptions();
    await warmUp(options);
    options.library = {};
    options.reads = {};
    await current.matcher.readUserBook({ bookUid: UID_A, hardcoverBookId: BOOK_ID });
    expect(await cachedUserBook(current)).toMatchObject({ removedOnSite: true });

    await queueTurn(25);
    await clock.advance(60_000);
    expect(current.sidecar.pending.has(UID_A)).toBe(true);

    await current.matcher.setStatus({ bookUid: UID_A, status: "paused" });
    sync.handleEvent("hardcover-changed", { bookUid: UID_A });
    await clock.advance(60_000);

    expect(graphqlRequests(current, "InsertProgressUserBook")).toHaveLength(0);
    expect(graphqlVariables(current, "InsertUserBookRead").at(-1)).toMatchObject({
      userBookId: 8100,
      userBookRead: { progress_pages: 100 },
    });
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
  });

  it("clears the marker when rating inserts an unshelved entry", async () => {
    const options: HarnessOptions = {
      ...baseOptions(),
      library: {},
      reads: {},
    };
    current = await harness(options);
    sync = makeSync(current, clock);
    await current.sidecar.call("set_provider_match_user_book", {
      bookUid: UID_A,
      provider: "hardcover",
      userBookId: 5000,
      status: "Currently Reading",
    });
    await current.matcher.readUserBook({ bookUid: UID_A, hardcoverBookId: BOOK_ID });
    expect(await cachedUserBook(current)).toMatchObject({ removedOnSite: true });

    await current.matcher.setRating({ bookUid: UID_A, rating: 5 });

    expect(graphqlVariables(current, "InsertRatedUserBook")[0]?.object).toMatchObject({
      book_id: BOOK_ID,
      status_id: 1,
      rating: 5,
    });
    expect(await cachedUserBook(current)).toMatchObject({
      status: "Want to Read",
      removedOnSite: false,
    });
  });

  it("clears the marker on a re-match", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const options: HarnessOptions = baseOptions();
    await warmUp(options);
    options.library = {};
    options.reads = {};
    options.deadReadIds = [6000];
    await queueTurn(50);
    await clock.advance(60_000);
    expect(await cachedUserBook(current)).toMatchObject({ removedOnSite: true });

    seed(current, { id: BOOK_ID, title: "Dune", slug: "dune", editions: [] });
    await current.matcher.acceptMatch({ bookUid: UID_A, hardcoverBookId: BOOK_ID });

    expect(await cachedUserBook(current)).toMatchObject({ removedOnSite: false });

    sync.handleEvent("hardcover-changed", { bookUid: UID_A });
    await clock.advance(60_000);
    expect(graphqlVariables(current, "InsertProgressUserBook")).toHaveLength(1);
    expect(current.sidecar.pending.has(UID_A)).toBe(false);
    warn.mockRestore();
  });

  it("records the marker when a display read finds the stored entry gone, and clears it when it returns", async () => {
    const options: HarnessOptions = {
      ...baseOptions(),
      library: {},
      reads: {},
    };
    current = await harness(options);
    sync = makeSync(current, clock);
    await current.sidecar.call("set_provider_match_user_book", {
      bookUid: UID_A,
      provider: "hardcover",
      rating: 4.5,
      status: "Currently Reading",
      userBookId: 5000,
    });

    expect(
      await current.matcher.readUserBook({ bookUid: UID_A, hardcoverBookId: BOOK_ID }),
    ).toBeNull();
    expect(await cachedUserBook(current)).toMatchObject({ removedOnSite: true });

    options.library = { [BOOK_ID]: [{ id: 6000, rating: null, status: "Paused" }] };
    await current.matcher.readUserBook({ bookUid: UID_A, hardcoverBookId: BOOK_ID });
    expect(await cachedUserBook(current)).toMatchObject({
      removedOnSite: false,
      status: "Paused",
      userBookId: 6000,
    });
  });
});
