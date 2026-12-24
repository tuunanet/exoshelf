import { describe, expect, it } from "vite-plus/test";

import { HardcoverAdapter, HardcoverProgressSync } from "../../../electron/main/hardcover";
import { HardcoverRebuildPlanner } from "../../../electron/main/hardcoverRebuild";
import { FixtureHardcoverServer } from "../../../tests/support/hardcover/fixtureServer";
import { duneFixture } from "../../../tests/support/hardcover/fixtureScenarios";
import { CLIENT_ID, fakeBrowser, memorySecrets, memoryState } from "./adapterHarness";
import { fakeSidecar } from "./fakeSidecar";
import { baseOptions, Clock, settle } from "./progressHarness";
import { evidence, harness } from "./rebuildFixtures";

function adapterFor(
  server: FixtureHardcoverServer,
  state: ReturnType<typeof memoryState>,
  secrets: ReturnType<typeof memorySecrets>,
  onIdentityChanged?: () => void,
): HardcoverAdapter {
  return new HardcoverAdapter({
    fetch: (input, init) => fetch(input, init),
    openExternal: fakeBrowser(),
    state,
    secrets,
    clientId: CLIENT_ID,
    endpoints: {
      authorizeUrl: `${server.baseUrl}/oauth2/authorize`,
      tokenUrl: `${server.baseUrl}/oauth2/token`,
      graphqlUrl: `${server.baseUrl}/v1/graphql`,
      issuer: server.baseUrl,
    },
    ...(onIdentityChanged === undefined ? {} : { onIdentityChanged }),
  });
}

describe("Hardcover rebuild preview isolation", () => {
  it("restarted preview verification does not drain owned pending progress", async () => {
    const server = new FixtureHardcoverServer({
      scenario: {
        books: [duneFixture],
        accounts: [
          {
            id: 101,
            username: "Reader",
            userBooks: [
              {
                id: 5000,
                bookId: duneFixture.id,
                editionId: 11,
                status: "reading",
                rating: null,
                reads: [
                  {
                    id: 6000,
                    editionId: 11,
                    progressPages: 10,
                    startedAt: "2026-01-01",
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    await server.listen();
    const state = memoryState({ enabled: true });
    const secrets = memorySecrets();
    const initial = adapterFor(server, state, secrets);
    await initial.signIn();
    state.current = {
      ...state.current,
      syncChoice: {
        accountId: 101,
        choice: "future_only",
        consentedAt: "2025-01-01T00:00:00.000Z",
      },
    };
    const sidecar = fakeSidecar(baseOptions().sidecar);
    const clock = new Clock();
    let progress: HardcoverProgressSync | null = null;
    const restarted = adapterFor(server, state, secrets, () => progress?.handleIdentityChanged());
    progress = new HardcoverProgressSync({
      graphql: (query, variables) => restarted.graphql(query, variables),
      sidecar,
      now: () => clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      identity: {
        epoch: () => restarted.identityEpoch,
        isOwner: () => restarted.isAccountOwner(),
        consent: () => restarted.futureOnlyConsent(),
      },
    });
    server.clearRequests();
    const before = JSON.stringify({
      state: state.current,
      secrets: secrets.stored,
      pending: [...sidecar.pending.entries()],
    });

    try {
      await expect(restarted.verifyRebuildDestination()).resolves.toMatchObject({
        accountId: 101,
        deviceAccountId: 101,
      });
      await clock.advance(0);
      await settle();

      const mutations = server
        .graphqlBodies()
        .filter((body) => /^\s*mutation\s+\w+/.test(body.query));
      expect(mutations).toEqual([]);
      expect(
        JSON.stringify({
          state: state.current,
          secrets: secrets.stored,
          pending: [...sidecar.pending.entries()],
        }),
      ).toBe(before);
    } finally {
      progress.stop();
      await server.close();
    }
  });

  it("expired preview verification does not refresh tokens or rewrite session", async () => {
    const server = new FixtureHardcoverServer({
      scenario: {
        books: [duneFixture],
        accounts: [{ id: 101, username: "Reader", userBooks: [] }],
      },
    });
    await server.listen();
    const state = memoryState({ enabled: true });
    const secrets = memorySecrets();
    const adapter = adapterFor(server, state, secrets);
    await adapter.signIn();
    const expired = { ...secrets.stored!, expiresAt: 0 };
    secrets.stored = expired;
    const stateBefore = JSON.stringify(state.current);
    server.clearRequests();

    try {
      await expect(adapter.verifyRebuildDestination()).resolves.toMatchObject({
        accountId: 101,
        deviceAccountId: 101,
      });

      expect(secrets.stored).toEqual(expired);
      expect(JSON.stringify(state.current)).toBe(stateBefore);
      const refreshes = server
        .requestsFor("/oauth2/token")
        .filter(
          (request) => new URLSearchParams(request.body).get("grant_type") === "refresh_token",
        );
      expect(refreshes).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("binding confirmation invalidates a stored preview without advancing identity epoch", async () => {
    const server = new FixtureHardcoverServer({
      scenario: {
        books: [duneFixture],
        accounts: [{ id: 101, username: "Reader", userBooks: [] }],
      },
    });
    await server.listen();
    const state = memoryState({ enabled: true });
    const secrets = memorySecrets();
    const initial = adapterFor(server, state, secrets);
    await initial.signIn();
    state.current = { ...state.current, accountId: null };
    let planner: HardcoverRebuildPlanner | null = null;
    const adapter = adapterFor(server, state, secrets, () => planner?.invalidate());
    const { deps } = harness([evidence()]);
    deps.verifyDestination = () => adapter.verifyRebuildDestination();
    deps.verifiedAccountId = () => adapter.verifiedIdentity;
    deps.identityEpoch = () => adapter.identityEpoch;
    deps.destinationActive = async (accountId, deviceAccountId) => {
      const current = await state.read();
      return (
        current.enabled &&
        current.signedIn &&
        current.verifiedAccountId === accountId &&
        current.accountId === deviceAccountId
      );
    };
    planner = new HardcoverRebuildPlanner(deps);

    try {
      const preview = await planner.preview({});
      const epoch = adapter.identityEpoch;
      await adapter.confirmAccount();

      expect(adapter.identityEpoch).toBe(epoch);
      expect(planner.cancel(preview.previewId)).toBe("stale");
    } finally {
      await server.close();
    }
  });
});
