import { HardcoverAdapter } from "../../../electron/main/hardcover";
import type {
  HardcoverCredentials,
  HardcoverSecretStore,
  HardcoverStateStore,
  HardcoverSession,
  HardcoverStatus,
} from "../../../electron/main/hardcover";
import { FakeHardcoverServer } from "../../../tests/support/hardcover/fakeHardcoverServer";
import { makeHardcoverStatus } from "../factories";

export const CLIENT_ID = "fake-client-id";

export function memoryState(
  initial: Partial<HardcoverStatus> = {},
): HardcoverStateStore & { current: HardcoverStatus } {
  const store = {
    current: makeHardcoverStatus(initial),
    /** True while the store models unowned held work (legacy prompt state). */
    heldWork: false,
    /** True once the reader declined the one-time ownership prompt. */
    declined: false,
    async read(): Promise<HardcoverStatus> {
      const { current } = store;
      const writeHold =
        current.verifiedAccountId === null
          ? "unverified"
          : current.accountId === null
            ? store.declined
              ? "legacy_declined"
              : store.heldWork
                ? "legacy_pending"
                : "unbound"
            : current.accountId === current.verifiedAccountId
              ? "none"
              : "different_account";
      return { ...current, writeHold };
    },
    async setEnabled(enabled: boolean): Promise<HardcoverStatus> {
      store.current = { ...store.current, enabled };
      return store.read();
    },
    async setSession(session: HardcoverSession): Promise<HardcoverStatus> {
      store.current = {
        ...store.current,
        signedIn: session.signedIn,
        username: session.username,
        error: session.error,
        ...(session.accountId === undefined ? {} : { verifiedAccountId: session.accountId }),
      };
      return store.read();
    },
    async confirmAccount(): Promise<HardcoverStatus> {
      store.current = {
        ...store.current,
        accountId: store.current.verifiedAccountId,
      };
      store.declined = false;
      return store.read();
    },
    async declineAccount(): Promise<HardcoverStatus> {
      store.declined = true;
      return store.read();
    },
  };
  return store;
}

export function memorySecrets(
  initial: HardcoverCredentials | null = null,
): HardcoverSecretStore & { stored: HardcoverCredentials | null } {
  const store = {
    stored: initial === null ? null : { ...initial },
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
export function fakeBrowser() {
  return (url: string): void => {
    void (async () => {
      const authorize = await fetch(url, { redirect: "manual" });
      const location = authorize.headers.get("location");
      if (!location) throw new Error("authorize did not redirect");
      await fetch(location);
    })();
  };
}

export interface Harness {
  server: FakeHardcoverServer;
  adapter: HardcoverAdapter;
  state: ReturnType<typeof memoryState>;
  secrets: ReturnType<typeof memorySecrets>;
  /** Records the sidecar-backed account-cache forgets; `fail` simulates an error. */
  cacheClear: { calls: number; fail: boolean };
}

export async function harness(
  options: ConstructorParameters<typeof FakeHardcoverServer>[0] = {},
  stateInit: Partial<HardcoverStatus> = {},
): Promise<Harness> {
  const server = new FakeHardcoverServer(options);
  await server.listen();
  const state = memoryState(stateInit);
  const secrets = memorySecrets();
  const cacheClear = { calls: 0, fail: false };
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
    clearAccountCache: async () => {
      cacheClear.calls += 1;
      if (cacheClear.fail) throw new Error("sidecar unavailable");
    },
  });
  return { server, adapter, state, secrets, cacheClear };
}

export function adapterWithBrowser(
  current: Harness,
  openExternal: (url: string) => void,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = (url, init) =>
    fetch(url, init),
): HardcoverAdapter {
  return new HardcoverAdapter({
    fetch: fetchImpl,
    openExternal,
    state: current.state,
    secrets: current.secrets,
    clientId: CLIENT_ID,
    endpoints: {
      authorizeUrl: `${current.server.baseUrl}/oauth2/authorize`,
      tokenUrl: `${current.server.baseUrl}/oauth2/token`,
      graphqlUrl: `${current.server.baseUrl}/v1/graphql`,
      issuer: current.server.issuer,
    },
  });
}
