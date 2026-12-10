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
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Uint8Array;
  decryptString(encrypted: Uint8Array): string;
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
  return {
    accessToken: record.accessToken,
    refreshToken: record.refreshToken,
    expiresAt: record.expiresAt,
    username: username ?? null,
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
  let loaded = false;

  const encryptionAvailable = (): boolean => {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  };

  return {
    async load(): Promise<HardcoverCredentials | null> {
      if (loaded) return memory;
      loaded = true;
      if (!encryptionAvailable()) return null;
      try {
        const encrypted = await fs.readFile(filePath);
        const parsed = parseCredentials(JSON.parse(safeStorage.decryptString(encrypted)));
        memory = parsed;
        return parsed;
      } catch {
        memory = null;
        return null;
      }
    },

    async save(credentials: HardcoverCredentials): Promise<void> {
      memory = credentials;
      loaded = true;
      if (!encryptionAvailable()) return;
      const encrypted = safeStorage.encryptString(JSON.stringify(credentials));
      await fs.mkdir(dirname(filePath), { recursive: true });
      const temporary = `${filePath}.tmp`;
      await fs.writeFile(temporary, encrypted);
      await fs.rename(temporary, filePath);
    },

    async clear(): Promise<void> {
      memory = null;
      loaded = true;
      if (!encryptionAvailable()) return;
      try {
        await fs.unlink(filePath);
      } catch {
        // Already gone is the desired state.
      }
    },
  };
}
