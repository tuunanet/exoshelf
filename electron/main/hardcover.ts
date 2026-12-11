/**
 * The Hardcover adapter's public surface. The OAuth/loopback flow lives in
 * `hardcoverAuth`, the switch/refresh/GraphQL client in `hardcoverClient`,
 * the matching engine in `hardcoverMatching` over the catalog-row reading in
 * `hardcoverFacts`, and the shared constants in `hardcoverConstants`.
 */
export {
  HARDCOVER_CLIENT_ID,
  HARDCOVER_ENDPOINTS,
  HARDCOVER_REDIRECT_PATH,
  HARDCOVER_SCOPES,
} from "./hardcoverConstants";
export { HardcoverAdapter } from "./hardcoverClient";
export { HardcoverCompare, type HardcoverCompareDeps } from "./hardcoverCompare";
export { HardcoverMatcher, type HardcoverMatchingDeps } from "./hardcoverMatching";
export type {
  HardcoverAdapterDeps,
  HardcoverCredentials,
  HardcoverEndpoints,
  HardcoverFetch,
  HardcoverSecretStore,
  HardcoverSession,
  HardcoverStateStore,
  HardcoverStatus,
} from "./hardcoverTypes";
