import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  createHardcoverSecretStore,
  type SafeStorageLike,
} from "../../../electron/main/hardcoverSecrets";

function fakeSafeStorage(options: { available: boolean; rotateOnce?: boolean }): SafeStorageLike {
  let rotateOnce = options.rotateOnce ?? false;
  let keyVersion = 1;
  return {
    isAsyncEncryptionAvailable: async () => options.available,
    encryptStringAsync: async (plain: string) => {
      const encoded = Buffer.from(plain, "utf8").toString("base64");
      return new TextEncoder().encode(`key${keyVersion}:${encoded}`);
    },
    decryptStringAsync: async (encrypted: Uint8Array) => {
      const raw = Buffer.from(encrypted).toString("utf8");
      const separator = raw.indexOf(":");
      if (raw.slice(0, separator) !== `key${keyVersion}`) {
        throw new Error("the key that wrote this file is gone");
      }
      const result = Buffer.from(raw.slice(separator + 1), "base64").toString("utf8");
      const shouldReEncrypt = rotateOnce;
      rotateOnce = false;
      if (shouldReEncrypt) keyVersion += 1;
      return { result, shouldReEncrypt };
    },
  };
}

const CREDENTIALS = {
  accessToken: "hc_at_secret",
  refreshToken: "hc_rt_secret",
  expiresAt: 1_800_000_000_000,
  username: "Reader",
  accountId: 101,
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
      safeStorage: fakeSafeStorage({ available: true }),
      filePath,
    });

    await store.save(CREDENTIALS);
    const onDisk = await readFile(filePath, "utf8");
    expect(onDisk).not.toContain(CREDENTIALS.accessToken);

    const reloaded = createHardcoverSecretStore({
      safeStorage: fakeSafeStorage({ available: true }),
      filePath,
    });
    expect(await reloaded.load()).toEqual(CREDENTIALS);

    await store.clear();
    expect(await store.load()).toBeNull();
  });

  it("keeps tokens only in memory when no key store is available", async () => {
    const filePath = path.join(dir, "hardcover-tokens");
    const store = createHardcoverSecretStore({
      safeStorage: fakeSafeStorage({ available: false }),
      filePath,
    });

    await store.save(CREDENTIALS);
    expect(await store.load()).toEqual(CREDENTIALS);
    await expect(readFile(filePath, "utf8")).rejects.toThrow();

    const restarted = createHardcoverSecretStore({
      safeStorage: fakeSafeStorage({ available: false }),
      filePath,
    });
    expect(await restarted.load()).toBeNull();
  });

  it("rewrites the stored pair when the key rotates", async () => {
    const filePath = path.join(dir, "hardcover-tokens");
    const keyStore = fakeSafeStorage({ available: true, rotateOnce: true });
    await createHardcoverSecretStore({ safeStorage: keyStore, filePath }).save(CREDENTIALS);
    const beforeRewrite = await readFile(filePath);

    const reloaded = createHardcoverSecretStore({ safeStorage: keyStore, filePath });
    expect(await reloaded.load()).toEqual(CREDENTIALS);
    expect(await readFile(filePath)).not.toEqual(beforeRewrite);

    const afterRewrite = createHardcoverSecretStore({ safeStorage: keyStore, filePath });
    expect(await afterRewrite.load()).toEqual(CREDENTIALS);
  });

  it("shares one in-flight load between concurrent callers", async () => {
    const filePath = path.join(dir, "hardcover-tokens");
    const keyStore = fakeSafeStorage({ available: true });
    await createHardcoverSecretStore({ safeStorage: keyStore, filePath }).save(CREDENTIALS);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    const reader = createHardcoverSecretStore({
      safeStorage: {
        ...keyStore,
        decryptStringAsync: async (encrypted) => {
          reads += 1;
          await gate;
          return keyStore.decryptStringAsync(encrypted);
        },
      },
      filePath,
    });
    const first = reader.load();
    const second = reader.load();
    release();
    expect(await Promise.all([first, second])).toEqual([CREDENTIALS, CREDENTIALS]);
    expect(reads).toBe(1);
  });

  it("rejects the save when encryption fails after signing in", async () => {
    const filePath = path.join(dir, "hardcover-tokens");
    const failing: SafeStorageLike = {
      ...fakeSafeStorage({ available: true }),
      encryptStringAsync: async () => {
        throw new Error("key store refused");
      },
    };
    const store = createHardcoverSecretStore({ safeStorage: failing, filePath });

    await expect(store.save(CREDENTIALS)).rejects.toThrow("key store refused");
    expect(
      await createHardcoverSecretStore({
        safeStorage: fakeSafeStorage({ available: true }),
        filePath,
      }).load(),
    ).toBeNull();
  });
});
