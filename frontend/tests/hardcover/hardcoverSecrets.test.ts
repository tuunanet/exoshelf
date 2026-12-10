import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  createHardcoverSecretStore,
  type SafeStorageLike,
} from "../../../electron/main/hardcoverSecrets";

function fakeSafeStorage(available: boolean): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) =>
      new TextEncoder().encode(Buffer.from(plain, "utf8").toString("base64")),
    decryptString: (encrypted) =>
      Buffer.from(Buffer.from(encrypted).toString("utf8"), "base64").toString("utf8"),
  };
}

const CREDENTIALS = {
  accessToken: "hc_at_secret",
  refreshToken: "hc_rt_secret",
  expiresAt: 1_800_000_000_000,
  username: "Reader",
};

describe("Hardcover secret store", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "exoshelf-hardcover-secrets-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("encrypts the pair to disk when a key store is available", async () => {
    const filePath = path.join(dir, "hardcover-tokens");
    const store = createHardcoverSecretStore({
      safeStorage: fakeSafeStorage(true),
      filePath,
    });

    await store.save(CREDENTIALS);
    const onDisk = await readFile(filePath, "utf8");
    expect(onDisk).not.toContain(CREDENTIALS.accessToken);

    const reloaded = createHardcoverSecretStore({
      safeStorage: fakeSafeStorage(true),
      filePath,
    });
    expect(await reloaded.load()).toEqual(CREDENTIALS);

    await store.clear();
    expect(await store.load()).toBeNull();
  });

  it("keeps tokens only in memory when no key store is available", async () => {
    const filePath = path.join(dir, "hardcover-tokens");
    const store = createHardcoverSecretStore({
      safeStorage: fakeSafeStorage(false),
      filePath,
    });

    await store.save(CREDENTIALS);
    expect(await store.load()).toEqual(CREDENTIALS);
    await expect(readFile(filePath, "utf8")).rejects.toThrow();

    const restarted = createHardcoverSecretStore({
      safeStorage: fakeSafeStorage(false),
      filePath,
    });
    expect(await restarted.load()).toBeNull();
  });
});
