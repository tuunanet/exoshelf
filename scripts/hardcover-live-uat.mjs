#!/usr/bin/env node
/**
 * Opt-in live UAT against two real Hardcover accounts with personal access
 * keys. Never runs in CI. Tokens come from --tokens, HARDCOVER_UAT_TOKENS or
 * ~/.config/exoshelf-uat/tokens.json as {"a":"...","b":"..."}.
 *
 * Scenarios: daily, lifecycle, isolation, recovery, recovery-edge, same-account.
 * Every scenario gets a fresh scratch profile; both Hardcover libraries are
 * wiped before and after each scenario and once more in the runner's finally,
 * so both end with zero books. Artifacts land in artifacts/live-uat/<run-id>/.
 */
import fs from "node:fs";
import path from "node:path";

import {
  closeApp,
  fetchMe,
  listUserBooks,
  loadTokens,
  makeProfile,
  screenshot,
  validateBuild,
  wipeLibrary,
} from "./hardcover-live-uat-support.mjs";
import { runDaily } from "./live-uat-daily.mjs";
import { runIsolation } from "./live-uat-accounts.mjs";
import { runLifecycle } from "./live-uat-lifecycle.mjs";
import { runRecovery } from "./live-uat-recovery.mjs";
import { runRecoveryEdge, runSameAccountRecovery } from "./live-uat-recovery-edge.mjs";

const RUNNERS = {
  daily: runDaily,
  lifecycle: runLifecycle,
  isolation: runIsolation,
  recovery: runRecovery,
  "recovery-edge": runRecoveryEdge,
  "same-account": runSameAccountRecovery,
};
const ALL = ["daily", "lifecycle", "isolation", "recovery", "recovery-edge", "same-account"];

function parseArgs(argv) {
  let tokensPath = process.env.HARDCOVER_UAT_TOKENS;
  const selected = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--tokens") tokensPath = argv[++i];
    else if (arg === "--scenario") selected.push(...String(argv[++i]).split(","));
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "usage: node scripts/hardcover-live-uat.mjs [--tokens <tokens.json>] [--scenario <name[,name...]>]",
      );
      process.exit(0);
    } else throw new Error(`unknown argument: ${arg}`);
  }
  const scenarios = (selected.length > 0 ? selected : ALL)
    .map((s) => (s === "all" ? ALL : s))
    .flat();
  const unique = [...new Set(scenarios)];
  for (const name of unique) if (!RUNNERS[name]) throw new Error(`unknown scenario "${name}"`);
  return {
    tokensPath:
      tokensPath ?? path.join(process.env.HOME ?? "", ".config", "exoshelf-uat", "tokens.json"),
    scenarios: unique,
  };
}

function writeSummaries(runDir, runId, accounts, report) {
  fs.writeFileSync(path.join(runDir, "summary.json"), `${JSON.stringify(report, null, 2)}\n`);
  const lines = [
    `# Hardcover live UAT ${runId}`,
    "",
    `Result: ${report.result}`,
    `Accounts: A=@${accounts.a.username} (#${accounts.a.id}), B=@${accounts.b.username} (#${accounts.b.id})`,
    "",
  ];
  for (const scenario of report.scenarios) {
    lines.push(`## Scenario: ${scenario.name} — ${scenario.result}`, "");
    lines.push("| Step | Result | Detail |", "| --- | --- | --- |");
    for (const entry of scenario.steps ?? []) {
      lines.push(
        `| ${entry.name} | ${entry.status} | ${String(entry.detail).replace(/\|/g, "\\|")} |`,
      );
    }
    lines.push("", `Cleanup: ${JSON.stringify(scenario.cleanup ?? null)}`, "");
    if (scenario.scratchKept) lines.push(`Kept scratch profile: ${scenario.scratch}`, "");
    if (scenario.error) lines.push(`Error: ${scenario.error}`, "");
  }
  lines.push(`Final cleanup: ${JSON.stringify(report.cleanup)}`, "");
  fs.writeFileSync(path.join(runDir, "summary.md"), lines.join("\n"));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  validateBuild();
  const tokens = loadTokens(args.tokensPath);
  const accounts = { a: await fetchMe(tokens.a), b: await fetchMe(tokens.b) };
  if (accounts.a.id === accounts.b.id)
    throw new Error("tokens belong to the same Hardcover account; supply two accounts");

  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const runDir = path.join(repoRoot, "artifacts", "live-uat", runId);
  fs.mkdirSync(runDir, { recursive: true });

  const report = {
    runId,
    result: "fail",
    scenarios: args.scenarios.map((name) => ({ name, result: "pending" })),
    cleanup: null,
  };
  console.log(`[live-uat] scenarios: ${args.scenarios.join(", ")}`);
  console.log(
    `[live-uat] accounts: A=@${accounts.a.username} (#${accounts.a.id}), B=@${accounts.b.username} (#${accounts.b.id})`,
  );
  console.log(`[live-uat] artifacts: ${runDir}`);

  const cleanBoth = async () => {
    const removedA = await wipeLibrary(tokens.a);
    const removedB = await wipeLibrary(tokens.b);
    const remainingA = (await listUserBooks(tokens.a)).length;
    const remainingB = (await listUserBooks(tokens.b)).length;
    return { removedA, removedB, remainingA, remainingB };
  };

  try {
    for (let index = 0; index < args.scenarios.length; index += 1) {
      const name = args.scenarios[index];
      const scenarioDir = path.join(runDir, name);
      fs.mkdirSync(scenarioDir, { recursive: true });
      const slot = report.scenarios[index];
      const profile = makeProfile();
      if (path.resolve(profile.artifactsDir) !== path.resolve(scenarioDir)) {
        fs.rmSync(profile.artifactsDir, { recursive: true, force: true });
      }
      profile.artifactsDir = scenarioDir;
      fs.mkdirSync(scenarioDir, { recursive: true });
      const state = { app: null, page: null };
      slot.result = "fail";
      slot.error = null;
      slot.steps = [];
      const step = async (stepName, fn) => {
        const started = Date.now();
        try {
          const detail = await fn();
          slot.steps.push({
            name: stepName,
            status: "pass",
            detail: detail ?? "",
            ms: Date.now() - started,
          });
          console.log(`[${name}] ✓ ${stepName}${detail ? `: ${detail}` : ""}`);
        } catch (error) {
          slot.steps.push({
            name: stepName,
            status: "fail",
            detail: error.message,
            ms: Date.now() - started,
          });
          console.error(`[${name}] ✗ ${stepName}: ${error.message}`);
          throw error;
        }
      };

      console.log(`\n[${name}] starting`);
      try {
        const pre = await cleanBoth();
        if (pre.remainingA !== 0 || pre.remainingB !== 0)
          throw new Error(`pre-clean left books: ${JSON.stringify(pre)}`);
        await RUNNERS[name]({ tokens, accounts, profile, state, step });
        slot.result = "pass";
      } catch (error) {
        slot.error = error instanceof Error ? error.message : String(error);
        if (state.page) await screenshot(state.page, profile, "99-failure.png");
      } finally {
        await closeApp(state);
        try {
          slot.cleanup = await cleanBoth();
          if (slot.cleanup.remainingA !== 0 || slot.cleanup.remainingB !== 0)
            throw new Error(`post-scenario wipe left books: ${JSON.stringify(slot.cleanup)}`);
          console.log(`[${name}] cleanup: both libraries empty`);
        } catch (error) {
          slot.cleanup = { error: error.message };
          slot.result = "fail";
          console.error(`[${name}] cleanup failed: ${error.message}`);
        }
        slot.scratchKept = slot.result !== "pass";
        if (slot.scratchKept) {
          slot.scratch = profile.scratch;
          console.error(`[${name}] profile kept for debugging: ${profile.scratch}`);
        } else {
          fs.rmSync(profile.scratch, { recursive: true, force: true });
        }
        writeSummaries(runDir, runId, accounts, report);
      }
    }
  } finally {
    try {
      report.cleanup = await cleanBoth();
      if (report.cleanup.remainingA !== 0 || report.cleanup.remainingB !== 0) {
        report.result = "fail";
      }
    } catch (error) {
      report.cleanup = { error: error.message };
    }
    report.result =
      report.cleanup?.remainingA === 0 &&
      report.cleanup?.remainingB === 0 &&
      report.scenarios.every((s) => s.result === "pass")
        ? "pass"
        : "fail";
    writeSummaries(runDir, runId, accounts, report);
  }
  console.log(`[live-uat] result: ${report.result}; summary: ${path.join(runDir, "summary.md")}`);
  process.exitCode = report.result === "pass" ? 0 : 1;
}

main().catch((error) => {
  console.error(`[live-uat] fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
