# Handoff: Hardcover integration and testing

This file is context for the next agent. The issue tracker (`bd`) owns the
tasks; this document records what shipped, where it lives, what was verified,
and what remains. It is not a parallel task list.

Current state as of 2026-12-16: the documentation and test work are complete
and merged. Open follow-ups are tracked in `bd` (`exoshelf-yoln` covers the
live staging setup).

## What shipped

- PR #555, merge commit `712723b`: `docs/HARDCOVER.md` and
  `docs/HARDCOVER-FLOWS.md` document the implementation, state, IPC surface,
  GraphQL operations, flows with sequence diagrams, failure behavior, and the
  testing direction. `docs/PROVIDERS.md` and `docs/ARCHITECTURE.md` link to
  them.
- PR #556, merge commit `6056185`: the fixture-backed local Hardcover
  endpoint, shared test support, offline Electron E2E phase, parallel CI jobs,
  endpoint seam, schema contract validation, staging smoke script, and docs
  updates.
- A real bug found by the new E2E was fixed in `frontend/src/hooks/useHardcoverMatch.ts`:
  a `hardcover-changed` event arriving after a not-found match used to clear
  the not-found result. A regression test lives in
  `frontend/tests/BookDetailHardcover.test.tsx`.
- Tracker issues `exoshelf-m7un` and `exoshelf-fmtg` record the documentation
  and implementation work. The remaining live staging setup is
  `exoshelf-yoln`.

## Where the code lives

- Shared test support: `tests/support/hardcover/`
  - `fakeHardcoverServer.ts`: OAuth, rotating refresh tokens, GraphQL, covers,
    request recording. Promoted from `frontend/tests/hardcover/`.
  - `fixtureState.ts` and `fixtureModel.ts`: stateful in-memory catalog,
    library entries, reads, and GraphQL operation dispatch. Unknown operations
    return a GraphQL error.
  - `fixtureScenarios.ts`: hand-authored scenarios for the seeded E2E books.
  - `fixtureServer.ts`: `FixtureHardcoverServer` used by unit tests and E2E.
  - `schemaContract.ts` and `graphqlContract.ts`: frozen subset of the public
    Hardcover schema plus a small validator for the operation documents in
    `electron/main/hardcoverConstants.ts`.
- E2E: `e2e/specs/hardcover.e2e.ts` (12 journeys) and
  `e2e/setup/hardcover.ts` (fake browser handoff and per-test reset).
- App seam: `electron/main/hardcoverTestSeam.ts` derives authorize, token,
  GraphQL, and issuer URLs from `EXOSHELF_HARDCOVER_BASE_URL` only when the
  app is unpackaged. Packaged builds ignore the variable.
- Staging smoke: `scripts/hardcover-staging-check.mjs` and
  `.github/workflows/hardcover-staging.yml`.
- CI: `hardcover_e2e` job in `.github/workflows/ci.yml` runs the offline
  E2E phase in parallel and feeds the required `CI gate`.
  `.github/workflows/e2e-pr.yml` runs the existing E2E suite and the
  Hardcover phase as parallel optional jobs.

## What was verified

- `just check` passes, including format, lint, typecheck, frontend coverage,
  Rust tests, comment budget, and workflow lint.
- `just test-e2e-hardcover`: 12 tests passed locally and in CI.
- `just test-e2e-empty`: 8 tests passed; the existing phases still pass.
- PR #556 checks were all green, including the required `Hardcover E2E` job
  and the opt-in `E2E (manual)` and `Hardcover E2E (manual)` jobs.
- `node scripts/hardcover-staging-check.mjs` was verified against a local
  stub and for the missing-secret path. It has not run against real staging.

## Remaining work

The next concrete step is the live staging smoke, tracked as
`exoshelf-yoln`. Configure the repository secret
`HARDCOVER_STAGING_API_KEY` with a dedicated, read-only staging PAT, then run
`gh workflow run hardcover-staging.yml`. The optional repository variable
`HARDCOVER_STAGING_GRAPHQL_URL` can override the default
`https://api-staging.hardcover.app/v1/graphql`. Without the secret the
workflow exits successfully with a notice, so the weekly schedule stays green
until the secret exists.

The schema contract in `tests/support/hardcover/schemaContract.ts` is a frozen
subset, not the full upstream schema. If the public schema changes or a new
ExoShelf operation is added, update the snapshot from
`hardcoverapp/hardcover-sdk`'s `api-snapshot/schema.graphql`, then run
`vp -C frontend test run tests/hardcover/schemaContract.test.ts`. Consider
automating that comparison later; today it is manual.

Optional follow-ups, in rough order of value:

- If a dedicated staging account and official fixtures become available, add a
  recorder that captures scrubbed responses into scenario fixtures. The
  current hand-authored fixtures are deliberate and offline.
- Keep new E2E coverage focused on user-visible journeys through the real
  app. Error matrices, retry ladders, and timing edge cases stay in the
  existing unit and integration harnesses.
- A write-capable staging smoke is not part of the approved plan. Do not add
  one without an explicit decision; the current check is read-only.

Upstream contact was explicitly declined by the user in the design discussion
(Q2). Do not contact the Hardcover Discord or open upstream issues unless the
user reopens that decision. Relevant upstream facts: the API server is
private, the public repositories are only the docs site and SDK, and the SDK's
staging OAuth host and dedicated test accounts are still unconfirmed.

## Invariants for future edits

- The default test gate never contacts Hardcover or needs secrets.
- The endpoint seam is debug-only; packaged builds must ignore
  `EXOSHELF_HARDCOVER_BASE_URL`.
- Staging checks are read-only. Never write to staging from tests.
- E2E state is reset per test: the fixture server scenario and the app/sidecar
  Hardcover state are cleared before each test.
- Repo limits apply: changed files stay at or under 500 lines, and new or
  clean TypeScript/Rust files stay at or under 10 explanatory comments
  (`just check-comments`). Format and lint before committing.
- Use conventional commits and the `unslop` skill for human-readable prose.
- Tracker work rides Dolt through `bd`; this file is context only.

## Commands

```sh
vp install                          # once in a fresh worktree
just check                          # full local gate
just test-e2e-hardcover             # offline Hardcover E2E phase
just test-e2e                       # all default E2E phases
vp -C frontend test run tests/hardcover
node scripts/hardcover-staging-check.mjs   # needs HARDCOVER_API_KEY
gh workflow run hardcover-staging.yml      # after configuring the secret
```

## Suggested starting point

Read `docs/HARDCOVER.md` and `docs/HARDCOVER-FLOWS.md` first, then
`docs/TESTING.md` for the phase and CI layout. Check `bd` for
`exoshelf-yoln` before starting the staging work, and run the commands above
in a fresh worktree branched from `origin/main`.
