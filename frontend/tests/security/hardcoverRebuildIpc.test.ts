import { describe, expect, it, vi } from "vite-plus/test";

import { registerIpcHandlers, type IpcHandler } from "../../../electron/main/ipcHandlers";
import { IssuedPaths, validateInvokeParams } from "../../../electron/main/ipcPolicy";
import { IPC_CHANNELS, SIDECAR_METHODS } from "../../../electron/shared/pathSchema";

const ALLOWED = "app://bundle/index.html";
const PREVIEW_ID = "123e4567-e89b-42d3-a456-426614174000";

function senderEvent(url = ALLOWED) {
  return { senderFrame: { url } };
}

function harness() {
  const handlers = new Map<string, IpcHandler>();
  const hardcover = {
    status: vi.fn(),
    signIn: vi.fn(),
    signOut: vi.fn(),
    confirmAccount: vi.fn(),
    declineAccount: vi.fn(),
    matchBook: vi.fn(),
    searchBooks: vi.fn(),
    acceptMatch: vi.fn(),
    pasteLink: vi.fn(),
    readUserBook: vi.fn(),
    setRating: vi.fn(),
    setStatus: vi.fn(),
    readComparison: vi.fn(),
    applyMetadata: vi.fn(),
    rebuildPreview: vi.fn(async () => ({}) as never),
    rebuildCancel: vi.fn(async () => "cancelled" as const),
    rebuildApply: vi.fn(async () => ({
      completed: 0,
      skipped: 0,
      failed: 0,
      outcomes: [],
      retryAvailable: false,
      retryAfterMs: null,
      stopped: null,
    })),
    recoveryConsent: vi.fn(async () => null),
    recoveryGrant: vi.fn(async () => ({}) as never),
    recoveryRevoke: vi.fn(async () => ({}) as never),
    recoveryRun: vi.fn(async () => null),
    recoveryApprove: vi.fn(async () => null),
    recoveryRetry: vi.fn(async () => null),
    recoveryConfirmSource: vi.fn(async () => null),
  };
  registerIpcHandlers((channel, handler) => handlers.set(channel, handler), {
    sidecar: { call: vi.fn() },
    issued: new IssuedPaths(),
    dialog: { showOpenDialog: vi.fn() },
    shell: { showItemInFolder: vi.fn(), openPath: vi.fn() },
    clipboard: { writeText: vi.fn() },
    hardcover,
    storageDirs: { dataDir: "/data", configDir: "/config" },
    debugIpc: false,
  });
  return { handlers, hardcover };
}

describe("Hardcover rebuild IPC", () => {
  it("accepts only a source confirmation for preview, a preview id for cancel, and a preview id for apply", async () => {
    const { handlers, hardcover } = harness();

    await handlers.get(IPC_CHANNELS.hardcoverRebuildPreview)!(senderEvent(), {});
    await handlers.get(IPC_CHANNELS.hardcoverRebuildPreview)!(senderEvent(), {
      confirmedSourceAccountId: 101,
    });
    expect(hardcover.rebuildPreview).toHaveBeenNthCalledWith(1, {
      confirmedSourceAccountId: null,
    });
    expect(hardcover.rebuildPreview).toHaveBeenNthCalledWith(2, {
      confirmedSourceAccountId: 101,
    });

    await expect(
      handlers.get(IPC_CHANNELS.hardcoverRebuildCancel)!(senderEvent(), {
        previewId: PREVIEW_ID,
      }),
    ).resolves.toBe("cancelled");
    expect(hardcover.rebuildCancel).toHaveBeenCalledWith({ previewId: PREVIEW_ID });

    await expect(
      handlers.get(IPC_CHANNELS.hardcoverRebuildApply)!(senderEvent(), {
        previewId: PREVIEW_ID,
      }),
    ).resolves.toMatchObject({ completed: 0 });
    expect(hardcover.rebuildApply).toHaveBeenCalledWith({ previewId: PREVIEW_ID });
  });

  it("rejects renderer-supplied plans, malformed source ids, and malformed preview ids", async () => {
    const { handlers, hardcover } = harness();
    const preview = handlers.get(IPC_CHANNELS.hardcoverRebuildPreview)!;
    for (const request of [
      null,
      [],
      { confirmedSourceAccountId: "101" },
      { confirmedSourceAccountId: 0 },
      { confirmedSourceAccountId: 1.5 },
      { confirmedSourceAccountId: Number.MAX_SAFE_INTEGER + 1 },
      { actions: [] },
      { items: [] },
      { destination: { accountId: 202 } },
    ]) {
      await expect(preview(senderEvent(), request)).rejects.toThrow(/preview request/i);
    }
    expect(hardcover.rebuildPreview).not.toHaveBeenCalled();

    const cancel = handlers.get(IPC_CHANNELS.hardcoverRebuildCancel)!;
    for (const request of [
      null,
      {},
      { previewId: "preview-1" },
      { previewId: 42 },
      { previewId: PREVIEW_ID, actions: [] },
    ]) {
      await expect(cancel(senderEvent(), request)).rejects.toThrow(/cancel request/i);
    }
    expect(hardcover.rebuildCancel).not.toHaveBeenCalled();

    const apply = handlers.get(IPC_CHANNELS.hardcoverRebuildApply)!;
    for (const request of [
      null,
      {},
      { previewId: "preview-1" },
      { previewId: PREVIEW_ID, actions: [] },
      { previewId: PREVIEW_ID, items: [] },
      { previewId: PREVIEW_ID, page: 240 },
    ]) {
      await expect(apply(senderEvent(), request)).rejects.toThrow(/apply request/i);
    }
    expect(hardcover.rebuildApply).not.toHaveBeenCalled();
  });

  it("gates the sender and keeps evidence out of renderer reach", async () => {
    const { handlers, hardcover } = harness();
    await expect(
      handlers.get(IPC_CHANNELS.hardcoverRebuildPreview)!(senderEvent("app://evil/index.html"), {}),
    ).rejects.toThrow(/sender/);
    expect(hardcover.rebuildPreview).not.toHaveBeenCalled();

    expect(SIDECAR_METHODS.has("hardcover_rebuild_evidence")).toBe(false);
    expect(() => validateInvokeParams("hardcover_rebuild_evidence", {}, new IssuedPaths())).toThrow(
      /method not allowed/,
    );
    // Apply is summary approval only: the request carries a preview id and
    // nothing else, so the renderer can never submit its own writes.
    expect(hardcover.rebuildApply).not.toHaveBeenCalled();
  });
});
