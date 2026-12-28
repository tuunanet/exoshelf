import { describe, expect, it, vi } from "vite-plus/test";

import { registerIpcHandlers, type IpcHandler } from "../../../electron/main/ipcHandlers";
import { IssuedPaths, validateInvokeParams } from "../../../electron/main/ipcPolicy";
import { IPC_CHANNELS, SIDECAR_METHODS } from "../../../electron/shared/pathSchema";

const ALLOWED = "app://bundle/index.html";
const CONSENT = {
  deviceAccountId: 101,
  targetAccountId: 202,
  consentedAt: "2026-01-01T00:00:00.000Z",
};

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
    recoveryConsent: vi.fn(async () => CONSENT),
    recoveryGrant: vi.fn(async () => ({ recoveryConsent: CONSENT }) as never),
    recoveryRevoke: vi.fn(async () => ({ recoveryConsent: null }) as never),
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

describe("Hardcover recovery consent IPC", () => {
  it("exposes read, grant and revoke, and takes no request body", async () => {
    const { handlers, hardcover } = harness();

    await expect(
      handlers.get(IPC_CHANNELS.hardcoverRecoveryConsent)!(senderEvent()),
    ).resolves.toEqual(CONSENT);
    expect(hardcover.recoveryConsent).toHaveBeenCalled();

    await expect(
      handlers.get(IPC_CHANNELS.hardcoverRecoveryConsentGrant)!(senderEvent(), {}),
    ).resolves.toMatchObject({ recoveryConsent: CONSENT });
    expect(hardcover.recoveryGrant).toHaveBeenCalled();

    await expect(
      handlers.get(IPC_CHANNELS.hardcoverRecoveryConsentRevoke)!(senderEvent(), {}),
    ).resolves.toEqual({ recoveryConsent: null });
    expect(hardcover.recoveryRevoke).toHaveBeenCalled();
  });

  it("never lets the renderer submit its own pair, ids or payloads", async () => {
    const { handlers, hardcover } = harness();
    for (const channel of [
      IPC_CHANNELS.hardcoverRecoveryConsent,
      IPC_CHANNELS.hardcoverRecoveryConsentGrant,
      IPC_CHANNELS.hardcoverRecoveryConsentRevoke,
    ]) {
      for (const request of [
        [],
        { deviceAccountId: 101 },
        { targetAccountId: 202 },
        { deviceAccountId: 101, targetAccountId: 202 },
        { consentedAt: "2026-01-01T00:00:00.000Z" },
        "grant",
      ]) {
        await expect(handlers.get(channel)!(senderEvent(), request)).rejects.toThrow(
          /recovery consent request/i,
        );
      }
    }
    expect(hardcover.recoveryConsent).not.toHaveBeenCalled();
    expect(hardcover.recoveryGrant).not.toHaveBeenCalled();
    expect(hardcover.recoveryRevoke).not.toHaveBeenCalled();
  });

  it("accepts a positive confirm-source account id and rejects other payloads", async () => {
    const { handlers, hardcover } = harness();
    const channel = IPC_CHANNELS.hardcoverRecoveryConfirmSource;
    await expect(
      handlers.get(channel)!(senderEvent(), { sourceAccountId: 101 }),
    ).resolves.toBeNull();
    expect(hardcover.recoveryConfirmSource).toHaveBeenCalledWith({ sourceAccountId: 101 });
    for (const request of [
      undefined,
      {},
      { sourceAccountId: 0 },
      { sourceAccountId: -1 },
      { sourceAccountId: 1.5 },
      { sourceAccountId: "101" },
      { sourceAccountId: 101, extra: true },
      [],
    ]) {
      await expect(handlers.get(channel)!(senderEvent(), request)).rejects.toThrow(
        /recovery source request/i,
      );
    }
  });

  it("gates the sender and keeps the consent store out of renderer reach", async () => {
    const { handlers, hardcover } = harness();
    await expect(
      handlers.get(IPC_CHANNELS.hardcoverRecoveryConsentGrant)!(
        senderEvent("app://evil/index.html"),
      ),
    ).rejects.toThrow(/sender/);
    expect(hardcover.recoveryGrant).not.toHaveBeenCalled();

    for (const method of [
      "hardcover_set_recovery_consent",
      "hardcover_clear_recovery_consent",
      "hardcover_get_recovery_dirty_reads",
      "hardcover_set_recovery_dirty_reads",
    ]) {
      expect(SIDECAR_METHODS.has(method)).toBe(false);
      expect(() => validateInvokeParams(method, {}, new IssuedPaths())).toThrow(
        /method not allowed/,
      );
    }
  });
});
