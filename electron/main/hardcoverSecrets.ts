import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { HardcoverCredentials, HardcoverSecretStore } from "./hardcover";

/**
 * OS-key-store-backed token storage (ADR 0025 D2). `safeStorage` encrypts the
 * pair with the login keychain / libsecret key; when no key store is
 * available the pair stays in memory for this run and is never written to
 * disk. Nothing here touches the network.
 */

export interface SafeStorageLike {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plain: string): Promise<Uint8Array>;
  decryptStringAsync(encrypted: Uint8Array): Promise<{ result: string; shouldReEncrypt: boolean }>;
}

export interface SecretFileSystem {
  mkdir(path: string, options: { recursive: true }): Promise<unknown>;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

const NODE_FS: SecretFileSystem = {
  mkdir,
  readFile: async (path) => new Uint8Array(await readFile(path)),
  writeFile,
  rename,
  unlink,
};

function parseCredentials(raw: unknown): HardcoverCredentials | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.accessToken !== "string" || record.accessToken.length === 0) return null;
  if (typeof record.refreshToken !== "string" || record.refreshToken.length === 0) return null;
  if (typeof record.expiresAt !== "number" || !Number.isFinite(record.expiresAt)) return null;
  const username = record.username;
  if (username !== null && typeof username !== "string") return null;
  // Pairs stored before identity verification existed carry no id.
  const accountId = record.accountId;
  return {
    accessToken: record.accessToken,
    refreshToken: record.refreshToken,
    expiresAt: record.expiresAt,
    username: username ?? null,
    accountId: typeof accountId === "number" && Number.isSafeInteger(accountId) ? accountId : null,
  };
}

export function createHardcoverSecretStore(options: {
  safeStorage: SafeStorageLike;
  filePath: string;
  fs?: SecretFileSystem;
}): HardcoverSecretStore {
  const { safeStorage, filePath } = options;
  const fs = options.fs ?? NODE_FS;
  let memory: HardcoverCredentials | null = null;
  let loadPromise: Promise<HardcoverCredentials | null> | null = null;
  let revision = 0;

  const encryptionAvailable = async (): Promise<boolean> => {
    try {
      return await safeStorage.isAsyncEncryptionAvailable();
    } catch {
      return false;
    }
  };

  const writeAtomically = async (data: Uint8Array): Promise<void> => {
    await fs.mkdir(dirname(filePath), { recursive: true });
    const temporary = `${filePath}.tmp`;
    await fs.writeFile(temporary, data);
    await fs.rename(temporary, filePath);
  };

  return {
    load(): Promise<HardcoverCredentials | null> {
      if (loadPromise !== null) return loadPromise;
      const startedAt = revision;
      loadPromise = (async () => {
        if (!(await encryptionAvailable())) return null;
        try {
          const encrypted = await fs.readFile(filePath);
          const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(encrypted);
          const loaded = parseCredentials(JSON.parse(result));
          if (revision === startedAt) memory = loaded;
          const current = revision === startedAt ? loaded : memory;
          if (shouldReEncrypt && current !== null) {
            // The key rotated: persist the pair under the new one. The old file
            // still decrypts, so a failed rewrite is worth swallowing.
            try {
              await writeAtomically(await safeStorage.encryptStringAsync(result));
            } catch {
              // Keep the credentials; the next load retries the rewrite.
            }
          }
          return current;
        } catch {
          if (revision === startedAt) memory = null;
          return null;
        }
      })();
      return loadPromise;
    },

    async save(credentials: HardcoverCredentials): Promise<void> {
      revision += 1;
      memory = credentials;
      loadPromise = Promise.resolve(credentials);
      if (!(await encryptionAvailable())) return;
      // Rejection policy: a failed encryption fails the save loudly instead of
      // degrading to memory-only, so the caller can report it.
      const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(credentials));
      await writeAtomically(encrypted);
    },

    async clear(): Promise<void> {
      revision += 1;
      memory = null;
      loadPromise = Promise.resolve(null);
      if (!(await encryptionAvailable())) return;
      try {
        await fs.unlink(filePath);
      } catch {
        // Already gone is the desired state.
      }
    },
  };
}
