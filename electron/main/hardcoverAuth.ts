import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";

import {
  HARDCOVER_REDIRECT_PATH,
  HARDCOVER_SCOPES,
  MAX_ERROR_LENGTH,
  SIGN_IN_TIMEOUT_MS,
} from "./hardcoverConstants";
import type { HardcoverEndpoints, HardcoverFetch } from "./hardcoverTypes";

/**
 * The OAuth side of the Hardcover adapter: Authorization Code + PKCE through
 * the system browser and a one-shot loopback listener, plus the token
 * endpoints. Everything here is stateless; the adapter owns the token store
 * and the retry-free request policy.
 */

export class SignInCancelledError extends Error {
  constructor() {
    super("Hardcover sign-in was cancelled.");
    this.name = "SignInCancelledError";
  }
}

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

export function retryAfterMs(value: string | null, now: number): number | null {
  if (value === null) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

export interface SignInOptions {
  endpoints: HardcoverEndpoints;
  clientId: string;
  openExternal: (url: string) => void;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface SignInResult {
  code: string;
  verifier: string;
  redirectUri: string;
}

export interface ExchangeCodeOptions {
  endpoints: HardcoverEndpoints;
  clientId: string;
  fetch: HardcoverFetch;
  code: string;
  verifier: string;
  redirectUri: string;
  signal?: AbortSignal;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isConfiguredClientId(clientId: string): boolean {
  return clientId.length > 0 && !/REPLACE/i.test(clientId);
}

/** Post one form-encoded token request; never retries. */
export function postToken(
  fetch: HardcoverFetch,
  tokenUrl: string,
  form: Record<string, string>,
  signal?: AbortSignal,
): Promise<Response> {
  return fetch(tokenUrl, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: new URLSearchParams(form).toString(),
    ...(signal === undefined ? {} : { signal }),
  });
}

/** Read an OAuth/GraphQL error body into a short human-readable detail. */
export async function errorDetail(response: Response): Promise<string> {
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

/** Run the browser handoff and return the authorization code and PKCE pair. */
export async function beginSignIn(options: SignInOptions): Promise<SignInResult> {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  const expectedState = base64url(randomBytes(24));
  const { server, port } = await startListener();
  const redirectUri = `http://127.0.0.1:${port}${HARDCOVER_REDIRECT_PATH}`;
  try {
    const code = await awaitCallback(options, {
      server,
      expectedState,
      challenge,
      redirectUri,
    });
    return { code, verifier, redirectUri };
  } finally {
    await closeServer(server);
  }
}

/** Exchange the authorization code for the first token pair. */
export async function exchangeCode(options: ExchangeCodeOptions): Promise<unknown> {
  const response = await postToken(
    options.fetch,
    options.endpoints.tokenUrl,
    {
      grant_type: "authorization_code",
      code: options.code,
      redirect_uri: options.redirectUri,
      client_id: options.clientId,
      code_verifier: options.verifier,
    },
    options.signal,
  );
  if (!response.ok) {
    const detail = await errorDetail(response);
    throw new Error(`Hardcover sign-in failed: ${detail}`);
  }
  return response.json();
}

function base64url(buffer: Buffer): string {
  return buffer.toString("base64url");
}

async function startListener(): Promise<{ server: Server; port: number }> {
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

interface CallbackOptions {
  server: Server;
  expectedState: string;
  challenge: string;
  redirectUri: string;
}

async function awaitCallback(
  options: SignInOptions,
  { server, expectedState, challenge, redirectUri }: CallbackOptions,
): Promise<string> {
  if (options.signal?.aborted) throw new SignInCancelledError();
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const finish = (result: { code: string } | { error: Error }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if ("code" in result) resolve(result.code);
      else reject(result.error);
    };
    const timer = setTimeout(
      () => finish({ error: new Error("Hardcover sign-in timed out. Try again.") }),
      options.timeoutMs ?? SIGN_IN_TIMEOUT_MS,
    );
    const onAbort = () => finish({ error: new SignInCancelledError() });
    options.signal?.addEventListener("abort", onAbort, { once: true });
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
      if (issuer !== options.endpoints.issuer) {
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

    const authorize = new URL(options.endpoints.authorizeUrl);
    authorize.searchParams.set("client_id", options.clientId);
    authorize.searchParams.set("redirect_uri", redirectUri);
    authorize.searchParams.set("response_type", "code");
    authorize.searchParams.set("scope", HARDCOVER_SCOPES);
    authorize.searchParams.set("state", expectedState);
    authorize.searchParams.set("code_challenge", challenge);
    authorize.searchParams.set("code_challenge_method", "S256");
    try {
      options.openExternal(authorize.href);
    } catch (error) {
      finish({ error: new Error(`Could not open the browser: ${messageOf(error)}`) });
    }
  });
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
