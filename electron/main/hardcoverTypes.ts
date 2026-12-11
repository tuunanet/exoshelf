import type { HardcoverStatus } from "../shared/hardcoverStatus";

export type { HardcoverStatus } from "../shared/hardcoverStatus";

export interface HardcoverEndpoints {
  authorizeUrl: string;
  tokenUrl: string;
  graphqlUrl: string;
  /** The `iss` the callback must carry. */
  issuer: string;
}

export interface HardcoverCredentials {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds, computed from the token endpoint's `expires_in`. */
  expiresAt: number;
  username: string | null;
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
  /**
   * Forgets the account-specific match cache (sign-out, R4). Best effort: a
   * failure there must not block the local sign-out.
   */
  clearAccountCache?: () => Promise<unknown>;
}
