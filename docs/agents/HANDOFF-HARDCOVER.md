# Handoff: Hardcover integration and testing

This file is context for the next agent. The issue tracker (`bd`) owns the
tasks; this document records what shipped, where it lives, what was verified,
and what remains. It is not a parallel task list.

Current state as of 2026-12-16: the documentation and test work are complete
and merged. The live staging smoke was removed the same day, because staging
cannot be reached from this project at all (see Remaining work). Open
follow-ups are tracked in `bd`.

## What shipped

- PR #555, merge commit `712723b`: `docs/HARDCOVER.md` and
  `docs/HARDCOVER-FLOWS.md` document the implementation, state, IPC surface,
  GraphQL operations, flows with sequence diagrams, failure behavior, and the
  testing direction. `docs/PROVIDERS.md` and `docs/ARCHITECTURE.md` link to
  them.
- PR #556, merge commit `6056185`: the fixture-backed local Hardcover
  endpoint, shared test support, offline Electron E2E phase, parallel CI jobs,
  endpoint seam, schema contract validation, staging smoke script, and docs
  updates. The staging smoke script and its workflow have since been removed;
  `exoshelf-yoln` closed `wontfix` with the reasons.
- A real bug found by the new E2E was fixed in `frontend/src/hooks/useHardcoverMatch.ts`:
  a `hardcover-changed` event arriving after a not-found match used to clear
  the not-found result. A regression test lives in
  `frontend/tests/BookDetailHardcover.test.tsx`.
- Tracker issues `exoshelf-m7un` and `exoshelf-fmtg` record the documentation
  and implementation work. The staging smoke is gone, and `exoshelf-5tuo`
  records the removal.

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
- The staging check (since removed) was verified against a local stub and
  for the missing-secret path only. It never ran against real staging.

## Remaining work

There is no live staging smoke and none can be added from here. The check that
shipped with PR #556 was removed by `exoshelf-5tuo` after `exoshelf-yoln`
closed `wontfix`, for three reasons that are all upstream of this repo:

- `api-staging.hardcover.app`, the staging host the official SDK lists in
  `shared/environments.json`, has no public DNS. Cloudflare and Google both
  answer NXDOMAIN while `api.hardcover.app` resolves normally, so a GitHub
  runner fails before it can try a token.
- The SDK's `spec/06-open-questions.md` still lists dedicated staging test
  accounts as something it needs, and still asks what the staging web host is.
- The user has stated that staging access will never be available to this
  project. Do not reopen this without a fresh decision from them.

The schema contract in `tests/support/hardcover/schemaContract.ts` is a frozen
subset, not the full upstream schema. If the public schema changes or a new
ExoShelf operation is added, update the snapshot from
`hardcoverapp/hardcover-sdk`'s `api-snapshot/schema.graphql`, then run
`vp -C frontend test run tests/hardcover/schemaContract.test.ts`. The scopes
and operations contract in `tests/support/hardcover/upstreamContract.ts` is
regenerated with `node scripts/hardcover-upstream-refresh.mjs`, which pins the
SDK commit in `upstreamSource.json`; the same run refreshes the recorded
responses in `conformanceCases.json` that `frontend/tests/hardcover/conformance.test.ts`
drives the adapter with.

Optional follow-ups, in rough order of value:

- Keep new E2E coverage focused on user-visible journeys through the real
  app. Error matrices, retry ladders, and timing edge cases stay in the
  existing unit and integration harnesses.
- A recorder for scrubbed upstream responses (`exoshelf-ag16`) is blocked on
  the same missing staging accounts; it stays open only in case fixtures ever
  arrive another way.
- A write-capable live smoke (`exoshelf-gz3j`) exists purely to hold the
  decision. The answer is no unless the user reopens it.

Upstream contact was explicitly declined by the user in the design discussion
(Q2). Do not contact the Hardcover Discord or open upstream issues unless the
user reopens that decision. Relevant upstream facts: the API server is
private, the public repositories are only the docs site and SDK, and the SDK's
staging OAuth host and dedicated test accounts are still unconfirmed.

## Invariants for future edits

- The default test gate never contacts Hardcover or needs secrets.
- The endpoint seam is debug-only; packaged builds must ignore
  `EXOSHELF_HARDCOVER_BASE_URL`.
- No test talks to a live Hardcover endpoint, and none writes to one. The
  suite runs offline against the fixture server.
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
```

## Suggested starting point

Read `docs/HARDCOVER.md` and `docs/HARDCOVER-FLOWS.md` first, then
`docs/TESTING.md` for the phase and CI layout, and run the commands above in
a fresh worktree branched from `origin/main`.
