# ADR 0025: Outbound network lives only in the Electron main process

Status: accepted
Date: 2026-12-10
Decides: where ExoShelf's outbound HTTP client lives for the Hardcover
integration, how the sign-in returns to the app, and where the sign-in tokens
are stored
Relates to: ADR 0014 D11 (provider links hang off the book),
`docs/PROVIDERS.md` ("What Hardcover integration must implement"),
`CONTEXT.md` (Provider link, Matching, Hardcover switch, Sign out)
Supersedes: the no-network statements in `docs/ARCHITECTURE.md` ("the app
itself makes no network calls"), `docs/STANDARDS.md` ("no network services")
and `docs/SYNC.md` (out of scope: "provider APIs, OAuth, and background
daemons")

## Context

ExoShelf has no network code. The renderer CSP is `connect-src 'self'
exoshelf:`, the Rust sidecar has no HTTP crate and builds tokio without `net`,
and the parser worker is denied sockets by seccomp. Three documents state that
as a rule.

`docs/PROVIDERS.md` planned one exception and left its home open. Of the
Hardcover adapter it says: "OAuth, HTTP, retries, and rate limiting. None of
that belongs in the sidecar until a later ticket." The Hardcover integration
is that adapter, so the exception now needs a home.

## Decision

### D1. The Electron main process is the only networked component

All outbound HTTP for Hardcover lives in one module of the Electron main
process. The renderer keeps its CSP unchanged. The Rust sidecar and the parser
worker keep their builds without sockets. The module drives the existing
provider commands through the JSON-RPC proxy that main already runs, and it
adds no dependency.

### D2. Tokens go in the OS key store or stay in memory

The module stores the access and refresh tokens through Electron's
`safeStorage`. When the OS key store is unavailable, which is the case on a
Linux session with no secret service, the tokens stay in memory for that run
and are never written to disk.

Hardcover rotates the refresh token on every use and treats a reused one as
replay, which ends the sign-in (https://docs.hardcover.app/api/oauth). A
refresh therefore stores the new token pair before it drops the old one, and
two refreshes never run at once.

### D3. The sign-in returns over loopback

Sign in opens the system browser for Authorization Code + PKCE, and Hardcover
sends the browser back to a listener on `127.0.0.1` with a random port. ExoShelf
registers no custom URL scheme.

## Considered options

- **The Rust sidecar.** Rejected. The provider commands and the page-turn queue
  live there, so draining the queue would be a direct call. But the process
  that holds every book file and the database would gain network access, and
  the sign-in leans on main-process features anyway: the system browser
  handoff, `safeStorage`, and a loopback listener next to them.
- **A second Rust process just for providers.** Rejected for now. It isolates
  best, but it is one more executable to build and sandbox in every packaging
  recipe.
- **Obfuscated tokens on disk when there is no key store.** Rejected. Any
  local program could undo it, and Hardcover's device guide asks for the key
  chain (https://docs.hardcover.app/api/oauth/getting-started-device).
- **A custom URL scheme for the redirect.** Rejected. It needs a protocol
  handler registered in each package, and Hardcover's docs warn that browsers
  prompt before opening custom schemes (https://docs.hardcover.app/api/oauth).

## Consequences

- `docs/ARCHITECTURE.md`, `docs/STANDARDS.md` and `docs/SYNC.md` change in the
  task that lands the first network code. Until then they keep describing what
  ships.
- The sidecar has to tell main when a page turn is queued. The queue is
  written in the sidecar and drained in main.
- The main process now holds a token that can write to the reader's Hardcover
  library, so the Hardcover module stays small and gets its own tests.
