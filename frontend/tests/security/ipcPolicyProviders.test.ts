import { describe, expect, it } from "vite-plus/test";

import { IssuedPaths, validateInvokeParams } from "../../../electron/main/ipcPolicy";

function issued(paths: Partial<Record<string, string[]>> = {}): IssuedPaths {
  const issued = new IssuedPaths();
  for (const [kind, list] of Object.entries(paths)) {
    for (const path of list ?? []) issued.issue(kind as never, path);
  }
  return issued;
}

describe("durable-state and provider methods", () => {
  const bookUid = "a".repeat(32);
  it("validates waiting-book actions by durable book uid", () => {
    expect(() => validateInvokeParams("list_waiting_books", {}, issued())).not.toThrow();
    expect(() => validateInvokeParams("forget_waiting_book", { bookUid }, issued())).not.toThrow();
    expect(() =>
      validateInvokeParams("forget_waiting_book", { bookUid: "nope" }, issued()),
    ).toThrow(/invalid bookUid/);
  });
  it("validates provider link parameters by durable book uid", () => {
    expect(() => validateInvokeParams("list_provider_links", { bookUid }, issued())).not.toThrow();
    expect(() =>
      validateInvokeParams("list_provider_links", { bookUid: "nope" }, issued()),
    ).toThrow(/invalid bookUid/);
    expect(() =>
      validateInvokeParams(
        "link_provider_book",
        { bookUid, provider: "hardcover", remoteId: "remote-1" },
        issued(),
      ),
    ).not.toThrow();
    expect(() =>
      validateInvokeParams(
        "link_provider_book",
        { bookUid, provider: "", remoteId: "remote-1" },
        issued(),
      ),
    ).toThrow(/invalid provider/);
    expect(() =>
      validateInvokeParams(
        "link_provider_book",
        { bookUid, provider: "hardcover", remoteId: "" },
        issued(),
      ),
    ).toThrow(/invalid remoteId/);
    expect(() =>
      validateInvokeParams("unlink_provider_book", { bookUid, provider: "hardcover" }, issued()),
    ).not.toThrow();
    expect(() =>
      validateInvokeParams(
        "apply_provider_reading_update",
        { bookUid, provider: "hardcover", status: "reading", progressPercent: 42.5 },
        issued(),
      ),
    ).not.toThrow();
    expect(() =>
      validateInvokeParams(
        "apply_provider_reading_update",
        { bookUid, provider: "hardcover", status: "sideways" },
        issued(),
      ),
    ).toThrow(/invalid provider status/);
    expect(() =>
      validateInvokeParams(
        "apply_provider_reading_update",
        { bookUid, provider: "hardcover", progressPercent: 101 },
        issued(),
      ),
    ).toThrow(/invalid progressPercent/);
  });
});
