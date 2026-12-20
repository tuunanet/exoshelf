# Hardcover interaction flows

Sequence diagrams and behavior for the interactive Hardcover flows. The
process boundary, local state, IPC surface, GraphQL operations, outbound
progress sync and testing sections are in [HARDCOVER.md](HARDCOVER.md).

## Flow: startup, status, and the Hardcover switch

```mermaid
sequenceDiagram
    participant R as Renderer
    participant M as Main HardcoverAdapter
    participant S as Sidecar
    participant K as Secret store
    participant H as Hardcover

    Note over R,S: App startup
    R->>M: exoshelf:hardcover-status
    M->>S: hardcover_status
    S-->>M: enabled, signedIn, username, error
    M->>K: load credentials
    alt no credentials
        alt sidecar said signedIn
            M->>S: hardcover_set_session(signedIn=false, lost-token error)
        end
        M-->>R: signed-out status
    else credentials exist
        M->>M: reconcile signedIn/username from credentials
        alt switch is off
            M-->>R: status while off (no probe, no HTTP)
        else switch is on and probe is due
            M->>M: refresh if within 30s of expiry
            M->>H: me { username onboarded }
            alt probe 401
                M->>H: refresh token then retry me once
            end
            alt probe succeeded
                M->>S: hardcover_set_session(signedIn=true, username, error=null)
            else 401 or 403
                M->>K: clear credentials
                M->>S: hardcover_set_session(signedIn=false, expired error)
            else network or other HTTP error
                M->>S: hardcover_set_session(keep signedIn, connection error)
            end
            M-->>R: current status
        else switch is on and probe throttle is not due
            M-->>R: current status
        end
    end
```

- `HardcoverProvider` loads the status once when the shell mounts; the Settings
  pane publishes the status returned by its own actions. There is no periodic
  renderer poll.
- The Settings switch calls the allowlisted sidecar method
  `hardcover_set_enabled` directly. Turning it off hides every Hardcover
  surface and stops Hardcover traffic: `graphql()` and `signIn()` throw
  `Hardcover is off. Turn it on in Settings before using it.` before any fetch,
  and the status probe is skipped.
- Turning the switch back on keeps the stored token, so a signed-in device
  returns to signed-in without a new OAuth flow.
- A successful probe clears a stale connection error and adopts a username
  change. A malformed probe response leaves the session as it was.
- `signOut()` clears the secret store, calls
  `clear_provider_match_account_cache` (best effort; failure does not block
  local sign-out), and records a signed-out, error-free session. The switch,
  links, matches and cached catalog facts stay.
- When the OS key store is unavailable the secret store never writes the token
  file; the pair lives only in main-process memory for that run.

## Flow: sign-in and token refresh

```mermaid
sequenceDiagram
    actor U as Reader
    participant R as Renderer
    participant M as HardcoverAdapter/Auth
    participant B as System browser
    participant H as Hardcover
    participant K as Secret store
    participant S as Sidecar

    U->>R: Sign in
    R->>M: exoshelf:hardcover-sign-in
    M->>S: hardcover_status (must be enabled)
    M->>M: beginSignIn: verifier, S256 challenge, state, random loopback port
    M->>B: open authorize URL with client_id, redirect_uri, scope, state, PKCE challenge
    B->>H: GET /oauth2/authorize
    H-->>B: redirect to 127.0.0.1 callback with code, state and iss
    B->>M: GET /hardcover/callback
    M->>M: check GET, path, state, issuer, then inspect error/code
    M-->>B: 200 "Signed in" page, close listener
    M->>H: POST /oauth2/token grant_type=authorization_code + code + verifier + redirect_uri + client_id
    H-->>M: access_token, refresh_token, expires_in
    M->>H: me { username onboarded } (best effort, failure keeps null username)
    alt onboarded is false
        M->>S: hardcover_set_session(signedIn=false, username=null, error="Finish setting up…")
        M-->>R: reject with the actionable error (no token stored)
    else completed or unknown
        M->>K: save credentials
        M->>S: hardcover_set_session(signedIn=true, username, error=null)
        M-->>R: signed-in status
    end
    Note over M,S: On other failures, clear session state to signedOut with the error message and reject
```

- Sign-in runs one browser handoff at a time. Starting another sign-in cancels
  the pending loopback listener, resolves the old call as signed out with no
  error, and opens a fresh authorize URL. The Settings button stays available
  as Restart sign-in while a handoff is pending, so an abandoned browser tab or
  an unfinished Hardcover setup never needs an app restart. Sign-out cancels a
  pending handoff too.
- The loopback listener accepts only `GET /hardcover/callback`; it validates
  `state` and `iss`, reports an OAuth `error`/`error_description`, requires a
  non-empty `code`, and times out after five minutes.
- The token response must contain non-empty `access_token` and `refresh_token`
  strings and a positive finite `expires_in`; missing fields fail the sign-in.
- If the `me` profile explicitly reports `onboarded: false`, sign-in fails before
  tokens are stored and records the instruction to finish setup on hardcover.app
  and sign in again; the retry works once onboarding is complete.
- `HARDCOVER_CLIENT_ID` is checked at runtime and rejects empty or placeholder
  values.
- A failed sign-in records `signedIn=false` with the error message in the
  sidecar session, so the Settings pane can display it.

Authorized requests and refresh:

```mermaid
sequenceDiagram
    participant Caller as Matcher / Compare / Sync
    participant M as HardcoverAdapter
    participant S as Sidecar
    participant K as Secret store
    participant H as Hardcover token endpoint
    participant G as Hardcover GraphQL

    Caller->>M: graphql(query, variables)
    M->>S: check hardcover_enabled via hardcover_status
    M->>K: load credentials
    alt token expires within 30s
        M->>H: POST /oauth2/token grant_type=refresh_token
        alt 200
            H-->>M: rotated access/refresh pair
            M->>K: save new pair before dropping old one
        else 400, 401 or 403
            M->>K: clear credentials
            M->>S: hardcover_set_session(signedIn=false, expired error)
        else other failure
            M->>S: record connection error, keep signed-in
            M-->>Caller: throw
        end
    end
    M->>G: POST /v1/graphql with Bearer access token
    alt 401
        G-->>M: 401
        M->>H: refresh once (single-flight)
        H-->>M: rotated pair
        M->>G: retry request once
    end
    G-->>M: HTTP status + JSON
    M-->>Caller: data, or HardcoverRequestError / Error
```

- Refresh is single-flight (`refreshInFlight`); the rotated pair is saved before
  the old one is dropped.
- A 401 on a GraphQL request triggers one refresh and one retry. A 401 or 403
  during a status probe ends the session with the expired message; other probe
  failures keep the session and display the connection error.
- `HardcoverRequestError` carries the HTTP status and parsed `Retry-After`
  (`seconds` or HTTP-date). Interactive calls have no automatic retry/pacing;
  they surface the error. The outgoing progress sync uses the status and
  `Retry-After` for its retry plan.
- GraphQL `errors` are joined into `Hardcover error: ...`; a response without
  `data` throws `Hardcover returned no data`.

## Flow: matching

`useHardcoverMatch(book, show)` runs when the Overview opens a book with
surfaces visible. It reads `get_provider_match_state`; when there is no stored
match it automatically runs `hardcover-match-book`. A background
`hardcover-changed` event for the book refreshes the state. Manual search,
accepting a candidate, pasted links, rating and status writes all pass through
the matcher's serialized queue (one task at a time).

```mermaid
sequenceDiagram
    participant UI as Overview / Match panel
    participant M as HardcoverMatcher
    participant A as HardcoverAdapter
    participant S as Sidecar
    participant H as Hardcover

    UI->>M: hardcover-match-book(bookUid, isbn, title, author)
    M->>S: get_provider_match_state
    alt already matched
        M-->>UI: {outcome: "linked"}
    else existing provider link without stored match
        M->>S: link_provider_book / set_provider_match via accept
        M-->>UI: {outcome: "linked"}
    else fresh miss stamp within 30 days
        M-->>UI: {outcome: "not-found"}
    else ISBN has a valid 10/13 shape
        M->>A: BooksByIsbn(cleanIsbn)
        alt exactly one book
            M->>A: BookById to facts and cover
            M->>S: link_provider_book + set_provider_match
            M-->>UI: {outcome: "linked"}
        else multiple books
            M-->>UI: {outcome: "suggestions", candidates} (returns early)
        end
    end
    Note over M: Only when no ISBN link or suggestions were returned: search title + author
    M->>A: SearchIds(q, limit 10, page 1)
    M->>A: BooksByIds(ids) to facts and covers, ordered by search rank, max 5
    alt results
        M-->>UI: {outcome: "suggestions", candidates}
    else no results
        M->>S: record_provider_match_miss
        M-->>UI: {outcome: "not-found"}
    end
```

- ISBN handling strips hyphens/spaces and accepts only 10 (including `X`) or 13
  digits. Exact equality is used; `_like`/similar filters are disabled upstream.
- Manual search trims title and author, joins them with a space, returns empty
  candidates for an empty query, fetches book rows for the ranked ids, and keeps
  at most five candidates.
- Candidate covers are downloaded from `image.url`, else `cached_image`
  (string or `url`); only PNG, JPEG, GIF and WebP bytes/Content-Type are
  accepted. Candidate covers are cached through `cache_provider_cover` and
  remembered in main memory for the run.
- Accepting fetches `BookById` with the dedupe filter, builds the facts, tries to
  download the cover, calls `link_provider_book` (rejecting a remote id already
  linked to another Exoshelf book), then `set_provider_match`. The sidecar stores
  the facts/cover and clears both the miss stamp and any `removedOnSite` marker.
- A pasted link is parsed locally before any network call. Accepted hosts are
  `hardcover.app` and `www.hardcover.app`; accepted shapes are
  `/id/book/<segment>`, `/id/books/<segment>`, `/book/<segment>` and
  `/books/<segment>`. A final segment of 1 to 10 digits is an id, including on
  `/books/123`. A non-numeric segment is accepted as a slug on the `/id/...`
  and `/books/...` shapes; a slug under top-level `/book/` is rejected. Invalid
  links get `That doesn't look like a Hardcover link.`; a missing book gets
  `No book was found at that Hardcover link.`
- A network failure rejects to the panel and never writes a miss stamp.
  Only a completed no-result lookup records `provider_match_miss`; the stamp
  suppresses auto-match for 30 days until a match is accepted or Unlink clears
  the match and refreshes the miss stamp.
- `buildFacts` chooses authors from contributions whose role is `author` (or
  absent), genres from `cached_tags.Genre`, the featured series else first
  `book_series`, community rating/count, and editions sorted by
  `users_read_count`. Audiobooks (format `audiobook`, reading format id `2`, or
  positive `audio_seconds`) are filtered out of the edition switch list; the
  most-read non-audiobook edition is the matched edition, falling back to
  `editions[0]` when every edition is an audiobook.
- The Overview shows suggestions, the manual search form, the paste-link form,
  or the not-found message. "Change match" reuses the same panel while the
  stored match is still present; accepting a new book re-points the link and
  upserts the match.

## Flow: display read and "Go there"

```mermaid
sequenceDiagram
    participant UI as Overview / Reader / Metadata
    participant M as HardcoverMatcher
    participant S as Sidecar
    participant A as HardcoverAdapter
    participant H as Hardcover

    UI->>M: hardcover-read-user-book(bookUid, hardcoverBookId)
    M->>A: ReaderUserBook(bookId)
    A->>H: me.user_books(where book_id) + open user_book_reads
    H-->>A: row or empty
    alt no row and previous entry had userBookId or removedOnSite
        M->>S: set_provider_match_user_book(nulls + removedOnSite=true)
        M-->>UI: null
    else no row and no previous shelf entry
        M->>S: set_provider_match_user_book(all fields null)
        M-->>UI: null
    else row exists
        M->>S: set_provider_match_user_book(clears removedOnSite)
        M-->>UI: rating, status, userBookId, progress, progressPages, editionId
    end
    Note over UI,M: Go there (when remote position differs by more than one page)
    UI->>S: move_to_provider_position(bookUid, "hardcover", percent)
    S->>S: reject 100 or above, write reading_progress and clear saved place
    S-->>UI: library-changed + hardcover-changed events
```

- The Overview triggers the display read once per
  `(bookUid, hardcoverBookId)` when surfaces are visible. The reader hook
  `useHardcoverReaderSession` triggers one display read per open book. There is
  no polling and no page-turn call from either display read.
- `readUserBook` caches the remote `rating`, `user_book_status.status ?? slug`,
  open read `progress`/`progress_pages`/`edition_id` (falling back to the row's
  edition id) and `userBookId`. A previous `userBookId` that disappears on a
  later read marks `removedOnSite`; a present row clears the marker.
- `provider_match_cache.user_book` is the cached display state for the current
  Hardcover surfaces. `book_provider_links.status` remains the provider-link
  contract's status column and is written by the explicit
  `apply_provider_reading_update` sidecar operation.
- Position helpers in `electron/shared/hardcoverPosition.ts`: a page count is
  looked up in the matched edition list; the remote percent uses
  `progress_pages / pages` when both are known, otherwise the raw `progress`.
  "Go there" is offered while the remote position is below 100% and differs by
  more than one page (or is more than one page in when there is no local
  position). It writes local `reading_progress` through the sidecar, clears the
  saved place, emits `library-changed`/`hardcover-changed`, and never queues a
  page turn. A remote 100% position cannot finish a book locally.
- While `removedOnSite` is set, the Overview shows the removed message, hides
  the remote position, and the status picker can add the book back. Re-shelving
  through the status picker, rating, re-matching, or a later display read that
  finds the entry clears the marker.

## Flow: rating and status control

```mermaid
sequenceDiagram
    actor U as Reader
    participant UI as Hardcover section
    participant M as HardcoverMatcher/Library
    participant S as Sidecar
    participant A as HardcoverAdapter
    participant H as Hardcover

    U->>UI: picks half star or Clear
    UI->>M: hardcover-set-rating(bookUid, rating)
    M->>A: ReaderUserBook(bookId)
    alt no library entry
        opt rating is not null
            M->>A: insert_user_book(book_id, status_id=1 Want to Read, rating, edition_id)
            A->>H: mutation
            H-->>A: action envelope with id and user_book
        end
    else entry exists
        M->>A: update_user_book(id, {rating})
        A->>H: mutation
        H-->>A: action envelope with user_book
    end
    M->>S: set_provider_match_user_book(cached rating/status, clear removedOnSite if reshelved)
    M-->>UI: userBook (UI converges, errors revert the label)

    U->>UI: picks status (Want to Read / Currently Reading / Read / Paused / Did Not Finish)
    alt Read
        UI->>UI: await local finish action (queues 100% push)
    end
    UI->>M: hardcover-set-status(bookUid, slug)
    M->>S: get_pending_provider_progress (check finish push queued)
    M->>A: ReaderUserBook(bookId)
    alt no entry and Read with queued finish push
        Note over M: sync owns the remote insert, return Read status
    else no entry
        M->>A: insert_user_book(book_id, status_id, edition_id)
        A->>H: mutation
        H-->>A: action envelope with id
    else entry exists
        M->>A: update_user_book(id, {status_id, edition_id})
        A->>H: mutation
        H-->>A: action envelope
    end
    M->>S: set_provider_match_user_book(status, userBookId, clear removedOnSite)
    M-->>UI: userBook (UI converges, errors revert the label)
```

- Rating accepts half stars from 0.5 to 5 and `null` to clear. It is disabled
  while pending, offline, or for a book with no `bookUid`. Clearing a rating on
  an unshelved book makes no remote mutation and clears the cached rating.
  Rating an unshelved book inserts it as Want to Read; the UI states this.
- Mutation responses are checked for a non-empty `error` field; rating writes
  require the selected `user_book` echo, and an insert status write requires an
  `id`. Writes refresh the cached user book through
  `set_provider_match_user_book`, clearing `removedOnSite` when the book is on
  the shelf.
- The status picker offers exactly the five canonical values. Paused and Did
  Not Finish are remote-only: they do not change local progress or the local
  reading status. Picking Read first awaits the existing local finish action
  (progress 100, Finished section, queued push) and then asks Hardcover to set
  Read; if the finish push is still queued and the book has no library entry,
  the library layer skips a duplicate insert and lets the sync insert it.
- Status labels are normalized to recognize both display names and slugs
  (`Read`/`finished`, `Currently Reading`/`reading`, `Want to Read`,
  `Paused`, `dropped`/`Did Not Finish`/`dnf`). Unknown labels do not map to a
  status id.
- The automatic status whitelist is implemented in `statusWriteAllowed`:
  - a finished push may write Read when the current remote status is not Read;
  - a non-finished push may write Currently Reading only when the current
    remote status is Want to Read.
    A book with no library entry is inserted separately as Currently Reading (or
    Read on finish). Every other existing entry receives position only. The full
    rule and its rationale are in ADR 0026.

## Flow: Update from Hardcover

```mermaid
sequenceDiagram
    actor U as Reader
    participant UI as Metadata panel / dialog
    participant C as HardcoverCompare
    participant S as Sidecar
    participant A as HardcoverAdapter
    participant H as Hardcover

    U->>UI: Update from Hardcover…
    UI->>C: exoshelf:hardcover-read-comparison(bookUid, hardcoverBookId)
    C->>A: HardcoverComparison(bookId)
    A->>H: book + editions catalog fields
    C->>S: get_provider_match_state (edition id, cached cover)
    opt no cached match cover but catalog cover exists
        C->>H: download cover
        C->>S: cache_provider_cover (remember path for this book)
    end
    C-->>UI: fields + coverPath
    U->>UI: picks fields (and optionally cover), Apply
    UI->>C: exoshelf:hardcover-apply-metadata(bookId, bookUid, form, applyCover)
    opt applyCover
        C->>C: read cached match cover path as bytes (fail if missing/unreadable)
    end
    C->>S: apply_book_metadata(bookId, normalized form)
    opt applyCover
        C->>S: set_book_cover_bytes(bookId, bytes)
    end
    C->>S: get_book_metadata(bookId)
    C-->>UI: refreshed effective/source/overridden view
```

- Comparison fields: title, subtitle, authors, publisher, language, ISBN
  (ISBN-13 then ISBN-10), publication date (edition `release_date`, book
  `release_date`, or year string), series name and index, description, and
  subjects (genres). The edition is the stored match edition, else the matched
  facts edition.
- The dialog only enables rows where Hardcover has a value and it differs from
  the current draft; the cover checkbox starts selected when Hardcover has a
  cover and the local book has no cached cover. Applying changes only library
  metadata overrides (via `apply_book_metadata`) and optionally the cached cover
  bytes; it never writes the book file and sends nothing to Hardcover. The form
  is normalized/validated by `hardcoverMetadataParams.ts` in main before the
  sidecar sees it.
