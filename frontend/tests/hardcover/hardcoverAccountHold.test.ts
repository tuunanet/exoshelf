import { describe, expect, it } from "vite-plus/test";

import { HardcoverProgressSync } from "../../../electron/main/hardcoverProgress";
import { graphqlVariables, harness, UID_A, type Harness } from "./matchingHarness";
import { baseOptions, Clock, settle, queue } from "./progressHarness";

interface Identity {
  owner: boolean;
  epoch: number;
}

async function heldHarness(initial: Identity): Promise<{
  current: Harness;
  clock: Clock;
  sync: HardcoverProgressSync;
  identity: Identity;
}> {
  const current = await harness(baseOptions());
  const clock = new Clock();
  const identity: Identity = { ...initial };
  const sync = new HardcoverProgressSync({
    graphql: (query, variables) => current.adapter.graphql(query, variables),
    sidecar: current.sidecar,
    now: () => clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    identity: {
      epoch: () => identity.epoch,
      isOwner: async () => identity.owner,
      consent: async () => null,
    },
  });
  return { current, clock, sync, identity };
}

describe("progress sync account hold (exoshelf-8sfi.1)", () => {
  it("keeps the queued turn when the verified account does not own the held work", async () => {
    const { current, clock, sync } = await heldHarness({ owner: false, epoch: 1 });
    await queue(sync);
    await clock.advance(10 * 60_000);
    await settle();

    expect(current.sidecar.methods()).not.toContain("get_pending_provider_progress");
    expect(graphqlVariables(current, "ReaderProgress")).toHaveLength(0);
    expect([...current.sidecar.pending.keys()]).toEqual([UID_A]);
    sync.stop();
  });

  it("resumes the held queue once the verified owner returns", async () => {
    const { current, clock, sync, identity } = await heldHarness({ owner: false, epoch: 1 });
    await queue(sync);
    await clock.advance(10 * 60_000);
    await settle();
    expect(current.sidecar.methods()).not.toContain("ack_provider_progress");

    identity.owner = true;
    identity.epoch += 1;
    sync.handleIdentityChanged();
    await settle();
    await clock.advance(60_000);
    await settle();

    expect(current.sidecar.methods()).toContain("ack_provider_progress");
    expect([...current.sidecar.pending.keys()]).toEqual([]);
    sync.stop();
  });

  it("drops an in-flight send and its ack when the identity changes mid-send", async () => {
    const { current, clock, identity } = await heldHarness({ owner: true, epoch: 1 });
    const adapterGraphql = current.adapter.graphql.bind(current.adapter);
    let mutationSeen = false;
    const sync = new HardcoverProgressSync({
      graphql: async (query, variables) => {
        if (query.includes("insert_user_book") || query.includes("update_user_book_read")) {
          mutationSeen = true;
          identity.epoch += 1;
          identity.owner = false;
        }
        return adapterGraphql(query, variables);
      },
      sidecar: current.sidecar,
      now: () => clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      identity: {
        epoch: () => identity.epoch,
        isOwner: async () => identity.owner,
        consent: async () => null,
      },
    });

    await queue(sync);
    await clock.advance(10 * 60_000);
    await settle();

    expect(mutationSeen).toBe(true);
    expect(current.sidecar.methods()).not.toContain("ack_provider_progress");
    expect(current.sidecar.methods()).not.toContain("set_provider_match_user_book");
    expect([...current.sidecar.pending.keys()]).toEqual([UID_A]);
    sync.stop();
  });
});
