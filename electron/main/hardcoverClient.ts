import {
  HARDCOVER_CLIENT_ID,
  HARDCOVER_ENDPOINTS,
  ME_QUERY,
  PROBE_INTERVAL_MS,
  REFRESH_SKEW_MS,
} from "./hardcoverConstants";
import {
  SignInCancelledError,
  beginSignIn,
  errorDetail,
  exchangeCode,
  isConfiguredClientId,
  messageOf,
  postToken,
} from "./hardcoverAuth";
import type {
  HardcoverAdapterDeps,
  HardcoverCredentials,
  HardcoverEndpoints,
  HardcoverStatus,
} from "./hardcoverTypes";

/**
 * The Hardcover client (ADR 0025): status, single-flight refresh, and the
 * bearer-authenticated GraphQL request later slices build on. Electron main
 * is the only component that speaks HTTP. Tokens stay in the injected secret
 * store; the sidecar only stores the per-device switch and sign-in state.
 */

const LOST_TOKEN_ERROR =
  "Your Hardcover sign-in ended because this build could not keep the token. Sign in again.";
const REVOKED_ERROR = "Your Hardcover sign-in expired. Sign in again.";
const OFF_ERROR = "Hardcover is off. Turn it on in Settings before using it.";

/** A non-2xx GraphQL answer, carrying the status and the server's Retry-After. */
export class HardcoverRequestError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;

  constructor(status: number, retryAfterMs: number | null) {
    super(`Hardcover request failed (${status})`);
    this.name = "HardcoverRequestError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

function retryAfterMs(value: string | null, now: number): number | null {
  if (value === null) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

interface TokenPayload {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
}

interface MeProfile {
  username: string | null;
  onboarded: boolean | null;
}

/**
 * `me` is a list in Hardcover's schema (`[users!]!`), while older answers
 * looked like an object: accept both and keep null on an empty result
 * (exoshelf-qcax.7).
 */
function readMeProfile(data: { me?: unknown }): MeProfile {
  const me = Array.isArray(data.me) ? data.me[0] : data.me;
  const profile = me as { username?: unknown; onboarded?: unknown } | null | undefined;
  const username = profile?.username;
  return {
    username: typeof username === "string" && username.trim().length > 0 ? username : null,
    onboarded: typeof profile?.onboarded === "boolean" ? profile.onboarded : null,
  };
}

function readMeUsername(data: { me?: unknown }): string | null {
  return readMeProfile(data).username;
}

export class HardcoverAdapter {
  private readonly deps: HardcoverAdapterDeps;
  private readonly clientId: string;
  private readonly endpoints: HardcoverEndpoints;
  private readonly now: () => number;
  private refreshInFlight: Promise<HardcoverCredentials> | null = null;
  private signInInFlight: Promise<HardcoverStatus> | null = null;
  private signInAbort: AbortController | null = null;
  private lastProbeAt: number | null = null;

  constructor(deps: HardcoverAdapterDeps) {
    this.deps = deps;
    this.clientId = deps.clientId ?? HARDCOVER_CLIENT_ID;
    this.endpoints = { ...HARDCOVER_ENDPOINTS, ...deps.endpoints };
    this.now = deps.now ?? Date.now;
  }

  /**
   * Combine the sidecar's per-device state with the token this process holds.
   * While the switch is on, a signed-in status probes Hardcover on a throttle
   * so a revoked sign-in returns to "on, not signed in" by itself; off means
   * no traffic at all.
   */
  async status(): Promise<HardcoverStatus> {
    const state = await this.deps.state.read();
    const credentials = await this.deps.secrets.load();
    if (credentials === null) {
      if (state.signedIn) {
        return this.deps.state.setSession({
          signedIn: false,
          username: null,
          error: LOST_TOKEN_ERROR,
        });
      }
      return state;
    }

    const username = state.username ?? credentials.username;
    let current = state;
    if (!current.signedIn || current.username !== username) {
      current = await this.deps.state.setSession({
        signedIn: true,
        username,
        error: current.error,
      });
    }
    if (!current.enabled) {
      return { ...current, signedIn: true, username: current.username };
    }
    if (this.shouldProbe()) await this.probe(credentials);
    const after = await this.deps.state.read();
    return { ...after, signedIn: after.signedIn, username: after.username };
  }

  /** Flip the per-device switch; the sign-in and the links stay put. */
  setEnabled(enabled: boolean): Promise<HardcoverStatus> {
    return this.deps.state.setEnabled(enabled);
  }

  /**
   * Run the browser sign-in; refused while the switch is off. A new request
   * cancels any pending loopback handoff and starts a fresh browser flow, so
   * an abandoned attempt never blocks a retry.
   */
  async signIn(): Promise<HardcoverStatus> {
    await this.requireEnabled();
    while (this.signInInFlight !== null) await this.cancelPendingSignIn();
    const abort = new AbortController();
    this.signInAbort = abort;
    let run!: Promise<HardcoverStatus>;
    run = this.runSignIn(abort.signal).finally(() => {
      if (this.signInInFlight === run) {
        this.signInInFlight = null;
        this.signInAbort = null;
      }
    });
    this.signInInFlight = run;
    return run;
  }

  /**
   * Forget the token and the account name; the switch and links stay. The
   * account-specific match cache is forgotten too, but a failure there must
   * not block the local sign-out.
   */
  async signOut(): Promise<HardcoverStatus> {
    await this.cancelPendingSignIn();
    await this.deps.secrets.clear();
    try {
      await this.deps.clearAccountCache?.();
    } catch {
      // The token is already gone; the cached rating/status is cosmetic.
    }
    return this.deps.state.setSession({ signedIn: false, username: null, error: null });
  }

  /** One bearer-authenticated GraphQL request; refused while the switch is off. */
  async graphql<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
    await this.requireEnabled();
    let credentials = await this.requireCredentials();
    credentials = await this.freshCredentials(credentials);
    let response = await this.request(credentials, query, variables);
    if (response.status === 401) {
      await response.body?.cancel();
      credentials = await this.refresh(credentials);
      response = await this.request(credentials, query, variables);
    }
    return this.readData<T>(response);
  }

  private async runSignIn(signal: AbortSignal): Promise<HardcoverStatus> {
    let saved = false;
    try {
      if (!isConfiguredClientId(this.clientId)) {
        throw new Error(
          "Hardcover sign-in is not configured in this build. Add the app's client id.",
        );
      }
      const { code, verifier, redirectUri } = await beginSignIn({
        endpoints: this.endpoints,
        clientId: this.clientId,
        openExternal: this.deps.openExternal,
        signal,
      });
      this.throwIfSignInCancelled(signal);
      const payload = await exchangeCode({
        endpoints: this.endpoints,
        clientId: this.clientId,
        fetch: this.deps.fetch,
        code,
        verifier,
        redirectUri,
        signal,
      });
      this.throwIfSignInCancelled(signal);
      const credentials = this.parseTokenResponse(payload, null);
      const profile = await this.fetchProfile(credentials, signal);
      this.throwIfSignInCancelled(signal);
      if (profile.onboarded === false) {
        throw new Error(
          "Finish setting up your Hardcover account in hardcover.app, then sign in again.",
        );
      }
      const username = profile.username;
      const stored = { ...credentials, username };
      await this.deps.secrets.save(stored);
      saved = true;
      this.throwIfSignInCancelled(signal);
      const status = await this.deps.state.setSession({
        signedIn: true,
        username,
        error: null,
      });
      if (signal.aborted) return this.clearCancelledSignIn(true);
      return status;
    } catch (error) {
      if (error instanceof SignInCancelledError || signal.aborted) {
        return this.clearCancelledSignIn(saved);
      }
      const message = messageOf(error);
      await this.deps.state.setSession({ signedIn: false, username: null, error: message });
      throw error;
    }
  }

  private async cancelPendingSignIn(): Promise<void> {
    const pending = this.signInInFlight;
    if (pending === null) return;
    this.signInAbort?.abort();
    await pending.catch(() => undefined);
  }

  private async clearCancelledSignIn(clearSaved: boolean): Promise<HardcoverStatus> {
    if (clearSaved) await this.deps.secrets.clear();
    return this.deps.state.setSession({ signedIn: false, username: null, error: null });
  }

  private throwIfSignInCancelled(signal: AbortSignal): void {
    if (signal.aborted) throw new SignInCancelledError();
  }

  private async fetchProfile(
    credentials: HardcoverCredentials,
    signal: AbortSignal,
  ): Promise<MeProfile> {
    try {
      const data = await this.graphqlWithCredentials<{ me?: unknown }>(
        credentials,
        ME_QUERY,
        undefined,
        signal,
      );
      return readMeProfile(data);
    } catch {
      return { username: null, onboarded: null };
    }
  }

  private async requireEnabled(): Promise<void> {
    const state = await this.deps.state.read();
    if (!state.enabled) throw new Error(OFF_ERROR);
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
      response = await postToken(this.deps.fetch, this.endpoints.tokenUrl, {
        grant_type: "refresh_token",
        refresh_token: credentials.refreshToken,
        client_id: this.clientId,
      });
    } catch (error) {
      await this.recordConnectionError(
        `Could not reach Hardcover to renew the sign-in: ${messageOf(error)}`,
      );
      throw error;
    }
    if (!response.ok) {
      const detail = await errorDetail(response);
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
    const next = this.parseTokenResponse(await response.json(), credentials.username);
    // Store the rotated pair before the old one is dropped.
    await this.deps.secrets.save(next);
    return next;
  }

  /** A successful probe clears a stale connection error and adopts a new name. */
  private async probe(credentials: HardcoverCredentials): Promise<void> {
    this.lastProbeAt = this.now();
    let current = credentials;
    try {
      current = await this.freshCredentials(current);
    } catch {
      // The refresh already recorded the reason, or dropped the session.
      return;
    }

    let response: Response;
    try {
      response = await this.request(current, ME_QUERY);
    } catch (error) {
      await this.recordConnectionError(`Could not reach Hardcover: ${messageOf(error)}`);
      return;
    }
    if (response.status === 401) {
      await response.body?.cancel();
      try {
        current = await this.refresh(current);
      } catch {
        return;
      }
      try {
        response = await this.request(current, ME_QUERY);
      } catch (error) {
        await this.recordConnectionError(`Could not reach Hardcover: ${messageOf(error)}`);
        return;
      }
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) {
        await this.dropSession(REVOKED_ERROR);
      } else {
        await this.recordConnectionError(`Could not reach Hardcover (${response.status}).`);
      }
      return;
    }

    try {
      const data = await this.readData<{ me?: unknown }>(response);
      const username = readMeUsername(data) ?? current.username;
      const state = await this.deps.state.read();
      if (username !== current.username) {
        await this.deps.secrets.save({ ...current, username });
      }
      if (!state.signedIn || state.username !== username || state.error !== null) {
        await this.deps.state.setSession({ signedIn: true, username, error: null });
      }
    } catch {
      // A malformed probe response leaves the sign-in as it was.
    }
  }

  private shouldProbe(): boolean {
    if (this.lastProbeAt === null) return true;
    return this.now() - this.lastProbeAt >= PROBE_INTERVAL_MS;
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
    signal?: AbortSignal,
  ): Promise<T> {
    return this.readData<T>(await this.request(credentials, query, variables, signal));
  }

  /** One GraphQL request; no retry, so a transient failure rejects promptly. */
  private request(
    credentials: HardcoverCredentials,
    query: string,
    variables?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Response> {
    return this.deps.fetch(this.endpoints.graphqlUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Bearer ${credentials.accessToken}`,
      },
      body: JSON.stringify(variables === undefined ? { query } : { query, variables }),
      ...(signal === undefined ? {} : { signal }),
    });
  }

  private async readData<T>(response: Response): Promise<T> {
    if (!response.ok) {
      const retry = retryAfterMs(response.headers.get("retry-after"), this.now());
      await response.body?.cancel();
      throw new HardcoverRequestError(response.status, retry);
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
}
