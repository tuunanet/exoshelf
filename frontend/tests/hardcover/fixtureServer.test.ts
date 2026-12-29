import { afterEach, describe, expect, it } from "vite-plus/test";

import { HardcoverAdapter } from "../../../electron/main/hardcover";
import {
  INSERT_STATUS_USER_BOOK_MUTATION,
  INSERT_USER_BOOK_READ_MUTATION,
  REBUILD_DESTINATION_QUERY,
  UPDATE_USER_BOOK_STATUS_MUTATION,
  buildRebuildDestinationsQuery,
} from "../../../electron/main/hardcoverConstants";
import { HardcoverMatcher } from "../../../electron/main/hardcoverMatching";
import type { HardcoverStatus } from "../../../electron/main/hardcover";
import { FixtureHardcoverServer } from "../../../tests/support/hardcover/fixtureServer";
import {
  coreHardcoverScenario,
  matchedLibraryScenario,
  minimalBookFixture,
  minimalManualFixture,
} from "../../../tests/support/hardcover/fixtureScenarios";
import { fakeSidecar } from "./fakeSidecar";
import { makeHardcoverStatus } from "../factories";

const BOOK_UID = "a".repeat(32);

function memoryState(): HardcoverStatus {
  return makeHardcoverStatus({ enabled: true });
}

function fakeBrowser() {
  return (url: string): void => {
    void (async () => {
      const authorize = await fetch(url, { redirect: "manual" });
      const location = authorize.headers.get("location");
      if (!location) throw new Error("authorize did not redirect");
      await fetch(location);
    })();
  };
}

describe("fixture-backed Hardcover server", () => {
  let server: FixtureHardcoverServer | null = null;

  afterEach(async () => {
    await server?.close();
    server = null;
  });

  async function harness(scenario = coreHardcoverScenario) {
    server = new FixtureHardcoverServer({ scenario });
    await server.listen();
    const state = memoryState();
    let credentials: {
      accessToken: string;
      refreshToken: string;
      expiresAt: number;
      username: string | null;
      accountId: number | null;
    } | null = null;
    const adapter = new HardcoverAdapter({
      fetch: (input, init) => fetch(input, init),
      openExternal: fakeBrowser(),
      state: {
        async read() {
          return { ...state };
        },
        async setEnabled(enabled) {
          state.enabled = enabled;
          return { ...state };
        },
        async setSession(session) {
          state.signedIn = session.signedIn;
          state.username = session.username;
          state.error = session.error;
          if (session.accountId !== undefined) state.verifiedAccountId = session.accountId;
          return { ...state };
        },
        async confirmAccount() {
          return { ...state };
        },
        async declineAccount() {
          return { ...state };
        },
      },
      secrets: {
        async load() {
          return credentials;
        },
        async save(next) {
          credentials = next;
        },
        async clear() {
          credentials = null;
        },
      },
      clientId: "fake-client-id",
      endpoints: {
        authorizeUrl: `${server.baseUrl}/oauth2/authorize`,
        tokenUrl: `${server.baseUrl}/oauth2/token`,
        graphqlUrl: `${server.baseUrl}/v1/graphql`,
        issuer: server.baseUrl,
      },
    });
    await adapter.signIn();
    const sidecar = fakeSidecar();
    const matcher = new HardcoverMatcher({
      graphql: (query, variables) => adapter.graphql(query, variables),
      fetch: (input, init) => fetch(input, init),
      sidecar,
      now: () => Date.parse("2026-02-01T00:00:00Z"),
    });
    return { server, adapter, matcher, sidecar, state };
  }

  it("fails unknown GraphQL operations loudly", () => {
    const state = new FixtureHardcoverServer({ scenario: coreHardcoverScenario }).state;
    const reply = state.respond({ query: "query UnknownOp { nope }" }, "http://127.0.0.1");
    expect(reply.body).toMatchObject({
      errors: [{ message: expect.stringContaining("unsupported operation UnknownOp") }],
    });
  });

  it("fails one targeted destination lookup without hiding other books", async () => {
    const current = await harness();
    current.server.failNextOperation("RebuildDestination", 999);

    await expect(
      current.adapter.graphql(REBUILD_DESTINATION_QUERY, { bookId: minimalBookFixture.id }),
    ).resolves.toBeDefined();
    await expect(
      current.adapter.graphql(REBUILD_DESTINATION_QUERY, { bookId: 999 }),
    ).rejects.toThrow(/503/);
    await expect(
      current.adapter.graphql(REBUILD_DESTINATION_QUERY, { bookId: 999 }),
    ).resolves.toBeDefined();
  });

  it("answers a batched destination lookup with one alias per book", async () => {
    const current = await harness(matchedLibraryScenario);

    const response = await current.adapter.graphqlReadOnlyPartial(
      buildRebuildDestinationsQuery(2),
      {
        b0: minimalBookFixture.id,
        b1: 999,
      },
    );

    const me = (response.data as { me: Array<Record<string, unknown>> }).me[0]!;
    expect(me.b0).toHaveLength(1);
    expect(me.b1).toEqual([]);
  });

  it("fails one alias of a batched lookup without hiding the other books", async () => {
    const current = await harness(matchedLibraryScenario);
    current.server.failNextOperation("RebuildDestinations", 999);

    const response = await current.adapter.graphqlReadOnlyPartial(
      buildRebuildDestinationsQuery(2),
      {
        b0: minimalBookFixture.id,
        b1: 999,
      },
    );

    const me = (response.data as { me: Array<Record<string, unknown>> }).me[0]!;
    expect(me.b0).toHaveLength(1);
    expect(me.b1).toBeNull();
    expect(response.errors).toEqual([
      expect.objectContaining({
        message: expect.stringContaining("fixture"),
        path: ["me", "b1"],
      }),
    ]);
  });

  it("fails a whole batched lookup when the failure targets no book", async () => {
    const current = await harness(matchedLibraryScenario);
    current.server.failNextOperation("RebuildDestinations");

    await expect(
      current.adapter.graphqlReadOnlyPartial(buildRebuildDestinationsQuery(2), {
        b0: minimalBookFixture.id,
        b1: 999,
      }),
    ).rejects.toThrow(/503/);
  });

  it("matches by ISBN and accepts the linked book", async () => {
    const current = await harness();
    const outcome = await current.matcher.matchBook({
      bookUid: BOOK_UID,
      isbn: "978-3-16-148410-0",
      title: minimalBookFixture.title,
      author: "Ada Lovelace",
    });

    expect(outcome).toEqual({ outcome: "linked" });
    const stored = (await current.sidecar.call("get_provider_match_state", {
      bookUid: BOOK_UID,
      provider: "hardcover",
    })) as { match: { facts: { hardcoverBookId: number; editions: unknown[] } } };
    expect(stored.match.facts.hardcoverBookId).toBe(minimalBookFixture.id);
    expect(stored.match.facts.editions).toHaveLength(2);
  });

  it("reads, rates, and updates the seeded library entry", async () => {
    const current = await harness(matchedLibraryScenario);
    await current.matcher.matchBook({
      bookUid: BOOK_UID,
      isbn: "978-3-16-148410-0",
      title: minimalBookFixture.title,
      author: "Ada Lovelace",
    });
    const read = await current.matcher.readUserBook({
      bookUid: BOOK_UID,
      hardcoverBookId: minimalBookFixture.id,
    });
    expect(read).toMatchObject({
      rating: 4,
      status: "Currently Reading",
      userBookId: 5001,
      progressPages: 30,
      editionId: 1001,
    });

    await current.matcher.setRating({ bookUid: BOOK_UID, rating: 4.5 });
    await current.matcher.setStatus({ bookUid: BOOK_UID, status: "paused" });

    const entry = current.server.state.userBookFor(minimalBookFixture.id);
    expect(entry?.rating).toBe(4.5);
    expect(entry?.statusId).toBe(4);
  });

  it("removes and re-inserts a library entry through the server state", async () => {
    const current = await harness(matchedLibraryScenario);
    await current.matcher.matchBook({
      bookUid: BOOK_UID,
      isbn: "978-3-16-148410-0",
      title: minimalBookFixture.title,
      author: "Ada Lovelace",
    });
    current.server.state.removeUserBooks(minimalBookFixture.id);
    expect(
      await current.matcher.readUserBook({
        bookUid: BOOK_UID,
        hardcoverBookId: minimalBookFixture.id,
      }),
    ).toBeNull();
    const inserted = await current.matcher.setRating({ bookUid: BOOK_UID, rating: 5 });
    expect(inserted).toMatchObject({ rating: 5, status: "Want to Read" });
    expect(current.server.state.snapshot().userBooks).toHaveLength(1);
  });

  it("closes the newest open read on Read and starts a fresh dated read on Reading", async () => {
    const current = await harness(matchedLibraryScenario);
    const today = new Date().toISOString().slice(0, 10);

    await current.adapter.graphql(UPDATE_USER_BOOK_STATUS_MUTATION, {
      id: 5001,
      object: { status_id: 3 },
    });
    let entry = current.server.state.userBookFor(minimalBookFixture.id);
    expect(entry?.reads).toHaveLength(1);
    expect(entry?.reads[0]).toMatchObject({
      id: 7001,
      startedAt: "2026-01-01",
      finishedAt: today,
      progressPages: 120,
      progress: 100,
    });

    await current.adapter.graphql(UPDATE_USER_BOOK_STATUS_MUTATION, {
      id: 5001,
      object: { status_id: 1 },
    });
    entry = current.server.state.userBookFor(minimalBookFixture.id);
    expect(entry?.reads).toHaveLength(1);

    await current.adapter.graphql(UPDATE_USER_BOOK_STATUS_MUTATION, {
      id: 5001,
      object: { status_id: 2 },
    });
    entry = current.server.state.userBookFor(minimalBookFixture.id);
    expect(entry?.reads).toHaveLength(2);
    expect(entry?.reads[1]).toMatchObject({ startedAt: today, finishedAt: null });
    expect(entry?.reads[0]).toMatchObject({ id: 7001, startedAt: "2026-01-01", finishedAt: today });
  });

  it("dates only Reading and Read inserts and keeps read echoes honest", async () => {
    const current = await harness();
    const today = new Date().toISOString().slice(0, 10);

    const inserted = await current.adapter.graphql<{
      insert_user_book: { id: number };
    }>(INSERT_STATUS_USER_BOOK_MUTATION, {
      object: { book_id: minimalBookFixture.id, status_id: 2, edition_id: 1001 },
    });
    const userBookId = inserted.insert_user_book.id;
    expect(current.server.state.userBookFor(minimalBookFixture.id)?.reads).toHaveLength(1);
    expect(current.server.state.userBookFor(minimalBookFixture.id)?.reads[0]).toMatchObject({
      startedAt: today,
      finishedAt: null,
    });

    await current.adapter.graphql(INSERT_STATUS_USER_BOOK_MUTATION, {
      object: { book_id: minimalManualFixture.id, status_id: 1, edition_id: 2001 },
    });
    expect(current.server.state.userBookFor(minimalManualFixture.id)?.reads).toEqual([]);

    const echo = await current.adapter.graphql<{
      insert_user_book_read: { user_book_read: Record<string, unknown> };
    }>(INSERT_USER_BOOK_READ_MUTATION, { userBookId, userBookRead: {} });
    expect(echo.insert_user_book_read.user_book_read).toMatchObject({
      started_at: null,
      finished_at: null,
    });
  });

  it("can land a write and lose its response for retry journeys", async () => {
    const current = await harness();
    current.server.landThenFailNextOperation("InsertStatusUserBook");

    await expect(
      current.adapter.graphql(INSERT_STATUS_USER_BOOK_MUTATION, {
        object: { book_id: minimalBookFixture.id, status_id: 2, edition_id: 1001 },
      }),
    ).rejects.toThrow(/503/);

    const entries = current.server.state
      .userBooksOf(101)
      .filter((userBook) => userBook.bookId === minimalBookFixture.id);
    expect(entries).toHaveLength(1);
  });
});
