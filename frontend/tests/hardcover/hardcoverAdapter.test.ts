import { afterEach, describe, expect, it } from "vite-plus/test";

import { HARDCOVER_REDIRECT_PATH, HardcoverAdapter } from "../../../electron/main/hardcover";
import { buildRebuildDestinationsQuery } from "../../../electron/main/hardcoverConstants";
import { FakeHardcoverServer } from "../../../tests/support/hardcover/fakeHardcoverServer";
import {
  CLIENT_ID,
  adapterWithBrowser,
  fakeBrowser,
  harness,
  memorySecrets,
  memoryState,
  type Harness,
} from "./adapterHarness";
import { makeHardcoverStatus } from "../factories";

function meRequests(server: FakeHardcoverServer): number {
  return server
    .requestsFor("/v1/graphql")
    .filter((request) => (JSON.parse(request.body) as { query?: string }).query?.includes("me"))
    .length;
}

describe("HardcoverAdapter", () => {
  let current: Harness | null = null;

  afterEach(async () => {
    await current?.server.close();
    current = null;
  });

  it("starts off and persists the switch", async () => {
    current = await harness();
    expect(await current.adapter.status()).toEqual(
      makeHardcoverStatus({ writeHold: "unverified" }),
    );

    const enabled = await current.adapter.setEnabled(true);
    expect(enabled.enabled).toBe(true);
    expect((await current.adapter.status()).enabled).toBe(true);
  });

  it("signs in through the loopback listener and records the account", async () => {
    current = await harness({}, { enabled: true });
    const status = await current.adapter.signIn();

    expect(status).toEqual(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        username: "Reader",
        accountId: 101,
        verifiedAccountId: 101,
      }),
    );
    expect(current.secrets.stored?.accountId).toBe(101);
    expect(current.secrets.stored).not.toBeNull();
    expect(current.secrets.stored?.accessToken).toBe("hc_at_1");
    expect(current.secrets.stored?.refreshToken).toBe("hc_rt_1");

    const authorize = current.server.requestsFor("/oauth2/authorize")[0]!;
    const url = new URL(authorize.url, "http://127.0.0.1");
    expect(url.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toContain(HARDCOVER_REDIRECT_PATH);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toBe(
      "read:catalog read:library write:library read:me:content",
    );

    const token = current.server.requestsFor("/oauth2/token")[0]!;
    const tokenBody = new URLSearchParams(token.body);
    expect(tokenBody.get("grant_type")).toBe("authorization_code");
    expect(tokenBody.get("code")).toBe("fake-code");
    expect(tokenBody.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43,128}$/);

    const graphql = current.server.requestsFor("/v1/graphql")[0]!;
    expect(graphql.headers.authorization).toBe("Bearer hc_at_1");
  });

  it("rejects a callback whose state does not match", async () => {
    current = await harness({ callbackState: () => "tampered" }, { enabled: true });
    await expect(current.adapter.signIn()).rejects.toThrow(/state/i);
    expect(current.secrets.stored).toBeNull();
    expect((await current.adapter.status()).signedIn).toBe(false);
  });

  it("rejects a callback from the wrong issuer", async () => {
    current = await harness({ issuer: "https://evil.example" }, { enabled: true });
    await expect(current.adapter.signIn()).rejects.toThrow(/issuer/i);
    expect(current.secrets.stored).toBeNull();
  });

  it("refreshes an expired token and stores the rotated pair", async () => {
    current = await harness({}, { enabled: true });
    let now = Date.now();
    const state = current.state;
    const secrets = memorySecrets({
      accessToken: "expired",
      refreshToken: "hc_rt_1",
      expiresAt: now + 1,
      username: "Reader",
      accountId: 101,
    });
    // Seed the fake server with generation 1 tokens via a sign-in.
    await current.adapter.signIn();
    const stored = current.secrets.stored!;
    const adapter = new HardcoverAdapter({
      fetch: (input, init) => fetch(input, init),
      openExternal: fakeBrowser(),
      state,
      secrets,
      clientId: CLIENT_ID,
      now: () => now,
      endpoints: {
        authorizeUrl: `${current.server.baseUrl}/oauth2/authorize`,
        tokenUrl: `${current.server.baseUrl}/oauth2/token`,
        graphqlUrl: `${current.server.baseUrl}/v1/graphql`,
        issuer: current.server.issuer,
      },
    });
    now = stored.expiresAt + 1;

    const data = await adapter.graphql<{ me: { username: string } }>("query { me { username } }");
    expect(data.me.username).toBe("Reader");
    expect(secrets.stored?.refreshToken).toBe("hc_rt_2");
    expect(secrets.stored?.accessToken).toBe("hc_at_2");
    const refresh = current.server
      .requestsFor("/oauth2/token")
      .filter((request) => new URLSearchParams(request.body).get("grant_type") === "refresh_token");
    expect(refresh).toHaveLength(1);
  });

  it("treats a reused refresh token as a revoked sign-in", async () => {
    current = await harness({}, { enabled: true });
    await current.adapter.signIn();
    const state = current.state;
    const secrets = memorySecrets({
      accessToken: "expired",
      refreshToken: "hc_rt_0",
      expiresAt: 1,
      username: "Reader",
      accountId: 101,
    });
    const adapter = new HardcoverAdapter({
      fetch: (input, init) => fetch(input, init),
      openExternal: fakeBrowser(),
      state,
      secrets,
      clientId: CLIENT_ID,
      endpoints: {
        authorizeUrl: `${current.server.baseUrl}/oauth2/authorize`,
        tokenUrl: `${current.server.baseUrl}/oauth2/token`,
        graphqlUrl: `${current.server.baseUrl}/v1/graphql`,
        issuer: current.server.issuer,
      },
    });

    await expect(adapter.graphql("query { me { username } }")).rejects.toThrow(/expired|sign in/i);
    expect(secrets.stored).toBeNull();
    const status = await adapter.status();
    expect(status.signedIn).toBe(false);
    expect(status.error).toMatch(/sign in again/i);
  });

  it("returns to on and not signed in when the token is gone", async () => {
    const state = memoryState({ enabled: true, signedIn: true, username: "Reader" });
    const adapter = new HardcoverAdapter({
      fetch: (input, init) => fetch(input, init),
      openExternal: fakeBrowser(),
      state,
      secrets: memorySecrets(),
      clientId: CLIENT_ID,
    });

    const status = await adapter.status();
    expect(status).toMatchObject({ enabled: true, signedIn: false, username: null });
    expect(status.error).toMatch(/sign in again/i);
  });

  it("returns to on and not signed in when Hardcover revokes the sign-in", async () => {
    current = await harness({}, { enabled: true });
    await current.adapter.signIn();
    current.server.revoke();

    const status = await current.adapter.status();
    expect(status).toMatchObject({ enabled: true, signedIn: false, username: null });
    expect(status.error).toMatch(/sign in again/i);
    expect(current.secrets.stored).toBeNull();
  });

  it("returns to on and not signed in when the refresh token is reused", async () => {
    current = await harness({}, { enabled: true });
    await current.adapter.signIn();
    current.secrets.stored = {
      accessToken: "expired",
      refreshToken: "hc_rt_0",
      expiresAt: Date.now() - 1,
      username: "Reader",
      accountId: 101,
    };

    const status = await current.adapter.status();
    expect(status).toMatchObject({ enabled: true, signedIn: false, username: null });
    expect(status.error).toMatch(/sign in again/i);
    expect(current.secrets.stored).toBeNull();
  });

  it("probes at most once inside the status window", async () => {
    current = await harness({}, { enabled: true });
    await current.adapter.signIn();
    const before = meRequests(current.server);

    await current.adapter.status();
    await current.adapter.status();

    expect(meRequests(current.server)).toBe(before + 1);
  });

  it("refuses to sign in while the switch is off", async () => {
    current = await harness();
    await expect(current.adapter.signIn()).rejects.toThrow(/off/i);
    expect(current.server.requestsFor("/oauth2/authorize")).toHaveLength(0);
    expect(current.secrets.stored).toBeNull();
  });

  it("refuses GraphQL while the switch is off", async () => {
    current = await harness();
    current.secrets.stored = {
      accessToken: "hc_at_1",
      refreshToken: "hc_rt_1",
      expiresAt: Date.now() + 3_600_000,
      username: "Reader",
      accountId: 101,
    };

    await expect(current.adapter.graphql("query { me { username } }")).rejects.toThrow(/off/i);
    expect(current.server.requestsFor("/v1/graphql")).toHaveLength(0);
  });

  it("refuses batched GraphQL while the switch is off", async () => {
    current = await harness();
    current.secrets.stored = {
      accessToken: "hc_at_1",
      refreshToken: "hc_rt_1",
      expiresAt: Date.now() + 3_600_000,
      username: "Reader",
      accountId: 101,
    };

    await expect(
      current.adapter.graphqlReadOnlyPartial(buildRebuildDestinationsQuery(1), { b0: 101 }),
    ).rejects.toThrow(/off/i);
    expect(current.server.requestsFor("/v1/graphql")).toHaveLength(0);
  });

  it("stays silent on a status read while the switch is off", async () => {
    current = await harness({}, { enabled: false, signedIn: true, username: "Reader" });
    current.secrets.stored = {
      accessToken: "hc_at_1",
      refreshToken: "hc_rt_1",
      expiresAt: Date.now() + 3_600_000,
      username: "Reader",
      accountId: 101,
    };

    const status = await current.adapter.status();
    expect(status).toMatchObject({ enabled: false, signedIn: true });
    expect(meRequests(current.server)).toBe(0);
  });

  it("fails a 429 promptly without retrying", async () => {
    current = await harness({}, { enabled: true });
    await current.adapter.signIn();
    current.server.enqueueGraphql({ status: 429, headers: { "retry-after": "60" } });
    const before = current.server.requestsFor("/v1/graphql").length;

    await expect(current.adapter.graphql("query { me { username } }")).rejects.toThrow(/429/);
    expect(current.server.requestsFor("/v1/graphql")).toHaveLength(before + 1);
  });

  it("fails a 503 promptly without retrying", async () => {
    current = await harness({}, { enabled: true });
    await current.adapter.signIn();
    current.server.enqueueGraphql({ status: 503, body: "unavailable" });
    const before = current.server.requestsFor("/v1/graphql").length;

    await expect(current.adapter.graphql("query { me { username } }")).rejects.toThrow(/503/);
    expect(current.server.requestsFor("/v1/graphql")).toHaveLength(before + 1);
  });

  it("refuses to sign in when the build has no client id", async () => {
    const state = memoryState({ enabled: true });
    const adapter = new HardcoverAdapter({
      fetch: (input, init) => fetch(input, init),
      openExternal: () => {
        throw new Error("the browser must not open");
      },
      state,
      secrets: memorySecrets(),
      clientId: "REPLACE_WITH_HARDCOVER_CLIENT_ID",
    });

    await expect(adapter.signIn()).rejects.toThrow(/not configured in this build/i);
    const status = await adapter.status();
    expect(status.error).toMatch(/not configured in this build/i);
  });

  it("signs out without touching the switch and forgets the account cache", async () => {
    current = await harness({}, { enabled: true });
    await current.adapter.signIn();
    const status = await current.adapter.signOut();
    expect(status).toEqual(
      makeHardcoverStatus({
        enabled: true,
        accountId: 101,
        writeHold: "unverified",
      }),
    );
    expect(current.secrets.stored).toBeNull();
    expect(current.cacheClear.calls).toBe(1);
  });

  it("completes the local sign-out when forgetting the cache fails", async () => {
    current = await harness({}, { enabled: true });
    await current.adapter.signIn();
    current.cacheClear.fail = true;

    const status = await current.adapter.signOut();

    expect(status).toMatchObject({ enabled: true, signedIn: false, username: null });
    expect(current.secrets.stored).toBeNull();
  });

  it("keeps the verified account through a network failure during the probe", async () => {
    current = await harness({}, { enabled: true });
    await current.adapter.signIn();
    const offline = adapterWithBrowser(current, fakeBrowser(), () =>
      Promise.reject(new TypeError("fetch failed")),
    );

    const status = await offline.status();

    expect(status.signedIn).toBe(true);
    expect(status.verifiedAccountId).toBe(101);
    expect(status.writeHold).toBe("none");
    expect(status.error).toContain("Could not reach Hardcover to confirm the sign-in");
  });

  it("binds a legacy install without held work once the probe verifies it", async () => {
    current = await harness({}, { enabled: true });
    await current.adapter.signIn();
    // Model an upgrade: the stored binding and verified id never existed.
    current.state.current = {
      ...current.state.current,
      accountId: null,
      verifiedAccountId: null,
    };
    const stored = current.secrets.stored;
    if (stored === null) throw new Error("sign-in should have stored credentials");
    current.secrets.stored = { ...stored, accountId: null };
    const legacy = adapterWithBrowser(current, fakeBrowser());

    const status = await legacy.status();

    expect(status.verifiedAccountId).toBe(101);
    expect(status.accountId).toBe(101);
    expect(status.writeHold).toBe("none");
    expect(current.secrets.stored?.accountId).toBe(101);
  });

  it("records the account when me answers with a list", async () => {
    current = await harness({}, { enabled: true });
    current.server.enqueueGraphql({
      status: 200,
      body: JSON.stringify({ data: { me: [{ id: 101, username: "Reader" }] } }),
    });

    const status = await current.adapter.signIn();

    expect(status).toEqual(
      makeHardcoverStatus({
        enabled: true,
        signedIn: true,
        username: "Reader",
        accountId: 101,
        verifiedAccountId: 101,
      }),
    );
    expect(current.secrets.stored?.username).toBe("Reader");
  });

  it("adopts a renamed account without pausing when the id is stable", async () => {
    current = await harness({}, { enabled: true });
    await current.adapter.signIn();
    current.server.enqueueGraphql({
      status: 200,
      body: JSON.stringify({ data: { me: [{ id: 101, username: "Renamed" }] } }),
    });

    const status = await current.adapter.status();

    expect(status.username).toBe("Renamed");
    expect(status.error).toBeNull();
    expect(status.writeHold).toBe("none");
    expect(status.accountId).toBe(101);
    expect(status.verifiedAccountId).toBe(101);
    expect(current.secrets.stored?.username).toBe("Renamed");
  });

  it("pauses automatic writes when the probe answers with a different account id", async () => {
    current = await harness({}, { enabled: true });
    await current.adapter.signIn();
    const epochBefore = current.adapter.identityEpoch;
    current.server.enqueueGraphql({
      status: 200,
      body: JSON.stringify({ data: { me: [{ id: 202, username: "SomeoneElse" }] } }),
    });

    const status = await current.adapter.status();

    expect(status.verifiedAccountId).toBe(202);
    expect(status.writeHold).toBe("different_account");
    expect(status.error).toBeNull();
    expect(current.adapter.identityEpoch).toBe(epochBefore + 1);
    expect(await current.adapter.isAccountOwner()).toBe(false);
  });

  it("holds writes while the identity cannot be verified", async () => {
    current = await harness({}, { enabled: true });
    await current.adapter.signIn();
    current.server.enqueueGraphql({
      status: 200,
      body: JSON.stringify({ data: { me: [{ username: "Reader" }] } }),
    });

    const status = await current.adapter.status();

    expect(status.verifiedAccountId).toBeNull();
    expect(status.writeHold).toBe("unverified");
    expect(status.error).toContain("Could not verify which Hardcover account is signed in");
    expect(await current.adapter.isAccountOwner()).toBe(false);
    expect(current.secrets.stored).not.toBeNull();
  });

  it("keeps the account name null when me comes back empty", async () => {
    current = await harness({}, { enabled: true });
    current.server.enqueueGraphql({ status: 200, body: JSON.stringify({ data: { me: [] } }) });

    const status = await current.adapter.signIn();

    expect(status).toEqual(
      makeHardcoverStatus({ enabled: true, signedIn: true, writeHold: "unverified" }),
    );
    expect(current.secrets.stored?.username).toBeNull();
  });

  it("freshly verifies the rebuild destination outside the status probe window", async () => {
    current = await harness({}, { enabled: true });
    await current.adapter.signIn();
    await current.adapter.status();
    const before = meRequests(current.server);
    current.server.enqueueGraphql({
      status: 200,
      body: JSON.stringify({ data: { me: [{ id: 101, username: "Renamed" }] } }),
    });

    const destination = await current.adapter.verifyRebuildDestination();

    expect(destination).toEqual({ accountId: 101, username: "Renamed", deviceAccountId: 101 });
    expect(meRequests(current.server)).toBe(before + 1);
  });

  it("rejects rebuild verification on a failed fresh probe instead of using stale identity", async () => {
    current = await harness({}, { enabled: true });
    await current.adapter.signIn();
    current.server.enqueueGraphql({ status: 503, body: "unavailable" });

    await expect(current.adapter.verifyRebuildDestination()).rejects.toThrow(/confirm|503/i);
    expect(current.adapter.verifiedIdentity).toBe(101);
  });
});
