import { HardcoverAdapter } from "../../../electron/main/hardcover";
import type {
  HardcoverCredentials,
  HardcoverSecretStore,
  HardcoverStateStore,
  HardcoverStatus,
} from "../../../electron/main/hardcover";
import { FakeHardcoverServer } from "../../../tests/support/hardcover/fakeHardcoverServer";

export const CLIENT_ID = "fake-client-id";

export function memoryState(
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

export function memorySecrets(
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
