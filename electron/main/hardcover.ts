import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";

/**
 * The Hardcover adapter (ADR 0025): the Electron main process is the only
 * component that speaks HTTP. It owns Authorization Code + PKCE sign-in
 * through the system browser and a one-shot loopback listener, the opaque
 * token pair, single-flight refresh, and the GraphQL requests later slices
 * build on. Tokens go through the injected secret store (`safeStorage` in
 * production, memory when no OS key store exists); the sidecar only stores
 * the per-device switch and sign-in state.
 */

/**
 * The registered Hardcover public client id. It is public and safe to commit;
 * there is no client secret. Tests inject a fake id through the adapter's
 * clientId seam. A build without a configured id refuses sign-in with a clear
 * error instead of starting a broken flow.
 */
export const HARDCOVER_CLIENT_ID = "21cd0c12-265c-40fe-9ab8-cb85a6b2a8dc";

/** The path registered for the loopback redirect; the port is random. */
export const HARDCOVER_REDIRECT_PATH = "/hardcover/callback";

export interface HardcoverEndpoints {
  authorizeUrl: string;
  tokenUrl: string;
  graphqlUrl: string;
  /** The `iss` the callback must carry. */
  issuer: string;
}

export const HARDCOVER_ENDPOINTS: HardcoverEndpoints = {
  authorizeUrl: "https://hardcover.app/oauth2/authorize",
  tokenUrl: "https://api.hardcover.app/oauth2/token",
  graphqlUrl: "https://api.hardcover.app/v1/graphql",
  issuer: "https://api.hardcover.app",
};

/** Requested once for the whole integration; no review, list, or email access. */
export const HARDCOVER_SCOPES = "read:catalog read:library write:library read:me:content";

const ME_QUERY = "query { me { username } }";
const REFRESH_SKEW_MS = 30_000;
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const RETRY_LADDER_MS = [60_000, 300_000, 900_000, 3_600_000, 21_600_000, 86_400_000];
const MAX_ERROR_LENGTH = 500;

export interface HardcoverCredentials {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds, computed from the token endpoint's `expires_in`. */
  expiresAt: number;
  username: string | null;
}

export interface HardcoverStatus {
  enabled: boolean;
  signedIn: boolean;
  username: string | null;
  error: string | null;
}

export interface HardcoverSession {
  signedIn: boolean;
  username: string | null;
  error: string | null;
}

/** The sidecar-backed per-device state. */
export interface HardcoverStateStore {
  read(): Promise<HardcoverStatus>;
  setEnabled(enabled: boolean): Promise<HardcoverStatus>;
  setSession(session: HardcoverSession): Promise<HardcoverStatus>;
}

/** `safeStorage`-backed in production, memory-only without an OS key store. */
export interface HardcoverSecretStore {
  load(): Promise<HardcoverCredentials | null>;
  save(credentials: HardcoverCredentials): Promise<void>;
  clear(): Promise<void>;
}

export type HardcoverFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface HardcoverAdapterDeps {
  fetch: HardcoverFetch;
  openExternal: (url: string) => void;
  state: HardcoverStateStore;
  secrets: HardcoverSecretStore;
  /** Test seam; production uses HARDCOVER_CLIENT_ID. */
  clientId?: string;
  /** Test seam; production uses HARDCOVER_ENDPOINTS. */
  endpoints?: Partial<HardcoverEndpoints>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  signInTimeoutMs?: number;
}

interface TokenPayload {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isConfiguredClientId(clientId: string): boolean {
  return clientId.length > 0 && !/REPLACE/i.test(clientId);
}

/** Parse a Retry-After header (seconds or HTTP date) into milliseconds. */
export function retryAfterMs(value: string | null, now: number): number | null {
  if (value === null) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(value);
  if (Number.isNaN(date)) return null;
  return Math.max(0, date - now);
}

function base64url(buffer: Buffer): string {
  return buffer.toString("base64url");
}

export class HardcoverAdapter {
  private readonly deps: HardcoverAdapterDeps;
  private readonly clientId: string;
  private readonly endpoints: HardcoverEndpoints;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private refreshInFlight: Promise<HardcoverCredentials> | null = null;
  private signInInFlight: Promise<HardcoverStatus> | null = null;

  constructor(deps: HardcoverAdapterDeps) {
    this.deps = deps;
    this.clientId = deps.clientId ?? HARDCOVER_CLIENT_ID;
    this.endpoints = { ...HARDCOVER_ENDPOINTS, ...deps.endpoints };
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** Combine the sidecar's per-device state with the token this process holds. */
  async status(): Promise<HardcoverStatus> {
    const state = await this.deps.state.read();
    const credentials = await this.deps.secrets.load();
    if (credentials !== null) {
      if (!state.signedIn || state.username !== credentials.username) {
        const reconciled = await this.deps.state.setSession({
          signedIn: true,
          username: state.username ?? credentials.username,
          error: state.error,
        });
        return { ...reconciled, signedIn: true, username: reconciled.username };
      }
      return { ...state, signedIn: true, username: state.username ?? credentials.username };
    }
    if (state.signedIn) {
      return this.deps.state.setSession({
        signedIn: false,
        username: null,
        error:
          "Your Hardcover sign-in ended because this build could not keep the token. Sign in again.",
      });
    }
    return state;
  }

  /** Flip the per-device switch; the sign-in and the links stay put. */
  setEnabled(enabled: boolean): Promise<HardcoverStatus> {
    return this.deps.state.setEnabled(enabled);
  }

  /** Run the browser sign-in; one flow at a time. */
  signIn(): Promise<HardcoverStatus> {
    this.signInInFlight ??= this.runSignIn().finally(() => {
      this.signInInFlight = null;
    });
    return this.signInInFlight;
  }

  /** Forget the token and the account name; the switch and links stay. */
  async signOut(): Promise<HardcoverStatus> {
    await this.deps.secrets.clear();
    return this.deps.state.setSession({ signedIn: false, username: null, error: null });
  }

  /** One bearer-authenticated GraphQL request, refreshing and retrying as needed. */
  async graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
    let credentials = await this.requireCredentials();
    credentials = await this.freshCredentials(credentials);
    let response = await this.request(credentials, query, variables);
    if (response.status === 401) {
      credentials = await this.refresh(credentials);
      response = await this.request(credentials, query, variables);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Hardcover request failed (${response.status})`);
    }
    const payload = (await response.json()) as {
      data?: T;
      errors?: Array<{ message?: unknown }>;
    };
    if (payload.errors !== undefined && payload.errors.length > 0) {
      const detail = payload.errors
        .map((entry) => (typeof entry.message === "string" ? entry.message : "unknown error"))
        .join("; ");
      throw new Error(`Hardcover error: ${detail}`);
    }
    if (payload.data === undefined) {
      throw new Error("Hardcover returned no data");
    }
    return payload.data;
  }

  private async runSignIn(): Promise<HardcoverStatus> {
    try {
      if (!isConfiguredClientId(this.clientId)) {
        throw new Error(
          "Hardcover sign-in is not configured in this build. Add the app's client id.",
        );
      }
      const verifier = base64url(randomBytes(32));
      const challenge = base64url(createHash("sha256").update(verifier).digest());
      const state = base64url(randomBytes(24));
      const { server, port } = await this.startListener();
      const redirectUri = `http://127.0.0.1:${port}${HARDCOVER_REDIRECT_PATH}`;
      try {
        const code = await this.awaitCallback(server, state, challenge);
        const credentials = await this.exchangeCode(code, verifier, redirectUri);
        const username = await this.fetchUsername(credentials);
        const stored = { ...credentials, username };
        await this.deps.secrets.save(stored);
        return await this.deps.state.setSession({
          signedIn: true,
          username,
          error: null,
        });
      } finally {
        await closeServer(server);
      }
    } catch (error) {
      const message = messageOf(error);
      await this.deps.state.setSession({ signedIn: false, username: null, error: message });
      throw error;
    }
  }

  private async startListener(): Promise<{ server: Server; port: number }> {
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
      await closeServer(server);
      throw new Error("Hardcover sign-in could not open a loopback listener");
    }
    return { server, port: address.port };
  }

  private async awaitCallback(
    server: Server,
    expectedState: string,
    challenge: string,
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let settled = false;
      const finish = (result: { code: string } | { error: Error }): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if ("code" in result) resolve(result.code);
        else reject(result.error);
      };
      const timer = setTimeout(
        () => finish({ error: new Error("Hardcover sign-in timed out. Try again.") }),
        this.deps.signInTimeoutMs ?? SIGN_IN_TIMEOUT_MS,
      );
      server.on("request", (request, response) => {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        if (request.method !== "GET" || url.pathname !== HARDCOVER_REDIRECT_PATH) {
          response.writeHead(404).end();
          return;
        }
        const state = url.searchParams.get("state");
        const issuer = url.searchParams.get("iss");
        const oauthError = url.searchParams.get("error");
        if (state !== expectedState) {
          response.writeHead(400, { "content-type": "text/plain" }).end("state mismatch");
          finish({ error: new Error("Hardcover rejected the sign-in: state mismatch.") });
          return;
        }
        if (issuer !== this.endpoints.issuer) {
          response.writeHead(400, { "content-type": "text/plain" }).end("issuer mismatch");
          finish({ error: new Error("Hardcover rejected the sign-in: issuer mismatch.") });
          return;
        }
        if (oauthError !== null) {
          const detail = url.searchParams.get("error_description") ?? oauthError;
          response.writeHead(400, { "content-type": "text/plain" }).end("sign-in failed");
          finish({ error: new Error(`Hardcover sign-in failed: ${detail}`) });
          return;
        }
        const code = url.searchParams.get("code");
        if (code === null || code.length === 0) {
          response.writeHead(400, { "content-type": "text/plain" }).end("missing code");
          finish({ error: new Error("Hardcover sign-in failed: no authorization code.") });
          return;
        }
        response
          .writeHead(200, { "content-type": "text/html; charset=utf-8" })
          .end(
            "<!doctype html><title>ExoShelf</title><p>Signed in to Hardcover. You can close this tab.</p>",
          );
        finish({ code });
      });

      const authorize = new URL(this.endpoints.authorizeUrl);
      authorize.searchParams.set("client_id", this.clientId);
      authorize.searchParams.set("redirect_uri", this.redirectUriFor(server));
      authorize.searchParams.set("response_type", "code");
      authorize.searchParams.set("scope", HARDCOVER_SCOPES);
      authorize.searchParams.set("state", expectedState);
      authorize.searchParams.set("code_challenge", challenge);
      authorize.searchParams.set("code_challenge_method", "S256");
      try {
        this.deps.openExternal(authorize.href);
      } catch (error) {
        finish({ error: new Error(`Could not open the browser: ${messageOf(error)}`) });
      }
    });
  }

  private redirectUriFor(server: Server): string {
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("Hardcover sign-in could not resolve the loopback port");
    }
    return `http://127.0.0.1:${address.port}${HARDCOVER_REDIRECT_PATH}`;
  }

  private async exchangeCode(
    code: string,
    verifier: string,
    redirectUri: string,
  ): Promise<HardcoverCredentials> {
    const response = await this.deps.fetch(this.endpoints.tokenUrl, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: this.clientId,
        code_verifier: verifier,
      }).toString(),
    });
    if (!response.ok) {
      const detail = await this.errorDetail(response);
      throw new Error(`Hardcover sign-in failed: ${detail}`);
    }
    return this.parseTokenResponse(await response.json(), null);
  }

  private async fetchUsername(credentials: HardcoverCredentials): Promise<string | null> {
    try {
      const data = await this.graphqlWithCredentials<{ me?: { username?: unknown } }>(
        credentials,
        ME_QUERY,
      );
      const username = data.me?.username;
      return typeof username === "string" && username.trim().length > 0 ? username : null;
    } catch {
      return null;
    }
  }

  private async requireCredentials(): Promise<HardcoverCredentials> {
    const credentials = await this.deps.secrets.load();
    if (credentials === null) {
      throw new Error("Sign in to Hardcover first.");
    }
    return credentials;
  }

  private async freshCredentials(credentials: HardcoverCredentials): Promise<HardcoverCredentials> {
    if (this.now() < credentials.expiresAt - REFRESH_SKEW_MS) return credentials;
    return this.refresh(credentials);
  }

  private refresh(credentials: HardcoverCredentials): Promise<HardcoverCredentials> {
    if (this.refreshInFlight !== null) return this.refreshInFlight;
    const promise = this.performRefresh(credentials);
    this.refreshInFlight = promise;
    return promise.finally(() => {
      if (this.refreshInFlight === promise) this.refreshInFlight = null;
    });
  }

  private async performRefresh(credentials: HardcoverCredentials): Promise<HardcoverCredentials> {
    let response: Response;
    try {
      response = await this.requestWithRetry(this.endpoints.tokenUrl, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: credentials.refreshToken,
          client_id: this.clientId,
        }).toString(),
      });
    } catch (error) {
      await this.recordConnectionError(
        `Could not reach Hardcover to renew the sign-in: ${messageOf(error)}`,
      );
      throw error;
    }
    if (!response.ok) {
      const detail = await this.errorDetail(response);
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        await this.dropSession(
          `Your Hardcover sign-in expired. Sign in again.${detail ? ` (${detail})` : ""}`,
        );
        throw new Error(`Hardcover sign-in expired: ${detail || response.status}`);
      }
      await this.recordConnectionError(
        `Could not renew the Hardcover sign-in (${response.status}).${detail ? ` ${detail}` : ""}`,
      );
      throw new Error(`Hardcover request failed (${response.status})`);
    }
    const next = await this.parseTokenResponse(await response.json(), credentials.username);
    // Store the rotated pair before the old one is dropped.
    await this.deps.secrets.save(next);
    return next;
  }

  /** A connection failure keeps the sign-in; it just shows the reason. */
  private async recordConnectionError(error: string): Promise<void> {
    const state = await this.deps.state.read();
    await this.deps.state.setSession({
      signedIn: state.signedIn,
      username: state.username,
      error,
    });
  }

  private async dropSession(error: string): Promise<void> {
    await this.deps.secrets.clear();
    await this.deps.state.setSession({ signedIn: false, username: null, error });
  }

  private parseTokenResponse(payload: unknown, username: string | null): HardcoverCredentials {
    const token = (payload ?? {}) as TokenPayload;
    if (typeof token.access_token !== "string" || token.access_token.length === 0) {
      throw new Error("Hardcover sign-in failed: the token response had no access token.");
    }
    if (typeof token.refresh_token !== "string" || token.refresh_token.length === 0) {
      throw new Error("Hardcover sign-in failed: the token response had no refresh token.");
    }
    const expiresIn = Number(token.expires_in);
    if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
      throw new Error("Hardcover sign-in failed: the token response had no lifetime.");
    }
    return {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      expiresAt: this.now() + expiresIn * 1000,
      username,
    };
  }

  private async graphqlWithCredentials<T>(
    credentials: HardcoverCredentials,
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<T> {
    const response = await this.request(credentials, query, variables);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Hardcover request failed (${response.status})`);
    }
    const payload = (await response.json()) as { data?: T };
    if (payload.data === undefined) throw new Error("Hardcover returned no data");
    return payload.data;
  }

  private request(
    credentials: HardcoverCredentials,
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<Response> {
    return this.requestWithRetry(this.endpoints.graphqlUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Bearer ${credentials.accessToken}`,
      },
      body: JSON.stringify(variables === undefined ? { query } : { query, variables }),
    });
  }

  private async requestWithRetry(url: string, init: RequestInit): Promise<Response> {
    let attempt = 0;
    for (;;) {
      const response = await this.deps.fetch(url, init);
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt >= RETRY_LADDER_MS.length) return response;
      const retryAfter = retryAfterMs(response.headers.get("retry-after"), this.now());
      await response.body?.cancel();
      const ladderDelay = RETRY_LADDER_MS[attempt] ?? 86_400_000;
      attempt += 1;
      await this.sleep(retryAfter ?? ladderDelay);
    }
  }

  private async errorDetail(response: Response): Promise<string> {
    try {
      const text = (await response.text()).trim();
      if (text.length === 0) return `request failed (${response.status})`;
      try {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        for (const key of ["error_description", "error", "message"]) {
          const value = parsed[key];
          if (typeof value === "string" && value.length > 0) return value;
        }
      } catch {
        // Not JSON; fall through to the raw text.
      }
      return text.slice(0, MAX_ERROR_LENGTH);
    } catch {
      return `request failed (${response.status})`;
    }
  }
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
