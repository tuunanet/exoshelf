import { afterEach, describe, expect, it } from "vite-plus/test";

import { HardcoverAdapter } from "../../../electron/main/hardcover";
import type { HardcoverStatus } from "../../../electron/main/hardcover";
import { UPDATE_USER_BOOK_STATUS_MUTATION } from "../../../electron/main/hardcoverConstants";
import { HardcoverProgressSync } from "../../../electron/main/hardcoverProgress";
import { FixtureHardcoverServer } from "../../../tests/support/hardcover/fixtureServer";
import type { HardcoverFixtureScenario } from "../../../tests/support/hardcover/fixtureState";
import {
  matchedLibraryScenario,
  minimalBookFixture,
} from "../../../tests/support/hardcover/fixtureScenarios";
import { fakeSidecar } from "./fakeSidecar";
import { Clock, settle } from "./progressHarness";
import { makeHardcoverStatus } from "../factories";

const UID = "a".repeat(32);
const FACTS = {
  hardcoverBookId: minimalBookFixture.id,
  slug: minimalBookFixture.slug,
  title: minimalBookFixture.title,
  authors: minimalBookFixture.authors,
  year: 1843,
  series: null,
  genres: [],
  rating: null,
  ratingsCount: null,
  edition: {
    id: 1001,
    format: "Hardcover",
    pages: 120,
    publisher: null,
    isbn13: null,
    isbn10: null,
    releaseYear: 1843,
  },
  editions: [
    {
      id: 1001,
      format: "Hardcover",
      pages: 120,
      publisher: null,
      isbn13: null,
      isbn10: null,
      releaseYear: 1843,
    },
  ],
};

describe("finish pushes against the fixture's live-like read model", () => {
  let server: FixtureHardcoverServer | null = null;
  let sync: HardcoverProgressSync | null = null;

  afterEach(async () => {
    sync?.stop();
    sync = null;
    await server?.close();
    server = null;
  });

  async function runFinish(
    scenario: HardcoverFixtureScenario,
    beforeSync?: (server: FixtureHardcoverServer, adapter: HardcoverAdapter) => Promise<void>,
  ) {
    server = new FixtureHardcoverServer({ scenario });
    await server.listen();
    const state: HardcoverStatus = makeHardcoverStatus({ enabled: true });
    let credentials: {
      accessToken: string;
      refreshToken: string;
      expiresAt: number;
      username: string | null;
      accountId: number | null;
    } | null = null;
    const adapter = new HardcoverAdapter({
      fetch: (input, init) => fetch(input, init),
      openExternal: (url: string) => {
        void (async () => {
          const authorize = await fetch(url, { redirect: "manual" });
          const location = authorize.headers.get("location");
          if (location) await fetch(location);
        })();
      },
      state: {
        async read() {
          return { ...state };
        },
        async setEnabled(enabled) {
          state.enabled = enabled;
          return { ...state };
        },
        async setSession(session) {
          Object.assign(state, { signedIn: session.signedIn, username: session.username });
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
    await beforeSync?.(server, adapter);

    const sidecar = fakeSidecar({
      match: { editionId: 1001, facts: FACTS },
      pending: [
        {
          bookUid: UID,
          provider: "hardcover",
          progressPercent: 100,
          queuedAt: "2026-12-29T00:00:00.000Z",
        },
      ],
    });
    const clock = new Clock();
    clock.now = Date.now();
    sync = new HardcoverProgressSync({
      graphql: (query, variables) => adapter.graphql(query, variables),
      sidecar,
      now: () => clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    await sync.start();
    await settle();
    await clock.advance(0);

    expect(sidecar.pending.has(UID)).toBe(false);
    return server.state.userBookFor(minimalBookFixture.id);
  }

  it("closes the existing open read on Mark as finished with one read and its start date kept", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const entry = await runFinish(matchedLibraryScenario);

    expect(entry?.statusId).toBe(3);
    expect(entry?.reads).toHaveLength(1);
    expect(entry?.reads[0]).toMatchObject({
      id: 7001,
      startedAt: "2026-01-01",
      finishedAt: today,
      progress: 100,
      progressPages: 120,
    });
  });

  it("finishes an unshelved matched book into one read without inventing a start date", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const entry = await runFinish({ ...matchedLibraryScenario, userBooks: [] });

    expect(entry?.statusId).toBe(3);
    expect(entry?.reads).toHaveLength(1);
    expect(entry?.reads[0]).toMatchObject({
      startedAt: null,
      finishedAt: today,
      progress: 100,
      progressPages: 120,
    });
  });

  it("finishes a Paused book into one Read read and overrides the remote status", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const scenario: HardcoverFixtureScenario = {
      books: [minimalBookFixture],
      userBooks: [
        {
          id: 5009,
          bookId: minimalBookFixture.id,
          editionId: 1001,
          status: "paused",
          reads: [
            {
              id: 7101,
              editionId: 1001,
              progressPages: 40,
              startedAt: "2026-12-01",
            },
          ],
        },
      ],
    };
    const entry = await runFinish(scenario);

    expect(entry?.statusId).toBe(3);
    expect(entry?.reads).toHaveLength(1);
    expect(entry?.reads[0]).toMatchObject({
      id: 7101,
      startedAt: "2026-12-01",
      finishedAt: today,
      progress: 100,
      progressPages: 120,
    });
  });

  it("updates an already-Read book's finished read on explicit finish instead of adding a second", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const scenario: HardcoverFixtureScenario = {
      books: [minimalBookFixture],
      userBooks: [
        {
          id: 5010,
          bookId: minimalBookFixture.id,
          editionId: 1001,
          status: "read",
          reads: [
            {
              id: 7201,
              editionId: 1001,
              progress: 100,
              progressPages: 90,
              startedAt: "2026-12-01",
              finishedAt: "2026-12-10",
            },
          ],
        },
      ],
    };
    const entry = await runFinish(scenario);

    expect(entry?.statusId).toBe(3);
    expect(entry?.reads).toHaveLength(1);
    expect(entry?.reads[0]).toMatchObject({
      id: 7201,
      startedAt: "2026-12-01",
      finishedAt: today,
      progressPages: 120,
    });
  });

  it("targets the read closed by a concurrent picker write instead of inserting a new read", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const scenario: HardcoverFixtureScenario = {
      books: [minimalBookFixture],
      userBooks: [
        {
          id: 5011,
          bookId: minimalBookFixture.id,
          editionId: 1001,
          status: "paused",
          reads: [
            {
              id: 7301,
              editionId: 1001,
              progressPages: 25,
              startedAt: "2026-12-02",
            },
          ],
        },
      ],
    };
    const entry = await runFinish(scenario, async (_server, adapter) => {
      await adapter.graphql(UPDATE_USER_BOOK_STATUS_MUTATION, {
        id: 5011,
        object: { status_id: 3 },
      });
    });

    expect(entry?.statusId).toBe(3);
    expect(entry?.reads).toHaveLength(1);
    expect(entry?.reads[0]).toMatchObject({
      id: 7301,
      startedAt: "2026-12-02",
      finishedAt: today,
      progressPages: 120,
    });
  });
});
