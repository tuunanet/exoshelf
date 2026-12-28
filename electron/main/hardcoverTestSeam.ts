import type { HardcoverEndpoints } from "./hardcoverTypes";

export const HARDCOVER_BASE_URL_ENV = "EXOSHELF_HARDCOVER_BASE_URL";

export const HARDCOVER_RETRY_LADDER_ENV = "EXOSHELF_HARDCOVER_RECOVERY_RETRY_MS";

/** One fixed in-session recovery retry wait for every ladder rung; E2E only. */
export function hardcoverTestRetryLadder(
  env: NodeJS.ProcessEnv,
  packaged: boolean,
): number[] | undefined {
  if (packaged) return undefined;
  const raw = env[HARDCOVER_RETRY_LADDER_ENV]?.trim();
  if (!raw) return undefined;
  const delay = Number(raw);
  if (!Number.isFinite(delay) || delay <= 0) {
    throw new Error(`${HARDCOVER_RETRY_LADDER_ENV} is not a positive number: ${raw}`);
  }
  return [delay];
}

export function hardcoverTestEndpoints(
  env: NodeJS.ProcessEnv,
  packaged: boolean,
): Partial<HardcoverEndpoints> | undefined {
  if (packaged) return undefined;
  const raw = env[HARDCOVER_BASE_URL_ENV]?.trim();
  if (!raw) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${HARDCOVER_BASE_URL_ENV} is not a valid URL: ${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${HARDCOVER_BASE_URL_ENV} must use http or https`);
  }
  const base = raw.replace(/\/+$/, "");
  return {
    authorizeUrl: `${base}/oauth2/authorize`,
    tokenUrl: `${base}/oauth2/token`,
    graphqlUrl: `${base}/v1/graphql`,
    issuer: base,
  };
}
