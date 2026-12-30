# Hardcover integration

The optional Hardcover integration links a durable ExoShelf book to its
Hardcover book, reads and caches the matched catalog facts, lets the reader
edit their Hardcover rating and status, copies picked metadata into library
overrides, and pushes local reading progress to Hardcover.

The provider contract is in [PROVIDERS.md](PROVIDERS.md), and the process and
status decisions are ADR [0025](adr/0025-outbound-network-only-in-electron-main.md)
and [0026](adr/0026-hardcover-status-ownership.md). See [CONTEXT.md](../CONTEXT.md)
for glossary terms, [HARDCOVER-FLOWS.md](HARDCOVER-FLOWS.md) for user flows, and
[HANDOFF-HARDCOVER.md](agents/HANDOFF-HARDCOVER.md) for continuation context.

## Process boundary

Only Electron main makes Hardcover HTTP requests. The renderer keeps its CSP
and uses dedicated IPC or allowlisted sidecar JSON-RPC. The Rust sidecar owns
local state and the outgoing page-turn queue, and has no HTTP client.

```mermaid
flowchart LR
    subgraph Renderer["Renderer (React)"]
        Surfaces["Settings, Overview, Metadata, Reader, Reading history"]
        Bridge["preload bridge + hardcoverBridge.ts"]
    end

    subgraph Main["Electron main"]
        IPC["IPC handlers + request validation"]
        Adapter["HardcoverAdapter\nstatus, OAuth, refresh, GraphQL"]
        Matcher["HardcoverMatcher + HardcoverLibrary\nmatching, read user book, rating, status"]
        Compare["HardcoverCompare\nmetadata comparison + apply"]
        Sync["HardcoverProgressSync\nqueue drain, timers, retries"]
        Secrets["safeStorage secret store\naccess + refresh tokens"]
    end

    subgraph Sidecar["Rust sidecar"]
        Meta["sync_meta\nhardcover_* settings"]
        Links["book_provider_links\nbook_provider_pending_progress"]
        Match["provider_match_cache\nprovider_match_miss"]
        Progress["reading_progress\nartwork cover cache"]
    end

    HC["Hardcover API\napi.hardcover.app + hardcover.app OAuth"]

    Surfaces --> Bridge
    Bridge -->|"dedicated IPC channels"| IPC
    Bridge -->|"allowlisted sidecar RPC"| Sidecar
    IPC --> Adapter
    IPC --> Matcher
    IPC --> Compare
    Adapter --> Secrets
    Adapter -->|"authorize, token, GraphQL, covers"| HC
    Matcher --> Adapter
    Matcher --> Sidecar
    Compare --> Adapter
    Compare --> Sidecar
    Sync --> Adapter
    Sync --> Sidecar
    Sidecar --> Meta
    Sidecar --> Links
    Sidecar --> Match
    Sidecar --> Progress
    Sidecar -->|"hardcover-changed, provider-progress-queued, reader-closed"| Main
    Main -->|"exoshelf:event"| Surfaces
```

Responsibilities by module:

- `electron/main/hardcoverClient.ts`: device status, restartable OAuth sign-in
  and sign-out, single-flight token refresh, bearer GraphQL
  (`graphqlReadOnlyPartial`) and status probes.
- `electron/main/hardcoverAuth.ts`: stateless Authorization Code + PKCE,
  one-shot loopback callback, form token posts and error detail parsing.
- `electron/main/hardcoverSecrets.ts`: `safeStorage`-encrypted token file with
  an in-memory fallback when no OS key store is available.
- `electron/main/hardcoverMatching.ts`: serialized matching, manual search,
  pasted/accepted links, display reads, rating and status entry points.
- `electron/main/hardcoverLibrary.ts`: rating/status writes and mapping the
  reader's remote library entry into the cached user book.
- `electron/main/hardcoverFacts.ts`: pure catalog-row mapping, link/ISBN
  parsing, and cover URL/media-type helpers.
- `electron/main/hardcoverCompare.ts`: "Update from Hardcover" comparison and override apply.
- `electron/main/hardcoverProgress.ts` (+ `hardcoverProgressRows.ts`,
  `hardcoverProgressSupport.ts`, `hardcoverReadEcho.ts`): queue drain, status
  whitelist, position writes and retries.
- `electron/main/hardcoverSurface.ts`: assembles the renderer surface from the
  adapter, matcher, comparison engine and rebuild planner.
- `electron/main/hardcoverRebuild.ts`, `hardcoverRebuildSource.ts`,
  `hardcoverRebuildProjection.ts`, `hardcoverRebuildCompare.ts`,
  `hardcoverRebuildBatch.ts` (`readDestinations`, 25-book batches), and
  `hardcoverRebuildDestination.ts` (per-book apply read): main-owned read-only
  preview planning, source validation, and destination lookups.
- `electron/shared/hardcover*.ts`: wire types, request shapes, position helpers
  and status type.
- `sidecar/src/commands/hardcover.rs`, `commands/provider_match.rs`,
  `commands/providers.rs`, `services/provider_match.rs`, `services/providers.rs`,
  `repository/provider_match.rs`, `repository/providers.rs`, `domain/provider.rs`,
  and migrations `0021_provider_links.sql`/`0034_provider_match.sql`: local state.
- `frontend/src/state/HardcoverProvider.tsx`, `state/hardcoverState.ts` and
  `lib/hardcoverBridge.ts`: status context and typed renderer bridge.
- `frontend/src/components/settings/HardcoverSettings.tsx`: switch, sign-in/out,
  account/connection status, account-hold notes, legacy ownership prompt, sync
  decision for a different verified account, and read-only rebuild preview.
- `frontend/src/components/books/hardcover/` and
  `frontend/src/hooks/useHardcoverMatch.ts`: Overview match panel/section.
- `frontend/src/components/books/MetadataPanel.tsx`, its
  `metadata/HardcoverCompareDialog.tsx` and `useBookMetadata.ts`: "Update from
  Hardcover"; `reader/shell/useHardcoverReaderSession.ts`: once-per-open
  display read; `history/ReadingHistoryRows.tsx`: provider links in Reading
  history while Hardcover surfaces are visible.

## External contract and constants

All production endpoints and constants are in
`electron/main/hardcoverConstants.ts`:

| Setting              | Value                                                             |
| -------------------- | ----------------------------------------------------------------- |
| GraphQL endpoint     | `https://api.hardcover.app/v1/graphql`                            |
| Authorize endpoint   | `https://hardcover.app/oauth2/authorize`                          |
| Token endpoint       | `https://api.hardcover.app/oauth2/token`                          |
| Issuer (`iss` check) | `https://api.hardcover.app`                                       |
| OAuth client id      | `21cd0c12-265c-40fe-9ab8-cb85a6b2a8dc` (public, no client secret) |
| Redirect URI         | `http://127.0.0.1:<random port>/hardcover/callback`               |
| Requested scopes     | `read:catalog read:library write:library read:me:content`         |

The adapter requires `fetch`, `openExternal`, `state` and `secrets`; `clientId`,
`endpoints`, `now` and `clearAccountCache` are optional test/integration seams.
Unit tests use a local fake server through `fetch` and `endpoints`; production
uses fixed constants and Electron `net.fetch`. Unpackaged builds honor
`EXOSHELF_HARDCOVER_BASE_URL` to derive the four endpoints for Hardcover E2E;
packaged builds ignore it.

Request and timing constants:

| Constant                      | Meaning                                                |
| ----------------------------- | ------------------------------------------------------ |
| `PROBE_INTERVAL_MS`           | `60_000`; minimum gap between status probes            |
| `REFRESH_SKEW_MS`             | `30_000`; refresh before token expiry                  |
| `SIGN_IN_TIMEOUT_MS`          | `300_000`; loopback callback timeout                   |
| `MATCH_MISS_TTL_MS`           | 30 days; auto-match quiet period after "nothing found" |
| `MATCH_SUGGESTION_LIMIT`      | 5 candidates shown                                     |
| `MATCH_SEARCH_PAGE_SIZE`      | 10 ids fetched per catalog search                      |
| `MAX_ERROR_LENGTH`            | 500 characters of raw error detail                     |
| `PROGRESS_QUIET_MS`           | `60_000` since the latest queued page turn             |
| `PROGRESS_CAP_MS`             | `300_000` since the first unsent page turn             |
| `PROGRESS_FLOOR_MS`           | `15_000` between sends for one book                    |
| `PROGRESS_RETRY_MS`           | `60s, 5m, 15m, 1h, 6h, 24h` retry ladder               |
| `AUDIOBOOK_READING_FORMAT_ID` | `2`; one of the audiobook checks                       |

Status ids used in GraphQL writes: `1` Want to Read, `2` Currently Reading,
`3` Read, `4` Paused, `5` Did Not Finish. The renderer status picker sends the
canonical slugs `want_to_read`, `reading`, `read`, `paused`, `dropped` and
displays "Did Not Finish" for `dropped`. The sidecar provider-link column
`book_provider_links.status` stores `want_to_read`, `reading`, `paused`,
`finished`, `dropped`. The cached `provider_user_book_cache.user_book.status`
stores the API's status label or slug (for example `Currently Reading` or
`reading`), not a normalized slug; the status helpers accept both forms.

## Local state

| Location                                     | Contents                                                                                                                                                                                                                                                                                                                                                                                                               | Owner / lifetime                                                                              |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `sync_meta` keys in the sidecar database     | `hardcover_enabled`, `hardcover_signed_in`, `hardcover_username`, `hardcover_error`, plus the device account binding (`hardcover_account_id`, `hardcover_verified_account_id`, `hardcover_legacy_prompt`) and the reader's sync decision (`hardcover_sync_choice_account`, `hardcover_sync_choice`, `hardcover_sync_choice_at`) and pair-keyed recovery consent + debt (`hardcover_recovery_*` keys)                   | Sidecar; per-device, never in the sync folder                                                 |
| `book_provider_links`                        | One row per `(book_uid, provider)`: `remote_id`, cached provider status and timestamps                                                                                                                                                                                                                                                                                                                                 | Sidecar; cascades with the durable book; unique `(provider, remote_id)`                       |
| `book_provider_pending_progress`             | At most one coalesced page turn per linked book: `progress_percent`, `queued_at` version token                                                                                                                                                                                                                                                                                                                         | Sidecar; deleted when the link is deleted                                                     |
| `provider_match_cache`                       | One row per `(book_uid, provider)`: matched `edition_id`, `facts` JSON, `cover_path`                                                                                                                                                                                                                                                                                                                                   | Sidecar; cascades with the durable book                                                       |
| `provider_user_book_cache`                   | One row per `(book_uid, provider, account_id)`: `user_book` JSON (rating, status, user book id, progress, progress pages, edition id, `removedOnSite`, `hardcoverBookId`) for one account; `account_id` `0` means held, unowned; rebuild trusts only a payload whose `hardcoverBookId` matches the current link/match, legacy or different-book rows stay visible exceptions, and re-pointing clears every account row | Sidecar; cascades with the durable book                                                       |
| `provider_match_miss`                        | `checked_at` stamp for a "nothing found" answer                                                                                                                                                                                                                                                                                                                                                                        | Sidecar; cascades with the durable book                                                       |
| Token file `hardcover-tokens` under app data | Encrypted `HardcoverCredentials` (`accessToken`, `refreshToken`, `expiresAt`, `username`)                                                                                                                                                                                                                                                                                                                              | Main via Electron `safeStorage`; memory only when no OS key store is available                |
| Artwork cover cache                          | Downloaded match and candidate cover files; match rows hold a path                                                                                                                                                                                                                                                                                                                                                     | Sidecar artwork cache; candidate paths are transient and kept in main memory only for the run |

`HardcoverStatus` combines sidecar state with main's token;
`showsHardcoverSurfaces(status)` requires the switch on and a signed-in device.
`status()` reconciles stale state, or records the lost-token error when sidecar
sign-in has no main token.

Signing out nulls all provider `provider_user_book_cache.user_book` rows
(`clear_provider_match_account_cache`) and clears the token; matches, facts, covers,
links and switch stay. Turning Hardcover off writes `hardcover_enabled = 0` and
keeps token, session and links.

## IPC and sidecar surface

Renderer-to-main IPC channels (`electron/shared/pathSchema.ts`,
`electron/main/ipcHandlers.ts`, `electron/preload/preload.ts`), all with
`requireAppSender` and per-request validation:

| Channel                                                                                                                     | Main handler                                                              | Purpose                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `exoshelf:hardcover-status`                                                                                                 | `hardcover.status()`                                                      | Status + throttled probe                                                                  |
| `exoshelf:hardcover-sign-in`                                                                                                | `hardcover.signIn()`                                                      | Browser sign-in                                                                           |
| `exoshelf:hardcover-sign-out`                                                                                               | `hardcover.signOut()`                                                     | Forget token and account cache                                                            |
| `exoshelf:hardcover-match-book`                                                                                             | `matcher.matchBook()`                                                     | Automatic match attempt                                                                   |
| `exoshelf:hardcover-search-books`                                                                                           | `matcher.searchBooks()`                                                   | Manual title/author search                                                                |
| `exoshelf:hardcover-accept-match`                                                                                           | `matcher.acceptMatch()`                                                   | Link a picked candidate                                                                   |
| `exoshelf:hardcover-paste-link`                                                                                             | `matcher.pasteLink()`                                                     | Resolve and link a pasted URL                                                             |
| `exoshelf:hardcover-read-user-book`                                                                                         | `matcher.readUserBook()`                                                  | Display read of the remote library entry                                                  |
| `exoshelf:hardcover-set-rating`                                                                                             | `matcher.setRating()`                                                     | Write or clear the rating                                                                 |
| `exoshelf:hardcover-set-status`                                                                                             | `matcher.setStatus()`                                                     | Write the picked Hardcover status                                                         |
| `exoshelf:hardcover-read-comparison`                                                                                        | `compare.readComparison()`                                                | Read comparison fields                                                                    |
| `exoshelf:hardcover-apply-metadata`                                                                                         | `compare.applyMetadata()`                                                 | Apply picked metadata overrides and optional cover                                        |
| `exoshelf:hardcover-rebuild-preview`                                                                                        | `rebuild.preview()`                                                       | Build a main-owned read-only recovery preview                                             |
| `exoshelf:hardcover-rebuild-cancel`                                                                                         | `rebuild.cancel()`                                                        | Drop one in-memory preview without writes                                                 |
| `exoshelf:hardcover-rebuild-apply`                                                                                          | `rebuild.apply()`                                                         | Approve one preview's summary; main rechecks and writes                                   |
| `exoshelf:hardcover-recovery-consent`, `-consent-grant`, `-consent-revoke`, `-run`, `-approve`, `-retry`, `-confirm-source` | `recovery.recoveryConsent/Grant/Revoke/Run/Approve/Retry/ConfirmSource()` | Read or grant/revoke consent; run snapshot, per-book approval, retry, source confirmation |
| `hardcover-recovery-run` event                                                                                              | `emitRun` -> `forward`                                                    | Live run updates; changed rows only, merged by key                                        |

Renderer-to-sidecar methods allowed through the generic sidecar channel and
used by the Hardcover surfaces: `hardcover_set_enabled`,
`hardcover_set_sync_choice`, `get_provider_match_state`, `set_provider_match_edition`,
`unlink_provider_book`, `move_to_provider_position`, `count_book_pages`. The
provider allowlist also contains `list_provider_links`, `link_provider_book`
and `apply_provider_reading_update`.

Main's sidecar-backed state and the adapter/matcher/sync use:
`hardcover_status`, `hardcover_set_enabled`, `hardcover_set_session`,
`get_provider_match_state`, `link_provider_book`, `list_provider_links`,
`set_provider_match`, `set_provider_match_user_book`,
`record_provider_match_miss`, `cache_provider_cover`,
`clear_provider_match_account_cache`, `get_pending_provider_progress`,
`list_pending_provider_progress`, `ack_provider_progress`, and the main-only
`hardcover_rebuild_evidence` read projection plus the recovery store
(`hardcover_set_recovery_consent`, `hardcover_clear_recovery_consent`,
`hardcover_get_recovery_dirty_reads`, `hardcover_set_recovery_dirty_reads`).
`set_provider_match_edition` is renderer-only; `HardcoverCompare` also calls
`apply_book_metadata`, `set_book_cover_bytes` and `get_book_metadata`.

Sidecar events forwarded to the renderer through `exoshelf:event`:

| Event                        | Payload                                            | Emitted by                                                                                               |
| ---------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `hardcover-changed`          | `{ bookUid }`                                      | Match write/edition/user-book/miss writes, link/unlink, `move_to_provider_position`, provider-link moves |
| `provider-progress-queued`   | `{ bookUid, provider, progressPercent, finished }` | Local progress save and mark-finished when a queue row is written                                        |
| `reader-closed`              | `{ bookUid }`                                      | Reader session close; makes the queued turn send immediately                                             |
| `hardcover-settings-changed` | `{ enabled? , signedIn? }`                         | Switch, session, or account-binding change; invalidates rebuild previews                                 |

Main's event forwarder calls `progressSync.handleEvent(name, payload)` and
`rebuild.handleEvent(name)` before forwarding the event to every window.

## GraphQL operations

All GraphQL calls are `POST` JSON (`{ query }` or `{ query, variables }`) with
`authorization: Bearer <access token>`, `content-type` and `accept:
application/json`. `readData` throws on `errors` and missing `data`, and turns
non-2xx into `HardcoverRequestError(status, retryAfterMs)`.

| Operation                                                       | Constants / module                                                         | Used for                                                           |
| --------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| anonymous `query { me { id username onboarded } }` (`ME_QUERY`) | `hardcoverClient.ts`                                                       | Sign-in profile/onboarding check, status probe / revoked detection |
| `RebuildIdentity`                                               | `hardcoverClient.ts`                                                       | Read-only preview identity; no token or session writes             |
| `BookById`, `BooksByIds`, `BooksByIsbn`, `BooksBySlug`          | `hardcoverMatching.ts`                                                     | Accept, manual suggestions, ISBN lookup, pasted slug               |
| `SearchIds`                                                     | `hardcoverMatching.ts`                                                     | Catalog search ids                                                 |
| `HardcoverComparison`                                           | `hardcoverCompare.ts`                                                      | Comparison dialog values                                           |
| `ReaderUserBook`                                                | `hardcoverLibrary.ts`                                                      | Current library entry, rating/status writes                        |
| `ReaderProgress`                                                | `hardcoverProgress.ts`                                                     | Open read/user book, edition pages, current status                 |
| `RebuildDestination` / `RebuildDestinations`                    | `hardcoverRebuildDestination.ts`, `hardcoverRebuildBatch.ts`               | Per-book apply read; preview aliased batches of 25 books           |
| `InsertProgressUserBook`                                        | `hardcoverProgress.ts`                                                     | First automatic shelf insert                                       |
| `UpdateUserBookStatus`                                          | `hardcoverProgress.ts`, `hardcoverLibrary.ts`, `hardcoverRebuildWrites.ts` | Status writes (automatic, picked, rebuild recovery)                |
| `InsertStatusUserBook`                                          | `hardcoverLibrary.ts`, `hardcoverRebuildWrites.ts`                         | Picked status on an unshelved book; rebuild entry creation         |
| `InsertUserBookRead` / `UpdateUserBookRead`                     | `hardcoverReadEcho.ts`, `hardcoverRebuildWrites.ts`                        | Position, finished date, and the rebuild's date clear on the read  |
| `InsertRatedUserBook`                                           | `hardcoverLibrary.ts`                                                      | Rating an unshelved book (inserts as Want to Read)                 |
| `UpdateUserBookRating`                                          | `hardcoverLibrary.ts`                                                      | Rating update or clear                                             |

The catalog queries apply the dedupe filter
`canonical_id is null, is_partial_book = false, book_status_id = 1`.
`me` is accepted as either a list or an object (`readMeProfile` / `readMeUsername`). A sign-in
whose `me` profile reports `onboarded: false` is rejected before tokens are stored, with a
message to finish setup on hardcover.app and sign in again.
`RebuildDestinations` batches up to 25 aliased lookups per request, isolates
per-alias failures, and on a 429 fails one chunk and continues (no pacing policy yet).

## The sync decision (future-only or paused, exoshelf-8sfi.2)

If the verified account differs from the one that owns this device's held work
(`writeHold: "different_account"`), syncing stays paused until the reader chooses.
Select **Hardcover paused** beside Settings to choose. The reminder disappears
after either choice. Book details show the current sync setting in the Hardcover help.

- **Sync future reading only** records a `future_only` decision for the verified
  account with an RFC 3339 consent cutoff. Only page turns/finishes queued after
  it drain to that account; earlier activity stays held forever. The single-slot
  decision is per device/account: restart and reconnect keep it, a different
  account never inherits it, and a later decision replaces it.
- **Keep syncing paused** records the pause; writes stay held as when undecided.

The buttons remain available to change the choice. Manual rating, status and
matching are unaffected; ADR 0026's automatic whitelist/removal rules still apply.
`AccountIdentity.futureOnlyConsent` requires the decision to belong to the live
verified account on a device bound to a different one, and
`HardcoverProgressSync.drain` skips pre-cutoff rows without acknowledging them.
The renderer uses `hardcover_set_sync_choice`; status carries `syncChoice`, and
renderer/main both match its `accountId` to the verified identity before trusting it.

## The recovery consent and hands-off apply (exoshelf-8sfi.6.1)

| Part                      | Contract                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Consent record & channels | Pair-keyed (device-held account, signed-in account), device-local and single-slot like the sync decision; the same pair reuses it unchanged, a different target account asks again, revoke removes it, and no recovery path touches the sync decision keys. The channels above return it; the record also rides `HardcoverStatus.recoveryConsent` and callers match both ids against the live pair before trusting it. Auto-triggered switch results ask consent once and move to the live run; Settings offers Recover this library (manual same-account included) and revoke; the run channels drive progress, per-item decisions and the completion report.                                                          |
| Hands-off apply & resume  | Grant runs the safe subset (entries, statuses, date-free positions) through the rebuild apply path with no per-book confirmation. Failures retry in-session on the progress ladder, honoring a server Retry-After without consuming an attempt; per-item re-checks read only that book. Sign-out, an account change, the switch going off or a revoke stop the run at its next guard; runs serialize with manual approvals. While the record is live, app start and repeat switches to the pair resume; each pass re-derives its plan from local evidence, the apply recheck marks approved state as done so a lost response never duplicates an entry or read, and the per-account write-then-clear debt clears first. |

## Hardcover comparison (exoshelf-8sfi.3/.4)

Switching accounts while ExoShelf is running can open the comparison automatically.
Choose **Not now** to return to Settings. Restarting opens the library.
Find Compare and Recover in Settings > Connected accounts > Hardcover, under **Advanced** before the first switch.

Electron main reads `me.id` through `RebuildIdentity`, loads a main-only sidecar
evidence projection, and keeps plans in main. Preview reads never refresh
tokens or rewrite sign-in state; the renderer cannot submit evidence.

The planner groups evidence by Hardcover book. Local completion suggests Read;
positive partial progress suggests Currently Reading ahead of a stale cached
status. Match-only and zero-only records are excluded. Cached-only status needs
an explicit source-account confirmation bound to the device. Ambiguous evidence
stays an exception alongside deliberate removals, pending queue rows, and failed
lookups. Destination reads never write the match cache, removal markers,
progress, or queue. **Things to check** explains failed checks; with no books to
compare, check for a Hardcover match and saved reading progress on this device.

Close discards the preview via cancel IPC (`cancelled`, `stale`, or `missing`).
Account, sign-in, binding and switch changes invalidate it. **Apply** executes
the whole summary: it creates each missing entry with the matched edition and
suggested status, restores blank statuses, and fills eligible blank positions —
every change rechecked against fresh local evidence and a fresh destination
read before its write, then reported as completed, skipped or failed with a
reason. A change already in the approved state counts as done, so a lost
response never duplicates a write; changed or uncertain books are skipped.

Status recovery is write-then-clear: the server dates a read behind every
status write, so ExoShelf clears those dates right after and checks the echo;
a clear that cannot finish fails the change visibly and is retried first.
Dates the comparison already saw are never touched, and no dates are ever
fabricated. The approval dialog discloses this before Apply; the read count on
Hardcover may still rise. Failed checks never count as missing books.

## Flow: outbound progress sync

Local page turns and finishes write the sidecar queue; the Electron main
`HardcoverProgressSync` drains it.

```mermaid
sequenceDiagram
    participant Reader as Reader / sidecar commands
    participant S as Sidecar
    participant F as Main event forwarder
    participant Sync as HardcoverProgressSync
    participant A as HardcoverAdapter
    participant H as Hardcover

    Reader->>S: save_reading_progress(percent) or mark_book_finished()
    S->>S: upsert reading_progress
    S->>S: upsert pending row (linked + file row exists), replace queued value and queued_at
    S-->>F: provider-progress-queued {bookUid, provider, progressPercent, finished}
    F->>Sync: handleEvent(...)
    Note over Sync: queue timer: max(15s floor, min(60s quiet, 5m cap)), immediate if finished
    Note over Reader,Sync: reader-closed sets immediate window 10s, hardcover-changed reschedules if idle
    Sync->>S: get_pending_provider_progress
    Sync->>S: get_provider_match_state
    alt no match
        Note over Sync: defer and retry on ladder
    else removedOnSite
        Note over Sync: suppress, leave queued row, no network
    else match present
        Sync->>A: ReaderProgress(bookId) if read state not cached
        A->>H: me.user_books + open read
        alt cached state says write planned
            Sync->>A: reload ReaderProgress once
            alt remembered userBookId disappeared
                Sync->>S: mark removedOnSite, suppress
            end
        end
        opt status write allowed and target differs
            Sync->>A: insert/update user_book status (Read or Currently Reading)
            A->>H: mutation
        end
        opt pages known
            Sync->>A: update/insert user_book_read progress_pages (+ finished_at)
            A->>H: mutation
            alt echo missing sent page (PositionEchoError)
                Sync->>A: reload ReaderProgress, retry position once
            end
        end
        Sync->>S: set_provider_match_user_book(status, userBookId, progressPages, editionId)
        Sync->>S: ack_provider_progress(bookUid, provider, queued_at)
    end
    Note over Sync: sent/unchanged acknowledge by compare-and-delete, retries follow ladder (or 429 Retry-After)
```

- Queue triggers: `save_reading_progress` queues only a supplied
  `progressPercent`; `mark_book_finished` queues `100` with `finished: true`.
  The sidecar writes a row only when the book has a durable link and a file row
  (`books` has the `book_uid`), and replaces an existing queued value while
  stamping a new `queued_at`. An absent book (no file) does not queue an
  outgoing turn.
- Startup: after the sidecar is healthy, `progressSync.start()` lists all
  pending rows and schedules them. `provider-progress-queued` schedules or
  updates the per-book timer. A `finished` event or `reader-closed` uses the
  immediate path; `hardcover-changed` reschedules a book only when it is not
  currently sending.
- Scheduling per book: `quiet` is 60 seconds after the latest queued event;
  `cap` is 5 minutes after the first unsent queued event; `floor` is 15 seconds
  after the last sent turn. The chosen delay is
  `max(floor, min(quiet, cap))`, or only `floor` on an immediate path. A stop
  clears timers.
- Drain: if there is no pending row, state resets. If there is no stored match,
  the turn is deferred up the retry ladder. If `removedOnSite` is set, the turn
  is suppressed without acknowledging the pending row, so the position is held
  until the book is re-shelved. Otherwise the sync loads read state, re-checks
  the removed case, applies the status whitelist, computes a page from the
  edition page count (`pageForPercent`: round percent to pages, clamp
  1..pages-1 for reading, `pages` for finished; no pages means status-only), and
  writes position through the open read or a new read record. The read echo must
  return the sent `progress_pages`; a mismatch reloads read state and retries
  the position once (`PositionEchoError`), or throws.
- After a successful push, the cached user book is updated, the queued turn is
  acknowledged compare-and-delete on its `queued_at` token (a newer queued turn
  survives), and the next pending row schedules another send. An unchanged
  known page and finished state acknowledges without another remote write.
- Retries: errors use the `60s, 5m, 15m, 1h, 6h, 24h` ladder. HTTP 429 with a
  valid `Retry-After` waits that long without consuming an attempt; a deferred
  send (no match) advances the ladder; an ack failure retries in 60 seconds.
  Interactive metadata/matching/rating/status calls do not use this ladder.

## Failure surfaces and guarantees

| Situation                              | Behavior                                                                                                                                                           |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Hardcover switch off                   | Surfaces are hidden; `graphql()` and `signIn()` refuse before any fetch; status does not probe                                                                     |
| Sign-in browser handoff abandoned      | A new sign-in cancels the pending listener and opens a fresh browser flow; the old call resolves signed out with no error, so no app restart is needed             |
| Hardcover onboarding not finished      | Sign-in rejects before storing tokens with an actionable message; the switch stays on, Sign in remains available, and a later sign-in succeeds                     |
| Sign-in missing/cleared token          | Status reports signed out; if the sidecar still said signed in, `status()` records the lost-token error                                                            |
| Refresh rejected (400/401/403)         | Tokens cleared; session recorded signed out with expired message                                                                                                   |
| Refresh network/5xx error              | Session kept signed in; connection error recorded and shown                                                                                                        |
| GraphQL 401                            | One refresh and one retry; a second failure surfaces                                                                                                               |
| GraphQL non-2xx                        | `HardcoverRequestError` with status and parsed `Retry-After`; progress sync schedules retries, other callers surface the error                                     |
| GraphQL `errors` or missing `data`     | `Hardcover error: ...` / `Hardcover returned no data` rejected                                                                                                     |
| Mutation action `error` / missing echo | Human-readable failure; cache is not updated and UI reverts optimistic rating/status                                                                               |
| Matching network failure               | Error shown in the match panel; no miss stamp written                                                                                                              |
| Matching clean miss                    | `provider_match_miss` stamped; auto-match quiet for 30 days; manual search/paste still available                                                                   |
| Cover download failure/invalid type    | Match still saves facts without a cover; comparison returns no cover                                                                                               |
| Display read failure                   | Cached user book remains; UI does not overwrite it                                                                                                                 |
| Removed from Hardcover shelf           | `removedOnSite` set; Overview shows removed state; automatic pushes hold the queued position and never re-insert; user action or a later found entry clears it     |
| Remote status changed on site          | Only position is pushed for Paused/Did Not Finish/Read; Read is written on an explicit local finish                                                                |
| Future-only consent active             | Turns queued before the consent cutoff stay held without being sent or acknowledged; turns queued after it drain to the verified account under the usual whitelist |
| Recovery consent revoked               | The active run stops at its next guard and the pending retry is cancelled; nothing resumes until the reader grants again                                           |
| Reset reading data                     | Deletes local reading progress, annotations, collections, metadata overrides, provider links, match cache/miss; queued turns cascade; book and file stay           |
| Forget book                            | Local provider link is unlinked before the old record moves to trash; remote history stays; file rebinds to a fresh durable id                                     |

The no-traffic boundary is structural: the renderer CSP has no network origin,
the sidecar has no HTTP client and builds without sockets, and main only uses
the Hardcover adapter, which checks the per-device switch and stored
credentials.

## Testing

### Current coverage (all offline)

- `frontend/tests/hardcover/`: unit/integration tests for the adapter, matching,
  metadata comparison, progress sync, status ownership, rating, removal,
  secrets, manual matching, the endpoint seam, the fixture server and the
  schema contract validation against the frozen public schema subset.
- `tests/support/hardcover/`: shared local Hardcover stand-in. `FakeHardcoverServer`
  serves `/oauth2/authorize`, `/oauth2/token` (rotating refresh tokens),
  `/v1/graphql` and `/covers/`; `FixtureHardcoverServer` adds the stateful
  fixture model (including the dated read behind every status write), scenario
  data and GraphQL operation dispatch (aliased `RebuildDestinations` batches, per-alias failures).
- `tests/support/hardcover/upstreamContract.ts`: the scopes and operations
  ExoShelf requires from `hardcoverapp/hardcover-sdk`'s pinned `api-snapshot`.
  `frontend/tests/hardcover/upstreamContract.test.ts` checks every operation
  document against it; refresh via `scripts/hardcover-upstream-refresh.mjs`.
- `frontend/tests/hardcover/conformance.test.ts`: drives the adapter with the
  SDK's recorded responses (vendored as `conformanceCases.json`) — 401 refresh
  and retry, 403, 429 with `retry-after`, network resets, GraphQL error
  envelopes — and checks `mutationError` reads both failure forms. The recorded
  status, delay and envelope are pinned; our adapter does not retry.
- `frontend/tests/security/hardcover*Ipc.test.ts` and `ipcHandlers.test.ts`:
  IPC parameter/shape coverage and hostile-sender rejection.
- `sidecar/src/rpc/tests/hardcover.rs`, `sidecar/tests/hardcover_metadata.rs`
  and the provider service/repository tests cover local state, events, queue
  semantics, reset, forget and link moves without a network.
- `e2e/specs/settings-hardcover.e2e.ts`, `hardcover.e2e.ts`,
  `z-hardcover-accounts.e2e.ts`, `z-hardcover-future-sync.e2e.ts`: signed-out
  switch, core journeys, two-account isolation and sync decisions.
- `e2e/specs/hardcover-rebuild.e2e.ts`, `hardcover-rebuild-apply.e2e.ts`,
  `hardcover-rebuild-apply-recovery.e2e.ts`: read-only preview, approved apply
  and interruption journeys (journey lists in [TESTING.md](TESTING.md)).
- `e2e/specs/hardcover-recovery*.e2e.ts`, `z-hardcover-recovery-resume.e2e.ts`:
  consent, in-session retry, resume, per-item actions and 1000+ book batches.
- No default test suite connects to the real Hardcover API.

### Local endpoint

The Hardcover API server is not public, so the offline E2E phase runs a
worker-scoped `FixtureHardcoverServer` with per-test scenario state, resets
app/sidecar state before each test, points the unpackaged app at it with
`EXOSHELF_HARDCOVER_BASE_URL`, and drives the OAuth handoff by replacing
`shell.openExternal` in the test's Electron main process. No default suite
connects to the real API, and no live staging check can be added from here:
the SDK's `api-staging.hardcover.app` host has no public DNS.
