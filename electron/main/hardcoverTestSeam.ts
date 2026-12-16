import type { HardcoverEndpoints } from "./hardcoverTypes";

export const HARDCOVER_BASE_URL_ENV = "EXOSHELF_HARDCOVER_BASE_URL";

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
