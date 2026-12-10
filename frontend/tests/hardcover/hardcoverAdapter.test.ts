import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  HARDCOVER_REDIRECT_PATH,
  HardcoverAdapter,
  type HardcoverCredentials,
  type HardcoverSecretStore,
  type HardcoverStateStore,
  type HardcoverStatus,
} from "../../../electron/main/hardcover";
import { FakeHardcoverServer } from "./fakeHardcoverServer";

const CLIENT_ID = "fake-client-id";

function memoryState(
  initial: Partial<HardcoverStatus> = {},
): HardcoverStateStore & { current: HardcoverStatus } {
  const store = {
    current: {
      enabled: false,
      signedIn: false,
      username: null,
      error: null,
      ...initial,
    },
    async read(): Promise<HardcoverStatus> {
      return { ...store.current };
    },
    async setEnabled(enabled: boolean): Promise<HardcoverStatus> {
      store.current = { ...store.current, enabled };
      return { ...store.current };
    },
    async setSession(session: {
      signedIn: boolean;
      username: string | null;
      error: string | null;
    }): Promise<HardcoverStatus> {
      store.current = {
        ...store.current,
        signedIn: session.signedIn,
        username: session.username,
        error: session.error,
      };
      return { ...store.current };
    },
  };
  return store;
}

function memorySecrets(
  initial: HardcoverCredentials | null = null,
): HardcoverSecretStore & { stored: HardcoverCredentials | null } {
  const store = {
    stored: initial,
    async load(): Promise<HardcoverCredentials | null> {
      return store.stored;
    },
    async save(credentials: HardcoverCredentials): Promise<void> {
      store.stored = credentials;
    },
    async clear(): Promise<void> {
      store.stored = null;
    },
  };
  return store;
}

/** Drive the system-browser handoff the way a real browser would: fetch the
 * authorize URL, read its redirect, and open the loopback callback. */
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

interface Harness {
  server: FakeHardcoverServer;
  adapter: HardcoverAdapter;
  state: ReturnType<typeof memoryState>;
  secrets: ReturnType<typeof memorySecrets>;
}

async function harness(
  options: ConstructorParameters<typeof FakeHardcoverServer>[0] = {},
  stateInit: Partial<HardcoverStatus> = {},
): Promise<Harness> {
  const server = new FakeHardcoverServer(options);
  await server.listen();
  const state = memoryState(stateInit);
  const secrets = memorySecrets();
  const adapter = new HardcoverAdapter({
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
  });
  return { server, adapter, state, secrets };
}

describe("HardcoverAdapter", () => {
  let current: Harness | null = null;

  afterEach(async () => {
    await current?.server.close();
    current = null;
  });

  it("starts off and persists the switch", async () => {
    current = await harness();
    expect(await current.adapter.status()).toEqual({
      enabled: false,
      signedIn: false,
      username: null,
      error: null,
    });

    const enabled = await current.adapter.setEnabled(true);
    expect(enabled.enabled).toBe(true);
    expect(current.state.current.enabled).toBe(true);
  });

  it("signs in through the loopback listener and records the account", async () => {
    current = await harness();
    const status = await current.adapter.signIn();

    expect(status).toEqual({
      enabled: false,
      signedIn: true,
      username: "Reader",
      error: null,
    });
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
    current = await harness({ callbackState: () => "tampered" });
    await expect(current.adapter.signIn()).rejects.toThrow(/state/i);
    expect(current.secrets.stored).toBeNull();
    expect(current.state.current.signedIn).toBe(false);
  });

  it("rejects a callback from the wrong issuer", async () => {
    current = await harness({ issuer: "https://evil.example" });
    await expect(current.adapter.signIn()).rejects.toThrow(/issuer/i);
    expect(current.secrets.stored).toBeNull();
  });

  it("refreshes an expired token and stores the rotated pair", async () => {
    current = await harness();
    let now = Date.now();
    const state = current.state;
    const secrets = memorySecrets({
      accessToken: "expired",
      refreshToken: "hc_rt_1",
      expiresAt: now + 1,
      username: "Reader",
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
    current = await harness();
    await current.adapter.signIn();
    const state = current.state;
    const secrets = memorySecrets({
      accessToken: "expired",
      refreshToken: "hc_rt_0",
      expiresAt: 1,
      username: "Reader",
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
    expect(state.current.signedIn).toBe(false);
    expect(state.current.error).toMatch(/sign in again/i);
  });

  it("waits for Retry-After and retries a 429", async () => {
    current = await harness();
    await current.adapter.signIn();
    current.server.enqueueGraphql({ status: 429, headers: { "retry-after": "2" } });
    const delays: number[] = [];
    const adapter = new HardcoverAdapter({
      fetch: (input, init) => fetch(input, init),
      openExternal: fakeBrowser(),
      state: current.state,
      secrets: current.secrets,
      clientId: CLIENT_ID,
      sleep: async (ms) => {
        delays.push(ms);
      },
      endpoints: {
        authorizeUrl: `${current.server.baseUrl}/oauth2/authorize`,
        tokenUrl: `${current.server.baseUrl}/oauth2/token`,
        graphqlUrl: `${current.server.baseUrl}/v1/graphql`,
        issuer: current.server.issuer,
      },
    });

    const data = await adapter.graphql<{ me: { username: string } }>("query { me { username } }");
    expect(data.me.username).toBe("Reader");
    expect(delays).toEqual([2000]);
  });

  it("walks the retry ladder on repeated failures", async () => {
    current = await harness();
    await current.adapter.signIn();
    current.server.enqueueGraphql(
      ...Array.from({ length: 7 }, () => ({ status: 503, body: "unavailable" })),
    );
    const delays: number[] = [];
    const adapter = new HardcoverAdapter({
      fetch: (input, init) => fetch(input, init),
      openExternal: fakeBrowser(),
      state: current.state,
      secrets: current.secrets,
      clientId: CLIENT_ID,
      sleep: async (ms) => {
        delays.push(ms);
      },
      endpoints: {
        authorizeUrl: `${current.server.baseUrl}/oauth2/authorize`,
        tokenUrl: `${current.server.baseUrl}/oauth2/token`,
        graphqlUrl: `${current.server.baseUrl}/v1/graphql`,
        issuer: current.server.issuer,
      },
    });

    await expect(adapter.graphql("query { me { username } }")).rejects.toThrow(/failed/i);
    expect(delays).toEqual([60_000, 300_000, 900_000, 3_600_000, 21_600_000, 86_400_000]);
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
    expect(state.current.error).toMatch(/not configured in this build/i);
  });

  it("signs out without touching the switch", async () => {
    current = await harness({}, { enabled: true });
    await current.adapter.signIn();
    const status = await current.adapter.signOut();
    expect(status).toEqual({
      enabled: true,
      signedIn: false,
      username: null,
      error: null,
    });
    expect(current.secrets.stored).toBeNull();
  });
});
