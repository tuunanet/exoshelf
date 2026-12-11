import { describe, expect, it } from "vite-plus/test";

import { IssuedPaths, validateInvokeParams } from "../../../electron/main/ipcPolicy";

const UID = "0123456789abcdef0123456789abcdef";

function validate(params: Record<string, unknown>): void {
  validateInvokeParams("move_to_provider_position", params, new IssuedPaths());
}

describe("move_to_provider_position policy", () => {
  it("accepts a book uid, provider, and 0..=100 percent", () => {
    expect(() =>
      validate({ bookUid: UID, provider: "hardcover", progressPercent: 42.5 }),
    ).not.toThrow();
  });

  it("rejects a malformed uid", () => {
    expect(() =>
      validate({ bookUid: "not-a-uid", provider: "hardcover", progressPercent: 1 }),
    ).toThrow(/bookUid/);
  });

  it("rejects an empty provider", () => {
    expect(() => validate({ bookUid: UID, provider: " ", progressPercent: 1 })).toThrow(/provider/);
  });

  it("rejects a percent outside the range or not a number", () => {
    expect(() => validate({ bookUid: UID, provider: "hardcover", progressPercent: -1 })).toThrow(
      /progressPercent/,
    );
    expect(() => validate({ bookUid: UID, provider: "hardcover", progressPercent: 101 })).toThrow(
      /progressPercent/,
    );
    expect(() => validate({ bookUid: UID, provider: "hardcover", progressPercent: "10" })).toThrow(
      /progressPercent/,
    );
  });
});
