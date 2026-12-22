import { describe, expect, it } from "vite-plus/test";

import { AccountIdentity } from "../../../electron/main/hardcoverIdentity";
import { HardcoverProgressSync } from "../../../electron/main/hardcoverProgress";
import type { HardcoverStateStore, HardcoverStatus } from "../../../electron/main/hardcoverTypes";
import { makeHardcoverStatus } from "../factories";
import { graphqlVariables, harness, UID_A, type Harness } from "./matchingHarness";
import { baseOptions, Clock, settle, queue } from "./progressHarness";

const CUTOFF = "2026-01-01T01:00:00.000Z";

interface Gate {
  owner: boolean;
  epoch: number;
  cutoff: string | null;
}

function storeWith(status: Partial<HardcoverStatus>): HardcoverStateStore {
  const current: HardcoverStatus = makeHardcoverStatus(status);
  return {
    read: async () => current,
    setEnabled: async () => current,
    setSession: async () => current,
    confirmAccount: async () => current,
    declineAccount: async () => current,
  };
}

describe("future-only consent gate (exoshelf-8sfi.2)", () => {
  describe("AccountIdentity.futureOnlyConsent", () => {
    it("returns the cutoff for the verified account's future-only decision", async () => {
      const identity = new AccountIdentity();
      identity.setVerified(202);
      const state = storeWith({
        accountId: 101,
        verifiedAccountId: 202,
        writeHold: "different_account",
        syncChoice: { accountId: 202, choice: "future_only", consentedAt: CUTOFF },
      });
      await expect(identity.futureOnlyConsent(state)).resolves.toBe(CUTOFF);
    });

    it("never applies a decision that belongs to a different account", async () => {
      const identity = new AccountIdentity();
      identity.setVerified(203);
      const state = storeWith({
        accountId: 101,
        verifiedAccountId: 203,
        writeHold: "different_account",
        syncChoice: { accountId: 202, choice: "future_only", consentedAt: CUTOFF },
      });
      await expect(identity.futureOnlyConsent(state)).resolves.toBeNull();
    });

    it("keeps the hold for an explicit pause, the owner, and unverified sessions", async () => {
      const identity = new AccountIdentity();
      identity.setVerified(202);
      const paused = storeWith({
        accountId: 101,
        verifiedAccountId: 202,
        writeHold: "different_account",
        syncChoice: { accountId: 202, choice: "paused", consentedAt: CUTOFF },
      });
      await expect(identity.futureOnlyConsent(paused)).resolves.toBeNull();

      const owner = storeWith({
        accountId: 202,
        verifiedAccountId: 202,
        writeHold: "none",
        syncChoice: { accountId: 202, choice: "future_only", consentedAt: CUTOFF },
      });
      await expect(identity.futureOnlyConsent(owner)).resolves.toBeNull();

      identity.setVerified(null);
      await expect(identity.futureOnlyConsent(paused)).resolves.toBeNull();
    });

    it("keeps the hold outside the different-account state", async () => {
      const identity = new AccountIdentity();
      identity.setVerified(202);
      const legacy = storeWith({
        accountId: null,
        verifiedAccountId: 202,
        writeHold: "legacy_declined",
        syncChoice: { accountId: 202, choice: "future_only", consentedAt: CUTOFF },
      });
      await expect(identity.futureOnlyConsent(legacy)).resolves.toBeNull();
    });
  });

  describe("progress drain under consent", () => {
    async function gatedHarness(initial: Gate): Promise<{
      current: Harness;
      clock: Clock;
      sync: HardcoverProgressSync;
      gate: Gate;
    }> {
      const current = await harness(baseOptions());
      const clock = new Clock();
      const gate: Gate = { ...initial };
      const sync = new HardcoverProgressSync({
        graphql: (query, variables) => current.adapter.graphql(query, variables),
        sidecar: current.sidecar,
        now: () => clock.now,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
        identity: {
          epoch: () => gate.epoch,
          isOwner: async () => gate.owner,
          consent: async () => gate.cutoff,
        },
      });
      return { current, clock, sync, gate };
    }

    it("sends a turn queued after the consent to the verified account", async () => {
      const { current, clock, sync } = await gatedHarness({
        owner: false,
        epoch: 1,
        cutoff: CUTOFF,
      });
      current.sidecar.pending.clear();
      current.sidecar.pending.set(UID_A, {
        bookUid: UID_A,
        provider: "hardcover",
        progressPercent: 60,
        queuedAt: "2026-01-01T02:00:00.000Z",
      });
      await queue(sync);
      await clock.advance(10 * 60_000);
      await settle();

      expect(graphqlVariables(current, "update_user_book_read")).toHaveLength(1);
      expect(current.sidecar.methods()).toContain("ack_provider_progress");
      expect([...current.sidecar.pending.keys()]).toEqual([]);
      sync.stop();
    });

    it("never sends a turn queued before the consent", async () => {
      const { current, clock, sync } = await gatedHarness({
        owner: false,
        epoch: 1,
        cutoff: CUTOFF,
      });
      await queue(sync);
      await clock.advance(10 * 60_000);
      await settle();

      expect(graphqlVariables(current, "ReaderProgress")).toHaveLength(0);
      expect(current.sidecar.methods()).not.toContain("ack_provider_progress");
      expect([...current.sidecar.pending.keys()]).toEqual([UID_A]);
      sync.stop();
    });

    it("keeps writes held while no consent applies", async () => {
      const { current, clock, sync } = await gatedHarness({ owner: false, epoch: 1, cutoff: null });
      await queue(sync);
      await clock.advance(10 * 60_000);
      await settle();

      expect(current.sidecar.methods()).not.toContain("get_pending_provider_progress");
      expect(graphqlVariables(current, "ReaderProgress")).toHaveLength(0);
      expect([...current.sidecar.pending.keys()]).toEqual([UID_A]);
      sync.stop();
    });

    it("runs for the owner whatever the recorded decision says", async () => {
      const { current, clock, sync } = await gatedHarness({ owner: true, epoch: 1, cutoff: null });
      await queue(sync);
      await clock.advance(10 * 60_000);
      await settle();

      expect(current.sidecar.methods()).toContain("ack_provider_progress");
      expect([...current.sidecar.pending.keys()]).toEqual([]);
      sync.stop();
    });
  });
});
