#!/usr/bin/env node
// npm audit gate (issue #89, S-2): fails on npm advisories at or above
// HIGH severity unless they carry a triage entry below. Runs against the
// pnpm workspace lockfile (dev dependencies included: electron, vite and
// friends are exactly the packages that execute at build time). Policy and
// procedure: docs/SUPPLY_CHAIN.md.
import { execFileSync } from "node:child_process";

const SEVERITY_RANK = { low: 1, moderate: 2, high: 3, critical: 4 };
const BLOCK_AT = "high";

// Triage list: advisories accepted with a reason and a revisit date.
// Match by npm advisory id (bulk advisory format) or package name. Only
// entries in this list keep the gate green; everything else at or above
// BLOCK_AT fails. Add an entry only when no viable upgrade exists.
const VITE_PLUS_TRIAGE_REASON =
  "The patched releases are younger than the 30-day release-age floor (S-5): " +
  "vite-plus 1.11.1 shipped 2026-12-18 and 1.12.0 shipped 2026-12-24, while the tree is " +
  "on 1.5.1. Moving to 1.12.0 also pulls the welded toolchain train (vite-plus-core " +
  "8.4.5000, vitest 5.1.2, oxlint 1.99.0, oxfmt 0.84.0), which is a separate dependency " +
  "change. Dev-only build/test tooling, not packaged: every advisory requires running " +
  "vite-plus against untrusted repository metadata, .npmrc, package-manager selection or " +
  "shell-completion input, while this repository's configuration is first-party. Move to " +
  "vite-plus 1.12.0 once it matures (2027-01-23).";

const TRIAGE = [
  // { id: "GHSA-example-0000", module: "package-name", reason: "...", revisit: "2027-01-01" },
  {
    id: "GHSA-vfj7-8cjw-p6xm",
    module: "braces",
    reason:
      "No upstream fix: 3.0.3 (2024-05-21) is the latest release and the advisory lists " +
      "no patched version (micromatch/braces#70 open). Dev-only: braces reaches the tree " +
      "through micromatch <- fast-glob (@ts-morph/common, shadcn) and expands glob patterns " +
      "from first-party config (vitest, tailwind, package globs); no untrusted pattern is " +
      "ever compiled, and nothing here ships in the packaged app.",
    revisit: "2026-11-12",
  },
  {
    id: "GHSA-gcqx-w48m-w2h4",
    module: "deepmerge",
    reason:
      "No upstream fix: 4.3.1 (2023-03-16) is the latest release and the advisory lists " +
      "no patched version. Low severity and dev-only: deepmerge reaches the tree through " +
      "shadcn's CLI, while the app imports only shadcn/tailwind.css, so mergeObject() is " +
      "never called at build or runtime and nothing ships in the packaged app.",
    revisit: "2026-11-29",
  },
  {
    id: "GHSA-mrhx-c7xc-m3w5",
    module: "zod",
    reason:
      "The fix (>=4.6.6; 4.6.7 shipped 2026-10-12) is younger than the 30-day " +
      "release-age floor (S-5), and fresh resolution keeps the mature 3.25.76 because " +
      "every parent range admits both lines. Dev-only: zod validates input for graft's " +
      "CLI clients (openai/@anthropic-ai/sdk) and shadcn's MCP sdk, never the packaged " +
      "app. Upgrade lands with the regular train once 4.6.7 matures (Dependabot " +
      "bypasses the cooldown for security updates).",
    revisit: "2026-11-11",
  },
  {
    id: "GHSA-c6wh-w8c3-cv3g",
    module: "glob",
    reason:
      "No viable upgrade for the dev-only packaging paths that need glob 7's callback/sync API: " +
      "the patched glob 14 drops the callback form, so @electron/asar 3.4.1's promisify(glob) " +
      "hangs and rimraf 2.6.3's callback path breaks. electron-builder 26.18.0 pins " +
      "@electron/asar 3.4.1, @electron/universal 2.0.3 requires its 3.x line, and " +
      "electron-winstaller's temp 0.9.4 pulls rimraf 2.6.3. Nothing is packaged, and the " +
      "vulnerable brace handling needs a root/cwd path containing braces from untrusted input; " +
      "all callers use first-party workspace/build paths without braces and first-party " +
      "patterns. Revisit when electron-builder adopts @electron/asar 4 (glob 14).",
    revisit: "2027-03-15",
  },
  {
    id: "GHSA-rwwr-mcmf-whxp",
    module: "plist",
    reason:
      "No viable upgrade: the fix (>=5.0.1; 5.0.1 shipped 2026-11-06, past the 30-day floor) " +
      "is a different major than every parent asks. The tree resolves plist 3.1.0 through " +
      "electron-builder 26.18.0's mac packaging toolchain — app-builder-lib 26.18.0 pins it " +
      "exactly, @electron/osx-sign 1.3.3 asks ^3.0.5, @electron/universal 2.0.3 asks ^3.1.0 — " +
      "and the newest releases still cap at 3.x (app-builder-lib 26.18.1 pins 3.1.0 exactly, " +
      "osx-sign 2.7.2 asks ^3.0.5), so no range admits it and forcing plist 5 under an exact " +
      "parent pin is a major API jump in tooling this tree never executes: the parser runs " +
      "only when signing mac packages and building DMGs, releases build and publish Linux " +
      "packages only, and the plists it would read are first-party, so the recursion path " +
      "never sees untrusted input. Nothing is packaged. Revisit when app-builder-lib adopts " +
      "plist 5.",
    revisit: "2027-03-31",
  },
  {
    id: "GHSA-w3fr-4c3g-xhw3",
    module: "vite-plus",
    reason: VITE_PLUS_TRIAGE_REASON,
    revisit: "2027-01-23",
  },
  {
    id: "GHSA-9hp4-wvx6-pwcw",
    module: "vite-plus",
    reason: VITE_PLUS_TRIAGE_REASON,
    revisit: "2027-01-23",
  },
  {
    id: "GHSA-h9gv-f842-2hfx",
    module: "vite-plus",
    reason: VITE_PLUS_TRIAGE_REASON,
    revisit: "2027-01-23",
  },
  {
    id: "GHSA-ff83-cvp9-h5h3",
    module: "vite-plus",
    reason: VITE_PLUS_TRIAGE_REASON,
    revisit: "2027-01-23",
  },
  {
    id: "GHSA-wjh6-3hx9-jchm",
    module: "vite-plus",
    reason: VITE_PLUS_TRIAGE_REASON,
    revisit: "2027-01-23",
  },
];

// Returns { blocked, accepted, informational } for the bulk advisory JSON
// (`pnpm audit --json`). `triage` defaults to the real list; --self-test
// injects its own.
export function evaluate(advisories, triage = TRIAGE) {
  const blocked = [];
  const accepted = [];
  const informational = [];
  for (const a of Object.values(advisories ?? {})) {
    const severity = a.severity ?? "unknown";
    const triaged = triage.some((t) => t.id === a.id || t.module === a.module_name);
    if (triaged) accepted.push(a);
    else if ((SEVERITY_RANK[severity] ?? 0) >= SEVERITY_RANK[BLOCK_AT]) blocked.push(a);
    else informational.push(a);
  }
  blocked.sort((x, y) => (x.module_name ?? "").localeCompare(y.module_name ?? ""));
  return { blocked, accepted, informational };
}

// Shape guard for the `pnpm audit --json` report. A missing or malformed
// advisories key is a tool error (exit 2), never an empty audit: pnpm has
// moved audit output before, and silently reading zero advisories would
// fail the gate open exactly when the output format changed under us.
export function extractAdvisories(report) {
  const advisories = report?.advisories;
  if (advisories === null || typeof advisories !== "object" || Array.isArray(advisories)) {
    throw new Error("unexpected pnpm audit --json shape: no advisories object");
  }
  return advisories;
}

function selfTest() {
  const cases = [
    { name: "clean audit passes", advisories: {}, triage: [], wantBlocked: 0 },
    {
      name: "untriaged high severity fails",
      advisories: { 1: { id: 1, module_name: "left-pad", severity: "high", title: "fixture" } },
      triage: [],
      wantBlocked: 1,
    },
    {
      name: "untriaged critical fails",
      advisories: { 2: { id: 2, module_name: "evil", severity: "critical", title: "fixture" } },
      triage: [],
      wantBlocked: 1,
    },
    {
      name: "low severity is informational",
      advisories: { 3: { id: 3, module_name: "minor", severity: "low", title: "fixture" } },
      triage: [],
      wantBlocked: 0,
    },
    {
      name: "triaged advisory passes",
      advisories: { 1: { id: 1, module_name: "left-pad", severity: "high", title: "fixture" } },
      triage: [{ id: 1, module: "left-pad", reason: "fixture", revisit: "2027-01-01" }],
      wantBlocked: 0,
    },
    {
      name: "triage on another package does not mask",
      advisories: { 1: { id: 1, module_name: "left-pad", severity: "high", title: "fixture" } },
      triage: [{ id: 9, module: "other", reason: "fixture", revisit: "2027-01-01" }],
      wantBlocked: 1,
    },
  ];
  let failed = 0;
  for (const c of cases) {
    const got = evaluate(c.advisories, c.triage).blocked.length;
    if (got !== c.wantBlocked) {
      console.error(`FAIL ${c.name}: want ${c.wantBlocked} blocked, got ${got}`);
      failed++;
    } else {
      console.log(`ok   ${c.name}`);
    }
  }
  const shapeCases = [
    {
      name: "advisories object passes the shape guard",
      report: { advisories: {} },
      wantThrow: false,
    },
    { name: "missing advisories key is a tool error", report: {}, wantThrow: true },
    { name: "null advisories is a tool error", report: { advisories: null }, wantThrow: true },
    { name: "array advisories is a tool error", report: { advisories: [] }, wantThrow: true },
  ];
  for (const c of shapeCases) {
    let threw = false;
    try {
      extractAdvisories(c.report);
    } catch {
      threw = true;
    }
    if (threw !== c.wantThrow) {
      console.error(`FAIL ${c.name}`);
      failed++;
    } else {
      console.log(`ok   ${c.name}`);
    }
  }
  return failed;
}

/** Run pnpm audit and return the parsed report; tool failures exit 2. */
function runAudit() {
  let raw;
  try {
    raw = execFileSync("pnpm", ["audit", "--json"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    // pnpm audit exits nonzero when it finds vulnerabilities; the parsed
    // report still arrives on stdout. Only a parse/run failure is a tool
    // error (exit 2).
    if (err.stdout) return JSON.parse(err.stdout);
    console.error("npm-audit-gate: pnpm audit failed to run:", err.message);
    process.exit(2);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    console.error("npm-audit-gate: could not parse pnpm audit --json output");
    process.exit(2);
  }
}

/** Parse the audit report into advisory records; malformed output exits 2. */
function readAdvisories() {
  try {
    return extractAdvisories(runAudit());
  } catch (err) {
    console.error(`npm-audit-gate: ${err.message}`);
    process.exit(2);
  }
}

function main() {
  if (process.argv.includes("--self-test")) {
    process.exit(selfTest() === 0 ? 0 : 1);
  }
  const advisories = readAdvisories();
  const { blocked, accepted, informational } = evaluate(advisories);
  for (const a of accepted) {
    console.log(`triaged: ${a.module_name} ${a.severity} ${a.title ?? ""}`);
  }
  for (const a of informational) {
    console.log(`info:    ${a.module_name} ${a.severity} ${a.title ?? ""} (${a.url ?? "no url"})`);
  }
  if (blocked.length > 0) {
    for (const a of blocked) {
      console.error(
        `BLOCKED  ${a.module_name} ${a.severity}: ${a.title ?? ""} (${a.url ?? "no url"})`,
      );
      console.error(
        `         fix via: pnpm update ${a.module_name} — or triage in scripts/npm-audit-gate.mjs`,
      );
    }
    console.error(`npm-audit-gate: ${blocked.length} untriaged finding(s) at or above ${BLOCK_AT}`);
    process.exit(1);
  }
  console.log("npm-audit-gate: no untriaged high or critical findings");
}

main();
