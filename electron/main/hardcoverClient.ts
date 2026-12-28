import {
  HARDCOVER_CLIENT_ID,
  HARDCOVER_ENDPOINTS,
  ME_QUERY,
  PROBE_INTERVAL_MS,
  REBUILD_IDENTITY_QUERY,
  REFRESH_SKEW_MS,
} from "./hardcoverConstants";
import {
  errorDetail,
  HardcoverRequestError,
  messageOf,
  postToken,
  retryAfterMs,
} from "./hardcoverAuth";
import { SignInFlow } from "./hardcoverSignIn";
import type {
  HardcoverAdapterDeps,
  HardcoverCredentials,
  HardcoverEndpoints,
  HardcoverStatus,
  TokenIdentity,
} from "./hardcoverTypes";
import { AccountIdentity, readMeProfile, type MeProfile } from "./hardcoverIdentity";

const LOST_TOKEN_ERROR =
  "Your Hardcover sign-in ended because this build could not keep the token. Sign in again.";
const REVOKED_ERROR = "Your Hardcover sign-in expired. Sign in again.";
const OFF_ERROR = "Hardcover is off. Turn it on in Settings before using it.";

export { HardcoverRequestError };

/** What a partial GraphQL response carries: data and per-field errors. */
export interface GraphqlPartialResult<T> {
  data?: T;
  errors?: Array<{ message?: unknown; path?: unknown }>;
}

interface TokenPayload {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
}

export class HardcoverAdapter {
  private readonly deps: HardcoverAdapterDeps;
  private readonly clientId: string;
  private readonly endpoints: HardcoverEndpoints;
  private readonly now: () => number;
  private refreshInFlight: Promise<HardcoverCredentials> | null = null;
  private lastProbeAt: number | null = null;
  private readonly identity: AccountIdentity;
  private readonly signInFlow: SignInFlow;

  constructor(deps: HardcoverAdapterDeps) {
    this.deps = deps;
    this.clientId = deps.clientId ?? HARDCOVER_CLIENT_ID;
    this.endpoints = { ...HARDCOVER_ENDPOINTS, ...deps.endpoints };
    this.now = deps.now ?? Date.now;
    this.identity = new AccountIdentity(() => this.deps.onIdentityChanged?.());
    this.signInFlow = new SignInFlow({
      clientId: this.clientId,
      endpoints: this.endpoints,
      state: this.deps.state,
      secrets: this.deps.secrets,
      fetch: this.deps.fetch,
      openExternal: this.deps.openExternal,
      identity: this.identity,
      requireEnabled: () => this.requireEnabled(),
      parseToken: (payload, previous) => this.parseTokenResponse(payload, previous),
      fetchProfile: (credentials, signal) => this.fetchProfile(credentials, signal),
    });
  }

  get identityEpoch(): number {
    return this.identity.identityEpoch;
  }

  get verifiedIdentity(): number | null {
    return this.identity.verifiedIdentity;
  }

  isAccountOwner(): Promise<boolean> {
    return this.identity.isOwner(this.deps.state);
  }

  async status(): Promise<HardcoverStatus> {
    const state = await this.deps.state.read();
    const credentials = await this.deps.secrets.load();
    if (credentials === null) {
      this.identity.setVerified(null);
      if (state.signedIn) {
        return this.deps.state.setSession({
          signedIn: false,
          username: null,
          error: LOST_TOKEN_ERROR,
          accountId: null,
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
    let after = await this.deps.state.read();
    // A verified account with nothing held and no binding (a legacy install
    // whose probe just verified it, or a fresh device) binds here, so the
    // "sign in once more" state never outlives the verification that could
    // clear it (exoshelf-8sfi.1).
    if (await this.identity.bindIfUnbound(after, this.deps.state)) {
      after = await this.deps.state.read();
    }
    return { ...after, signedIn: after.signedIn, username: after.username };
  }

  setEnabled(enabled: boolean): Promise<HardcoverStatus> {
    return this.deps.state.setEnabled(enabled);
  }

  /** Fresh numeric identity proof without changing identity, tokens, or session state. */
  async verifyRebuildDestination(): Promise<{
    accountId: number;
    username: string | null;
    deviceAccountId: number | null;
  }> {
    const data = await this.graphqlReadOnly<{ me?: unknown }>(REBUILD_IDENTITY_QUERY);
    const profile = readMeProfile(data);
    const state = await this.deps.state.read();
    const verified = this.identity.verifiedIdentity;
    if (
      profile.id === null ||
      !state.signedIn ||
      state.verifiedAccountId !== profile.id ||
      (verified !== null && verified !== profile.id)
    ) {
      throw new Error("Could not confirm the Hardcover account for the rebuild preview.");
    }
    return {
      accountId: profile.id,
      username: profile.username ?? state.username,
      deviceAccountId: state.accountId,
    };
  }

  async signIn(): Promise<HardcoverStatus> {
    return this.signInFlow.signIn();
  }

  async signOut(): Promise<HardcoverStatus> {
    await this.signInFlow.cancelPendingSignIn();
    this.identity.setVerified(null);
    await this.deps.secrets.clear();
    try {
      await this.deps.clearAccountCache?.();
    } catch {
      // The token is already gone; the cached rating/status is cosmetic, and
      // account scoping keeps it invisible to a different account.
    }
    return this.deps.state.setSession({
      signedIn: false,
      username: null,
      error: null,
      accountId: null,
    });
  }

  confirmAccount(): Promise<HardcoverStatus> {
    return this.identity.confirm(this.deps.state);
  }

  declineAccount(): Promise<HardcoverStatus> {
    return this.identity.decline(this.deps.state);
  }

  futureOnlyConsent(): Promise<string | null> {
    return this.identity.futureOnlyConsent(this.deps.state);
  }

  /** A read that never refreshes credentials or rewrites sign-in state. */
  async graphqlReadOnly<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
    await this.requireEnabled();
    const credentials = await this.requireCredentials();
    const response = await this.request(credentials, query, variables);
    if (response.status === 401) {
      await response.body?.cancel();
      throw new Error("Hardcover sign-in needs attention before the preview can be read.");
    }
    return this.readData<T>(response);
  }

  /**
   * A read that keeps partial data when GraphQL reports per-field errors, so
   * a batched lookup can isolate a failed alias to its book. HTTP failures
   * still throw HardcoverRequestError with retryAfterMs.
   */
  async graphqlReadOnlyPartial<T>(
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<GraphqlPartialResult<T>> {
    await this.requireEnabled();
    const credentials = await this.requireCredentials();
    const response = await this.request(credentials, query, variables);
    if (response.status === 401) {
      await response.body?.cancel();
      throw new Error("Hardcover sign-in needs attention before the preview can be read.");
    }
    return this.readPartialData<T>(response);
  }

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
      return { id: null, username: null, onboarded: null };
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
    const next = this.parseTokenResponse(await response.json(), {
      username: credentials.username,
      // A refresh keeps the token's account; the next probe re-verifies it.
      accountId: credentials.accountId,
    });
    // Store the rotated pair before the old one is dropped.
    await this.deps.secrets.save(next);
    return next;
  }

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
      await this.recordConnectionError(
        `Could not reach Hardcover to confirm the sign-in: ${messageOf(error)}`,
      );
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
        await this.recordConnectionError(
          `Could not reach Hardcover to confirm the sign-in: ${messageOf(error)}`,
        );
        return;
      }
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) {
        await this.dropSession(REVOKED_ERROR);
      } else {
        await this.recordConnectionError(
          `Could not reach Hardcover to confirm the sign-in (${response.status}).`,
        );
      }
      return;
    }

    let profile: MeProfile;
    try {
      profile = readMeProfile(await this.readData<{ me?: unknown }>(response));
    } catch {
      // A malformed probe response leaves the sign-in as it was.
      return;
    }
    if (profile.id === null) {
      await this.recordVerificationFailure(new Error("Hardcover did not report the account id."));
      return;
    }
    this.identity.setVerified(profile.id);
    const username = profile.username ?? current.username;
    const state = await this.deps.state.read();
    if (username !== current.username || current.accountId !== profile.id) {
      await this.deps.secrets.save({ ...current, username, accountId: profile.id });
    }
    if (
      !state.signedIn ||
      state.username !== username ||
      state.error !== null ||
      state.verifiedAccountId !== profile.id
    ) {
      await this.deps.state.setSession({
        signedIn: true,
        username,
        error: null,
        accountId: profile.id,
      });
    }
  }

  /** The identity can no longer be verified: writes hold with a reason. */
  private async recordVerificationFailure(error: unknown): Promise<void> {
    this.identity.setVerified(null);
    const message =
      error instanceof Error && error.message.trim() !== ""
        ? `Could not verify which Hardcover account is signed in (${messageOf(error)}); automatic syncing is paused.`
        : "Could not verify which Hardcover account is signed in; automatic syncing is paused.";
    const state = await this.deps.state.read();
    await this.deps.state.setSession({
      signedIn: state.signedIn,
      username: state.username,
      error: message,
      accountId: null,
    });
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
    this.identity.setVerified(null);
    await this.deps.secrets.clear();
    await this.deps.state.setSession({ signedIn: false, username: null, error, accountId: null });
  }

  private parseTokenResponse(
    payload: unknown,
    previous: TokenIdentity | null,
  ): HardcoverCredentials {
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
      username: previous?.username ?? null,
      accountId: previous?.accountId ?? null,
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

  private async readPartialData<T>(response: Response): Promise<GraphqlPartialResult<T>> {
    if (!response.ok) {
      const retry = retryAfterMs(response.headers.get("retry-after"), this.now());
      await response.body?.cancel();
      throw new HardcoverRequestError(response.status, retry);
    }
    const payload = (await response.json()) as GraphqlPartialResult<T>;
    if (
      payload.data === undefined &&
      (payload.errors === undefined || payload.errors.length === 0)
    ) {
      throw new Error("Hardcover returned no data");
    }
    return {
      ...(payload.data === undefined ? {} : { data: payload.data }),
      errors: payload.errors ?? [],
    };
  }
}
