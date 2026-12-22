import { describe, expect, it } from "vite-plus/test";

import { HardcoverAdapter, HardcoverRequestError } from "../../../electron/main/hardcoverClient";
import { ME_QUERY } from "../../../electron/main/hardcoverConstants";
import { mutationError } from "../../../electron/main/hardcoverProgressRows";
import type { HardcoverCredentials } from "../../../electron/main/hardcoverTypes";
import conformance from "../../../tests/support/hardcover/conformanceCases.json";
import { makeHardcoverStatus } from "../factories";

const NOW = 1_800_000_000_000;
const TOKEN_BODY = { access_token: "at2", refresh_token: "rt2", expires_in: 3600 };

interface ScriptedResponse {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  network?: string;
}

interface ConformanceCase {
  id: string;
  covers: string[];
  response: ScriptedResponse;
  sdkResult: unknown;
}

const CASES = conformance as {
  source: { repo: string; commit: string };
  cases: ConformanceCase[];
};

const CREDENTIALS: HardcoverCredentials = {
  accessToken: "at",
  refreshToken: "rt",
  expiresAt: NOW + 10 * 86_400_000,
  username: "Reader",
  accountId: 101,
};

function scriptedResponse(
  status: number,
  headers: Record<string, string>,
  body: unknown,
): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

/** Pops one scripted GraphQL response per call, repeating the last when empty; the token endpoint always answers. */
function scriptedFetch(graphqlResponses: ScriptedResponse[]): {
  calls: string[];
  fetch: typeof fetch;
} {
  const calls: string[] = [];
  let index = 0;
  const fetch = (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/oauth2/token")) {
      return Promise.resolve(scriptedResponse(200, {}, TOKEN_BODY));
    }
    const scripted = graphqlResponses[Math.min(index, graphqlResponses.length - 1)]!;
    index += 1;
    if (scripted.network !== undefined) return Promise.reject(new TypeError("network reset"));
    return Promise.resolve(
      scriptedResponse(scripted.status ?? 200, scripted.headers ?? {}, scripted.body ?? {}),
    );
  };
  return { calls, fetch: fetch as typeof fetch };
}

/** Recorded `retry-after` headers and the delay our adapter must derive, pinned per case. */
const RETRY_AFTER_MS: Record<string, number | null> = {
  "rate-limit/daily-not-retried": 40_000_000,
};

function adapterFor(fetchFn: typeof fetch): HardcoverAdapter {
  return new HardcoverAdapter({
    fetch: fetchFn,
    openExternal: () => {},
    state: {
      read: async () =>
        makeHardcoverStatus({ enabled: true, signedIn: true, username: "Reader", accountId: 101 }),
      setEnabled: async (enabled) => makeHardcoverStatus({ enabled }),
      setSession: async (session) => makeHardcoverStatus({ enabled: true, ...session }),
      confirmAccount: async () => makeHardcoverStatus(),
      declineAccount: async () => makeHardcoverStatus(),
    },
    secrets: {
      load: async () => CREDENTIALS,
      save: async () => {},
      clear: async () => {},
    },
    now: () => NOW,
  });
}

function envelopePayload(c: ConformanceCase): unknown {
  const body = c.response.body as { data: Record<string, unknown> };
  return body.data[Object.keys(body.data)[0]!];
}

describe("Hardcover conformance (SDK recorded cases)", () => {
  it("pins the SDK snapshot the cases were vendored from", () => {
    expect(CASES.source.repo).toBe("hardcoverapp/hardcover-sdk");
    expect(CASES.source.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(CASES.cases.length).toBeGreaterThan(0);
  });

  it.each(CASES.cases)("$id maps to our error handling", async (c) => {
    const scripted = scriptedFetch([c.response]);
    const adapter = adapterFor(scripted.fetch);
    const status = c.response.status ?? 200;

    if (c.response.network !== undefined) {
      await expect(adapter.graphql(ME_QUERY)).rejects.toThrow(TypeError);
      return;
    }
    if (status >= 400) {
      const error = await adapter.graphql(ME_QUERY).then(
        () => null,
        (error: unknown) => error,
      );
      expect(error).toBeInstanceOf(HardcoverRequestError);
      expect((error as HardcoverRequestError).status).toBe(status);
      expect((error as HardcoverRequestError).retryAfterMs).toBe(RETRY_AFTER_MS[c.id] ?? null);
      if (status === 401) {
        const token = scripted.calls.filter((url) => url.includes("/oauth2/token")).length;
        const graphql = scripted.calls.length - token;
        expect(token, "401 must refresh the token").toBe(1);
        expect(graphql, "401 must retry the request once").toBe(2);
      }
      return;
    }
    const payload = (c.response.body ?? {}) as { data?: unknown; errors?: unknown };
    const messages = Array.isArray(payload.errors) ? payload.errors : [];
    if (messages.length > 0) {
      await expect(adapter.graphql(ME_QUERY)).rejects.toThrow(/^Hardcover error: /);
      return;
    }
    expect(await adapter.graphql(ME_QUERY)).toEqual(payload.data);
  });

  it.each(CASES.cases.filter((c) => c.covers.includes("action-envelopes")))(
    "$id maps the action envelope the way mutationError reads it",
    (c) => {
      const expected = c.sdkResult as { error?: string; fields?: { messages?: string[] } } | string;
      const error = mutationError(envelopePayload(c));
      const messages = typeof expected === "string" ? null : (expected.fields?.messages ?? null);
      if (messages === null) expect(error).toBeNull();
      else expect(error).toBe(messages.join("; "));
    },
  );
});
