# Provider links

A provider link records that one durable book is also tracked on a third-party
reading service. The link belongs to the book (`book_uid`), never to a file
row, so it survives unwatch, Remove, a move, and a re-import (ADR 0014 D11).

This document is the contract the Hardcover integration builds on. The
current implementation, process boundary, sequence flows and test seams are in
[HARDCOVER.md](HARDCOVER.md).

## Stored state

Two tables in `sidecar/migrations/0021_provider_links.sql`:

- `book_provider_links` holds one row per `(book_uid, provider)`: the remote
  id, the provider's last known status, and timestamps. `(provider, remote_id)`
  is unique, so two durable books cannot claim the same remote record.
- `book_provider_pending_progress` holds at most one unsent page-turn per
  link. A later page turn replaces the queued value. The row cascades with
  the link.

The provider status is cached provider data, not a second ExoShelf reading
status. ExoShelf keeps using `reading_progress` for its own state.

Matching keeps its answer beside the link in
`sidecar/migrations/0034_provider_match.sql`:

- `provider_match_cache` holds one row per `(book_uid, provider)`: the matched
  edition id, the facts JSON the Hardcover section renders, the downloaded
  cover's path in the artwork cache, and the reader's remote rating, status,
  and latest position. Accepting a match upserts the row; switching the edition
  changes only the edition id.
- `provider_match_miss` stamps that a match attempt found nothing
  (`checked_at`, sidecar clock); the adapter reads it to keep auto-match
  quiet for 30 days. An accepted match clears the row, and the adapter never
  records a miss for a network failure.

Both cascade with the durable book and stay out of the sync folder. The link
table's shape and uniqueness rules are unchanged.

## Command contract

All methods take the durable `bookUid`. None of them resolves a file row.

| Method                          | Parameters                                           | Result           |
| ------------------------------- | ---------------------------------------------------- | ---------------- |
| `list_provider_links`           | `bookUid`                                            | `ProviderLink[]` |
| `link_provider_book`            | `bookUid`, `provider`, `remoteId`                    | `ProviderLink`   |
| `unlink_provider_book`          | `bookUid`, `provider`                                | `boolean`        |
| `apply_provider_reading_update` | `bookUid`, `provider`, `status?`, `progressPercent?` | `ProviderLink`   |

`ProviderLink` serializes as `bookUid`, `provider`, `remoteId`, `status`,
`statusUpdatedAt`, `linkedAt`, and `updatedAt`. `status` is one of
`want_to_read`, `reading`, `paused`, `finished`, or `dropped`, or `null` before
the provider reports one. Book and Reading history payloads also include
`providerLinks` so the UI renders the link without another request.

`link_provider_book` is idempotent for the same book and provider. Re-pointing
a link at a different remote id clears the cached status.

## Status mapping

There is one ExoShelf reading model: `reading_progress.progress_percent` is
`NULL` before the book is opened, a value in `0..=100` while reading, and
`100` for finished. The Hardcover status is not a second one. It is the
reader's status for the book on Hardcover, a user-writable remote field
cached on the provider link (ADR 0026). The canonical values are
`want_to_read`, `reading`, `paused`, `finished`, and `dropped`, and the
user-facing label for `dropped` is Did Not Finish, matching Hardcover's own
words. Paused and Did Not Finish have no local meaning: they never pause or
alter the reader.

### Inbound

Nothing applies to local state without an explicit click, and a remote
finished status never finishes a book locally. An explicit update maps the
provider status onto local state as follows.

| Provider status | Durable progress effect                                        |
| --------------- | -------------------------------------------------------------- |
| `want_to_read`  | None. The status is cached on the link.                        |
| `reading`       | Only an explicit `progressPercent` in the update is written.   |
| `paused`        | Only an explicit `progressPercent` in the update is written.   |
| `finished`      | `progress_percent = 100`, the same result as Mark as finished. |
| `dropped`       | Only an explicit `progressPercent` in the update is written.   |

A `finished` update wins over a supplied percentage. A progress-only update
leaves the cached status alone. Both directions accept only `0..=100` and
reject an update that carries neither field.

### Outbound

Automatic pushes are a whitelist (ADR 0026). The outbound progress sync may
write a status in exactly these cases, decided against the current remote
status: the sync re-fetches it before any automatic status write, and falls
back to the cached status when the fetch fails rather than blocking the
position push.

| Current status | First reading progress | Explicit local finish |
| -------------- | ---------------------- | --------------------- |
| unset          | → Currently Reading    | → Read                |
| `want_to_read` | → Currently Reading    | → Read                |
| `reading`      | no status write        | → Read                |
| `paused`       | no status write        | → Read                |
| `dropped`      | no status write        | → Read                |
| `finished`     | no status write        | → Read                |

An unset or Want-to-Read status upgrades to Currently Reading on the first
reading progress, and an explicit local finish sets Read unconditionally,
whatever the previous status. Paused, Did Not Finish, and Read are never
changed by an automatic push: those books receive page position only, and
position pushes are unaffected by the guard.

An unset status has two cases. A book that was never shelved has no
remembered library entry id, and its first progress inserts it as Currently
Reading (or as Read on finish). A book whose link previously stored a
`user_book_id` but whose re-fetch now returns no library entry was removed
from the shelf on site: the link gets a negative `removedOnSite` marker and
automatic pushes neither insert the book nor write a status while it is
set. The latest queued position is held in
`book_provider_pending_progress` without being sent or discarded, so it
syncs after the book is re-shelved; it is not recorded as a sync issue. The
marker clears when the reader re-shelves the book deliberately: picking any
status in the Overview's Hardcover section, rating an unshelved book (which
inserts it as Want to Read), or re-matching the book. A display read that
finds the entry again also clears it. The Overview shows that the book was
removed from the Hardcover library instead of displaying the stale cached
status while the marker is set.

### Manual status control

The status control in the Hardcover section of the book Overview offers all
five statuses: Want to Read, Currently Reading, Read, Paused, and Did Not
Finish. It renders only for matched books and keeps working while the file
is missing. Picking Read routes through the existing local finish action
(progress 100, the Finished section, an immediate queue) and additionally
writes Read remotely. That remote write runs only after the finish action
has queued its push, and on a book with no library entry it leaves the
insert to the queued push: `insert_user_book` documents no upsert
semantics, so a second insert from the control could duplicate the entry.
The other four values are remote-only writes: no local progress, reader,
or section state changes, and they never route through
`apply_provider_reading_update`, which writes local progress. On a matched
book with no library entry, picking one of those four inserts the entry
with the chosen status; an entry already there is updated in place. The
control updates its label optimistically and, on a failed write, shows the
error inline and restores the previous label.

Rating a book that is on no Hardcover shelf keeps its current behavior: the
entry is inserted as Want to Read together with the rating and any removal
marker clears. The section discloses that shelving in a one-line note.

## Absent books

A book with no file rows is in Reading history. For that book:

- the link and its last known status stay in `book_provider_links`;
- `apply_provider_reading_update` still writes the cached status and the
  durable progress row;
- a page turn is never queued, because
  `book_provider_pending_progress` is written only while the book has a file
  row. There is nothing open to page through;
- re-importing the same bytes reattaches the file to the same `book_uid` and
  the link is visible again.

Remote updates are not local reading activity, so they never write the queue.
The queue is written by `save_reading_progress`, which is called by an open
reader. Mark as finished also queues 100%.

## Reading sync (outward)

The sidecar announces every queued turn with
`provider-progress-queued` (`{ bookUid, provider, progressPercent, finished }`)
and keeps at most one row per link. The adapter drains it:

- wait 60 seconds of quiet after the latest turn, send anyway 5 minutes after
  the first unsent turn, never send twice for one book within 15 seconds, and
  skip a send when the computed page is unchanged;
- send at once on reader close and on Mark as finished;
- keep a failed turn queued and retry after 60 seconds, 5 minutes, 15 minutes,
  1 hour, 6 hours, then 24 hours; a 429 waits for `Retry-After`;
- acknowledge by deleting the row only when `queued_at` is the version that was
  sent, so a turn queued during the request survives.

Only a percent and "finished" cross outward. The divisor is the page count of
the edition the open Hardcover read is attached to. The last page is sent only
when the book is finished locally; before that the page is capped one short. An
edition with no page count, or an audiobook, gets status only, under the same
whitelist.

Status writes follow the whitelist in Status mapping: an unset or Want-to-Read
status upgrades to Currently Reading on the first progress, an explicit local
finish sets Read unconditionally, and Paused, Did Not Finish, and Read books
receive position only. Before writing a status the adapter re-fetches the
current remote status and falls back to the cached one if the fetch fails. The
library entry is added when it is missing for a book that was never shelved;
a link marked `removedOnSite` holds its queued position instead of inserting
the entry again until the reader re-shelves or re-matches the book. The
adapter asks for the latest read when a detail page or the reader opens
(rating, status, and position); there is no periodic poll. When Hardcover's
position differs by more than a page, the section offers "Go there", which
writes that percent locally and clears the saved place. Nothing moves without
the click, and a remote finished status never finishes a book locally.

## Unlink and Forget

`unlink_provider_book` deletes the local link and its queued page turn, drops
the stored match from `provider_match_cache`, and records a miss in
`provider_match_miss`, so auto-match stays quiet for 30 days after a manual
unlink. It does not call the provider and does not delete remote history.
Forget (ticket exoshelf-ip6.7) calls this operation before the durable record
goes away. Deleting a durable record without calling it also cascades the local
link, but Forget must use the explicit operation so the intent is recorded.

## Fake provider and tests

`sidecar/tests/provider_links.rs` contains a `FakeProvider` that exercises the
same JSON-RPC surface a real adapter would use. It links, pushes remote
status/progress, reads the outgoing queue, and unlinks without opening a
socket. Its journeys cover create/read/remove by `bookUid`, survival across
unwatch, Reading history display, remote updates while absent, no page-turn
queue while absent, queue coalescing while a file is open, and unlink cleanup.

## What Hardcover integration must implement

Outside this module, the Hardcover adapter owns:

1. OAuth, HTTP, retries, and rate limiting. None of that belongs in the
   sidecar until a later ticket.
2. Mapping Hardcover's reading statuses onto the five canonical values above.
   An unmapped status must stay out of the link rather than inventing a new
   local status. On the outward path a status write is allowed only under the
   whitelist in Status mapping: the Want-to-Read upgrade on the first
   progress and the Read override on an explicit local finish, with every
   other push sending position only. Those writes stay on the provider and do
   not change the local status model.
3. Linking a local book with `link_provider_book`, using `bookUid` and the
   Hardcover book id. It must never key on a path or a file row.
4. Caching remote status and position from the display read; reading sync never
   calls `apply_provider_reading_update`. The low-level command remains for
   explicit provider updates and keeps the saved place; the status control's
   remote-only writes do not route through it. Only the explicit
   "Go there" click writes a provider position locally and clears it.
5. Draining `book_provider_pending_progress` after local page turns and calling
   the Hardcover API. The adapter owns the cadence above: 60-second quiet,
   5-minute cap, 15-second floor, unchanged-page skip, immediate send on close
   or finish, the retry ladder, and the `Retry-After` wait. It acknowledges a
   sent turn with a compare-and-delete on `queued_at`.
6. Treating an absent book as linked, not missing. It can accept remote
   updates, but ExoShelf must not push page turns for it.
7. Calling `unlink_provider_book` on Forget and leaving the remote reading
   history intact.
8. Calling `clear_provider_match_account_cache` on sign-out: it forgets the
   account-specific match cache while keeping the provider links and cached
   catalog facts.
9. Writing the open read through `update_user_book_read` with `progress_pages`
   and the read's edition, or `insert_user_book_read` when the entry has no
   open read. Both responses are checked for `error` and for the saved page.
   A never-shelved library entry is inserted with `insert_user_book` at
   Currently Reading (or Read on finish); a link whose remembered entry
   disappeared gets `removedOnSite` and holds its queued position instead of
   inserting. An existing entry's status is written only when the whitelist
   allows it, the Want-to-Read upgrade on the first progress and the Read
   override on finish, so Paused, Did Not Finish, and Read entries receive
   position only.

Cross-device provider links and full sync durability are ticket
exoshelf-ip6.9. Cross-edition relink is ticket exoshelf-ip6.8: a confirmed
link only records that two books are editions of one work. It never moves a
provider link or cached status to the other edition. Moving a link between
linked editions is its own confirmed action, `move_provider_links`: the
link, its cached status, and its queued page turn change owners, reading
progress stays put, and the moved-off edition records a match miss so
auto-match does not quietly re-tether it. See `docs/DATABASE.md` for the
local `book_edition_links` relation.
