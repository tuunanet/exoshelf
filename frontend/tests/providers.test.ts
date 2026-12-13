import { describe, expect, it } from "vite-plus/test";

import { providerLinkLabel } from "@/lib/providers";
import type { ProviderLink } from "@/types/domain";

function link(status: ProviderLink["status"]): ProviderLink {
  return {
    bookUid: "0123456789abcdef0123456789abcdef",
    provider: "hardcover",
    remoteId: "4471",
    status,
    statusUpdatedAt: null,
    linkedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("provider link labels", () => {
  it("says Did Not Finish for the dropped status, never Dropped", () => {
    expect(providerLinkLabel(link("dropped"))).toBe("Hardcover · Did Not Finish");
  });

  it("leaves the other statuses and unshelved links alone", () => {
    expect(providerLinkLabel(link("reading"))).toBe("Hardcover · Reading");
    expect(providerLinkLabel(link(null))).toBe("Hardcover");
  });
});
