import {
  beginSignIn,
  exchangeCode,
  isConfiguredClientId,
  messageOf,
  SignInCancelledError,
} from "./hardcoverAuth";
import type { AccountIdentity, MeProfile } from "./hardcoverIdentity";
import type {
  HardcoverCredentials,
  HardcoverEndpoints,
  HardcoverFetch,
  HardcoverStateStore,
  HardcoverStatus,
  TokenIdentity,
} from "./hardcoverTypes";

/** What the browser sign-in flow needs from the adapter around it. */
export interface SignInDeps {
  clientId: string;
  endpoints: HardcoverEndpoints;
  state: HardcoverStateStore;
  secrets: {
    save(credentials: HardcoverCredentials): Promise<void>;
    clear(): Promise<void>;
  };
  fetch: HardcoverFetch;
  openExternal: (url: string) => void;
  identity: AccountIdentity;
  requireEnabled: () => Promise<void>;
  parseToken: (payload: unknown, previous: TokenIdentity | null) => HardcoverCredentials;
  fetchProfile: (credentials: HardcoverCredentials, signal: AbortSignal) => Promise<MeProfile>;
}

/**
 * The browser sign-in lifecycle (ADR 0025): loopback handoff, token exchange,
 * profile read, and the cancelled-attempt bookkeeping. A new request cancels
 * any pending handoff and starts a fresh browser flow, so an abandoned attempt
 * never blocks a retry. A fresh sign-in always verifies identity by id; the
 * username is display data only.
 */
export class SignInFlow {
  private inFlight: Promise<HardcoverStatus> | null = null;
  private abort: AbortController | null = null;

  constructor(private readonly deps: SignInDeps) {}

  async signIn(): Promise<HardcoverStatus> {
    await this.deps.requireEnabled();
    while (this.inFlight !== null) await this.cancelPendingSignIn();
    const abort = new AbortController();
    this.abort = abort;
    const run: Promise<HardcoverStatus> = this.run(abort.signal).finally(() => {
      if (this.inFlight === run) {
        this.inFlight = null;
        this.abort = null;
      }
    });
    this.inFlight = run;
    return run;
  }

  async cancelPendingSignIn(): Promise<void> {
    const pending = this.inFlight;
    if (pending === null) return;
    this.abort?.abort();
    await pending.catch(() => undefined);
  }

  private async run(signal: AbortSignal): Promise<HardcoverStatus> {
    let saved = false;
    try {
      if (!isConfiguredClientId(this.deps.clientId)) {
        throw new Error(
          "Hardcover sign-in is not configured in this build. Add the app's client id.",
        );
      }
      const { code, verifier, redirectUri } = await beginSignIn({
        endpoints: this.deps.endpoints,
        clientId: this.deps.clientId,
        openExternal: this.deps.openExternal,
        signal,
      });
      this.throwIfCancelled(signal);
      const payload = await exchangeCode({
        endpoints: this.deps.endpoints,
        clientId: this.deps.clientId,
        fetch: this.deps.fetch,
        code,
        verifier,
        redirectUri,
        signal,
      });
      this.throwIfCancelled(signal);
      const credentials = this.deps.parseToken(payload, null);
      const profile = await this.deps.fetchProfile(credentials, signal);
      this.throwIfCancelled(signal);
      if (profile.onboarded === false) {
        throw new Error(
          "Finish setting up your Hardcover account in hardcover.app, then sign in again.",
        );
      }
      const username = profile.username;
      const stored = { ...credentials, username, accountId: profile.id };
      await this.deps.secrets.save(stored);
      saved = true;
      this.deps.identity.setVerified(profile.id);
      this.throwIfCancelled(signal);
      const status = await this.deps.state.setSession({
        signedIn: true,
        username,
        error: null,
        accountId: profile.id,
      });
      if (signal.aborted) return this.clearCancelled(true);
      await this.deps.identity.bindIfUnbound(status, this.deps.state);
      return this.deps.state.read();
    } catch (error) {
      if (error instanceof SignInCancelledError || signal.aborted) {
        return this.clearCancelled(saved);
      }
      const message = messageOf(error);
      await this.deps.state.setSession({
        signedIn: false,
        username: null,
        error: message,
        accountId: null,
      });
      throw error;
    }
  }

  private async clearCancelled(clearSaved: boolean): Promise<HardcoverStatus> {
    if (clearSaved) await this.deps.secrets.clear();
    this.deps.identity.setVerified(null);
    return this.deps.state.setSession({
      signedIn: false,
      username: null,
      error: null,
      accountId: null,
    });
  }

  private throwIfCancelled(signal: AbortSignal): void {
    if (signal.aborted) throw new SignInCancelledError();
  }
}
