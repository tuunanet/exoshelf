import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { OPERATION_DOCUMENTS } from "../../../tests/support/hardcover/operationDocuments";
import { HARDCOVER_UPSTREAM_CONTRACT } from "../../../tests/support/hardcover/upstreamContract";

const HELD_SCOPES = new Set(Object.keys(HARDCOVER_UPSTREAM_CONTRACT.requiredScopes));
const SOURCE_PATH = path.resolve(
  import.meta.dirname,
  "../../../tests/support/hardcover/upstreamSource.json",
);

/** The root field each document selects, e.g. `query { me { ... } }` -> `me`. */
function rootField(document: string): string {
  const match = document.match(/\{\s*([A-Za-z_][A-Za-z0-9_]*)/);
  if (!match) throw new Error(`no root field in ${document.slice(0, 40)}`);
  return match[1]!;
}

describe("Hardcover upstream contract", () => {
  it("pins the SDK snapshot it was generated from", async () => {
    const source = JSON.parse(await readFile(SOURCE_PATH, "utf8")) as {
      repo: string;
      commit: string;
    };
    expect(HARDCOVER_UPSTREAM_CONTRACT.source.repo).toBe("hardcoverapp/hardcover-sdk");
    expect(HARDCOVER_UPSTREAM_CONTRACT.source.commit).toBe(source.commit);
    expect(HARDCOVER_UPSTREAM_CONTRACT.source.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  it.each(OPERATION_DOCUMENTS)("grants %s through a scope we hold", (_name, document) => {
    const field = rootField(document);
    const entry = HARDCOVER_UPSTREAM_CONTRACT.operations[field];
    expect(entry, `operation ${field} missing from the contract`).toBeDefined();
    const scopes = [...(entry?.read ?? []), ...(entry?.write ?? [])];
    expect(scopes.length, `operation ${field} has no granting scope`).toBeGreaterThan(0);
    expect(
      scopes.some((scope) => HELD_SCOPES.has(scope)),
      `operation ${field} is granted only by scopes we do not hold: ${scopes.join(", ")}`,
    ).toBe(true);
  });

  it("keeps every required scope listing the operations we need", () => {
    for (const [scope, required] of Object.entries(HARDCOVER_UPSTREAM_CONTRACT.requiredScopes)) {
      expect(required.length, `scope ${scope} lists nothing`).toBeGreaterThan(0);
      for (const operation of required) {
        const entry = HARDCOVER_UPSTREAM_CONTRACT.operations[operation];
        if (!entry) continue; // not an operation ExoShelf uses
        const scopes = [...(entry.read ?? []), ...(entry.write ?? [])];
        expect(scopes, `scope ${scope} does not grant ${operation}`).toContain(scope);
      }
    }
  });

  it("reaches search through read:catalog or read:catalog:search", () => {
    const search = HARDCOVER_UPSTREAM_CONTRACT.operations.search;
    const scopes = [...(search?.read ?? []), ...(search?.write ?? [])];
    expect(
      scopes.includes("read:catalog") || scopes.includes("read:catalog:search"),
      `search is granted only by: ${scopes.join(", ")}`,
    ).toBe(true);
  });
});
