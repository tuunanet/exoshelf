# ADR 0026: The reader owns the Hardcover status

Status: accepted
Date: 2026-12-13 (amended 2026-12-15 for deliberate removals, exoshelf-q46d.7)
Decides: who may change the Hardcover status, which automatic pushes may
write it, how the reader sets it from ExoShelf, and what the interface says
about the rating side effect
Relates to: ADR 0014 D11 (provider links hang off the book), ADR 0025
(outbound network lives only in the Electron main process),
`docs/PROVIDERS.md` ("Status mapping", "Reading sync (outward)"),
`CONTEXT.md` (Provider link, Hardcover status, Did Not Finish)
Supersedes: the outward status wording in `docs/PROVIDERS.md` that set
Currently Reading on the first progress push and Read on finish; the
behavior behind that wording wrote the status on every push

## Context

ExoShelf keeps one local reading value per book: `reading_progress` is unset
before the book is opened, runs 0..=100 while reading, and 100 means
finished. The Hardcover status is a different thing. It is the reader's own
choice on Hardcover, cached on the provider link (ADR 0014 D11). But the
outbound sync wrote it as if it were ExoShelf's: every progress push set
Currently Reading on the remote entry and a finish set Read. Turning pages
silently flipped a book the reader had paused, marked Did Not Finish, or
finished back to Currently Reading. Rating a book silently shelved it as
Want to Read without saying so. And Want to Read, Paused, and Did Not Finish
could not be set from ExoShelf at all. A reader who curates their Hardcover
library could not trust ExoShelf with it: every reading session risked
stomping a deliberate choice, and the rules behind it were invisible.

## Decision

### D1. ExoShelf owns progress, the reader owns the Hardcover status

The local reading model stays progress-only and does not change. The
Hardcover status is a user-writable remote field cached on the provider
link, never a second local status. Inbound behavior is unchanged: nothing
applies to local state without an explicit click, and a remote finished
status never finishes a book locally (ADR 0014).

### D2. Automatic writes are a whitelist of two

The outbound progress sync may write a status in exactly these cases:

1. An unset or Want-to-Read status upgrades to Currently Reading on the
   first reading progress.
2. An explicit local finish sets Read unconditionally, whatever the
   previous status. A book the reader once paused ends up Read.

Every other automatic push sends page position only. Paused, Did Not Finish,
and Read are never changed by an automatic push; those books receive page
position and nothing else. The guard does not touch position pushes, so a
Read book keeps tracking pages and a deliberate reread feature can arrive
later without data damage. The guard also makes the in-flight race
harmless: a push already in flight when the reader picks a status carries
position only.

The whitelist distinguishes an unset book that was never shelved from a
book the reader removed from their Hardcover shelf on site. A book the
reader never shelved has no remembered library entry id and still takes
the auto-insert path on its first progress (story 7). If a re-fetch returns
no library entry for a `user_book_id` the provider link previously stored,
the link gets a negative `removedOnSite` marker: automatic pushes never
insert or change the status while it is set. The queued position is held
in `book_provider_pending_progress` without being sent or discarded, so it
syncs once the reader re-shelves the book; it is not surfaced as a sync
issue. The marker clears when the reader re-shelves the book deliberately:
picking any status in the Overview's Hardcover section, rating a book that
is on no shelf (which inserts it as Want to Read), or re-matching the book.
A display read that finds the entry again also clears it.

### D3. The newest remote choice wins

Before any automatic status write, the sync re-fetches the current remote
status from Hardcover, so a choice the reader just made on the site is not
overwritten from a stale cache. If the fetch fails, the sync applies the
whitelist to the cached status instead of blocking the position push.

### D4. The reader can set all five statuses from the Overview

A status control in the Hardcover section of the book Overview offers Want
to Read, Currently Reading, Read, Paused, and Did Not Finish. It renders
only for matched books and keeps working while the file is missing, because
it goes through the link, not the file. On a matched book with no Hardcover
library entry, picking a status inserts the entry with that status; on an
existing entry it updates the entry in place. While the removal marker is
set, the section says the book was removed from the Hardcover library
instead of showing the stale cached status, and a pick clears the marker.

Picking Read routes through the existing local finish action, so progress
hits 100, the book lands in the Finished section, a turn queues for
immediate send, and Read is also written remotely. The other four values
are remote-only writes: no local progress, reader, or section state
changes, and Paused and Did Not Finish never pause or alter the local
reader. Remote-only writes do not route through the low-level
provider-update command, which writes local progress. The control updates
its label optimistically and, on a failed write, shows the error inline and
restores the previous label.

### D5. The rating side effect stays, and is disclosed

Rating a book that is on no Hardcover shelf still inserts the entry as Want
to Read together with the rating, and clears any removal marker because the
reader has shelved it again. The section gains a one-line disclosure saying
so, so shelving is never a surprise. Every user-facing label for the dropped
value says Did Not Finish, the words Hardcover itself uses. The canonical
stored value is unchanged.

### Today's behavior

Page turns stomp Paused, Did Not Finish, and Read; rating silently shelves
as Want to Read.

```mermaid
sequenceDiagram
    actor R as Reader
    participant E as ExoShelf (outbound sync)
    participant H as Hardcover

    Note over R,H: The reader paused this book on Hardcover
    R->>E: turns a page
    E->>H: write position + status
    Note over H: Paused (or Did Not Finish) is stomped to Currently Reading

    Note over R,H: The reader finished this book on Hardcover
    R->>E: reopens it to check a chapter
    E->>H: write position + status
    Note over H: Read silently downgrades to Currently Reading

    R->>E: rates a book that is on no Hardcover shelf
    E->>H: insert entry as Want to Read with the rating
    Note over R: nothing says the book was just shelved

    Note over R,E: no control exists to set Want to Read, Paused, or Did Not Finish from ExoShelf
```

### Target behavior

The whitelist, the re-fetch, the finish override, and the manual control.

```mermaid
sequenceDiagram
    actor R as Reader
    participant E as ExoShelf
    participant H as Hardcover

    Note over R,H: A book paused on Hardcover
    R->>E: turns a page
    E->>H: re-fetch current status
    H-->>E: Paused
    E->>H: write position only
    Note over H: Paused survives, position still syncs

    Note over R,H: A book shelved as Want to Read
    R->>E: first reading progress
    E->>H: re-fetch current status
    H-->>E: Want to Read
    E->>H: write position + status
    Note over H: upgrades to Currently Reading

    Note over R,H: A book the reader once paused
    R->>E: Mark as finished
    E->>E: local finish, progress 100, Finished section, queued turn
    E->>H: write position + Read with finish date and last page
    Note over H: Read wins whatever the old status was

    Note over R,H: The status control in the Hardcover section
    R->>E: picks Did Not Finish
    E->>H: write status only
    Note over E: label updates at once, nothing local changes, an error shows inline and reverts the label

    R->>H: removes the book from their shelf on site
    R->>E: turns a page
    E->>H: re-fetch finds no entry for the remembered user_book_id
    Note over E: set removedOnSite, hold the position, no automatic insert

    R->>E: picks a status in the Hardcover section
    E->>H: insert the entry with the chosen status
    Note over E: marker clears, the held position syncs to the re-shelved book

    R->>E: rates a book that is on no Hardcover shelf
    Note over R,E: the section says the rating adds it to Want to Read
```

If a re-fetch fails, ExoShelf falls back to the cached status for the
whitelist decision and still pushes the position.

## Considered options

- **Keep writing the status on every progress push.** This is today's
  behavior. Rejected: it stomps deliberate choices, and the reader cannot
  see the rule doing it.
- **Gate the Want-to-Read upgrade behind a progress threshold.** A brief
  peek at a Want-to-Read book still upgrades it under the first-progress
  rule, and that trade-off is accepted for now. The threshold is the cheap
  knob if it bothers readers, and it should be revisited as a decision, not
  patched as a bug fix.
- **Two-way status sync.** Rejected. Inbound stays click-gated (ADR 0014);
  a remote finished status never finishes a book locally.
- **Give Paused and Did Not Finish local meaning.** Rejected. They are
  remote shelf states with no local counterpart, and inventing one would
  turn ExoShelf's reading model into a status model.

## Consequences

- Statuses already overwritten by earlier versions are not repaired. The
  guard only stops new stomps.
- Position-only updates on a Read book leave the old finish date on the
  remote read record. An explicit reread affordance, with new remote read
  records for rereads, is future work.
- Fewer status mutations reach the API, which eases rate-limit pressure and
  keeps the retry ladder quiet.
- Respecting a deliberate removal means position pushes have nowhere to
  write while the book is off the Hardcover shelf. The latest position waits
  in the pending queue until the reader re-shelves the book, so the cost is
  delayed position sync rather than a silent re-shelve.
- `docs/PROVIDERS.md`'s "Status mapping" section carries the whitelist
  matrix, and `CONTEXT.md` defines Hardcover status and Did Not Finish.
