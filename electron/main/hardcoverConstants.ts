import type { HardcoverEndpoints } from "./hardcoverTypes";

/**
 * The registered Hardcover public client id. It is public and safe to commit;
 * there is no client secret. Tests inject a fake id through the adapter's
 * clientId seam. A build without a configured id refuses sign-in with a clear
 * error instead of starting a broken flow.
 */
export const HARDCOVER_CLIENT_ID = "21cd0c12-265c-40fe-9ab8-cb85a6b2a8dc";

/** The path registered for the loopback redirect; the port is random. */
export const HARDCOVER_REDIRECT_PATH = "/hardcover/callback";

export const HARDCOVER_ENDPOINTS: HardcoverEndpoints = {
  authorizeUrl: "https://hardcover.app/oauth2/authorize",
  tokenUrl: "https://api.hardcover.app/oauth2/token",
  graphqlUrl: "https://api.hardcover.app/v1/graphql",
  issuer: "https://api.hardcover.app",
};

/** Requested once for the whole integration; no review, list, or email access. */
export const HARDCOVER_SCOPES = "read:catalog read:library write:library read:me:content";

export const ME_QUERY = "query { me { username } }";

export const REFRESH_SKEW_MS = 30_000;
export const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
export const PROBE_INTERVAL_MS = 60_000;
export const MAX_ERROR_LENGTH = 500;
