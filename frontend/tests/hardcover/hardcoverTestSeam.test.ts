import { describe, expect, it } from "vite-plus/test";

import {
  HARDCOVER_BASE_URL_ENV,
  hardcoverTestEndpoints,
} from "../../../electron/main/hardcoverTestSeam";

describe("hardcoverTestEndpoints", () => {
  it("derives all endpoints from an unpackaged base url", () => {
    expect(
      hardcoverTestEndpoints({ [HARDCOVER_BASE_URL_ENV]: "http://127.0.0.1:4567/" }, false),
    ).toEqual({
      authorizeUrl: "http://127.0.0.1:4567/oauth2/authorize",
      tokenUrl: "http://127.0.0.1:4567/oauth2/token",
      graphqlUrl: "http://127.0.0.1:4567/v1/graphql",
      issuer: "http://127.0.0.1:4567",
    });
  });

  it("ignores the override in packaged builds", () => {
    expect(
      hardcoverTestEndpoints({ [HARDCOVER_BASE_URL_ENV]: "http://127.0.0.1:4567" }, true),
    ).toBeUndefined();
  });

  it("returns undefined when unset and rejects invalid values", () => {
    expect(hardcoverTestEndpoints({}, false)).toBeUndefined();
    expect(() => hardcoverTestEndpoints({ [HARDCOVER_BASE_URL_ENV]: "not a url" }, false)).toThrow(
      /valid URL/,
    );
    expect(() =>
      hardcoverTestEndpoints({ [HARDCOVER_BASE_URL_ENV]: "ftp://127.0.0.1" }, false),
    ).toThrow(/http or https/);
  });
});
