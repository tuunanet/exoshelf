# ADR 0027: One consent, then hands-off recovery

Status: accepted
Date: 2026-12-28
Decides: how a cross-account Hardcover recovery asks for consent, what it
applies without further confirmation, how it retries and resumes, and when it
stops
Relates to: ADR 0025 (outbound network lives only in the Electron main
process), ADR 0026 (the reader owns the Hardcover status; automatic writes
are a whitelist of two and deliberate removals are respected),
`docs/HARDCOVER.md` ("The recovery consent and hands-off apply",
"Hardcover comparison"), `CONTEXT.md` (Recovery event, Hands-off apply,
Sync decision)

## Context

When a device holds reading work bound to one Hardcover account and a
different account is verified and signed in, the reader can rebuild their
Hardcover library from what is already on the device. The rebuild preview and
the per-book approval already exist. What it needed was a way to ask once
instead of per book, survive a restart, and stay safe around account changes.

Three existing rules bound the design. Outbound Hardcover requests live only
in the Electron main process (ADR 0025). Local durable state lives in the
Rust sidecar; the sync decision for a different account is a pair-keyed,
single-slot record in `sync_meta` that survives restart and is never inherited
by a new account (exoshelf-8sfi.2). The reader owns the Hardcover status:
automatic pushes are a whitelist of two and a deliberate removal is never
silently reverted (ADR 0026). Recovery is an explicitly approved operation,
not a new automatic push, but it must not disturb either rule.

## Decision

### D1. One pair-keyed consent record per recovery event

A recovery event is the detected account pair: the device-held account and the
signed-in verified account. Consent is a single-slot record in the sidecar's
`sync_meta` mirroring the sync decision record: device-held account id,
target account id, and an RFC 3339 consent stamp. The sidecar derives the pair
when granting, so the renderer can never submit one. Granting for the same
pair reuses the stored record unchanged. A different target account does not
inherit the record and asks again; a later grant replaces it. Revoking removes
the record. The record survives restart, and callers match both ids against
the live pair before treating it as active.

### D2. Hands-off apply of the safe subset

After consent, recovery runs the comparison and applies the safe subset
without per-book confirmation: missing entries with the matched edition and
suggested status, blank statuses restored, and eligible blank date-free
positions filled. It uses the same preview and apply pipeline as manual
approval, so the status write-then-clear policy, the readback dedupe, and the
exception rules still hold. Deliberate removals, ambiguous evidence, failed
lookups, mismatched editions and unknown dates stay exceptions waiting for a
per-item decision; the completion report offers the explicit actions
(`Add anyway`, `Check again`, retry).

### D3. In-session retries with backoff

A failed change retries in-session on the progress retry ladder, touching only
the failed books. A server `Retry-After` waits the given delay without
consuming a ladder rung. A retry pass rechecks local evidence and the
destination before writing, so a lost response never duplicates an entry or a
read.

### D4. Restart resumes outstanding gaps only

While the consent record matches the live pair, app startup and repeat
switches to that pair resume recovery. Each pass re-derives its plan from
local evidence; anything already in the approved state reads back as done.
The per-account write-then-clear debt of an interrupted run is persisted so
the next pass clears dates it already wrote first. A lost response cannot
create a second entry or read.

### D5. Stop conditions and separation from sync choice

Sign-out, an account change, turning the Hardcover switch off, or revoking
consent stops the run at its next guard and cancels pending retries; a stopped
run is reported as stopped, never finished. No recovery path reads or writes
the sync-decision keys, and recovery never implies future-only sync. The sync
decision stays the reader's separate choice (exoshelf-8sfi.2).

### D6. Same-account recovery is manual

A reader rebuilding their own signed-in account reuses the same recovery
event and run pipeline from Settings, but there is no automatic trigger for
the same account. The automatic comparison opens only when the device's held
work belongs to a different account than the verified one and that switch
happens while the app is running; a launch already in that state stays on the
library with Compare and Recover in Settings.

### D7. Batched reads stay in main

Destination lookups for a preview are batched through GraphQL aliases of at
most 25 books per request, in Electron main under ADR 0025. A failed lookup is
never treated as absence; a per-alias failure isolates to its book, and a
failed batch does not stop later batches. A batched preview keeps the
per-book 429 behavior: one failed chunk of 25 books continues with the rest,
with no separate pacing policy yet.

## Considered options

- **Per-book approval for recovery.** Rejected. It is the existing manual
  comparison flow; at 1000+ books it defeats the reason to recover.
- **Ask on every switch.** Rejected. The consent record is pair-keyed and
  durable, so repeat switches to the same target reuse the one consent while a
  different target account still asks again.
- **Reuse the sync decision record for recovery consent.** Rejected. Future
  sync and rebuilding the library are separate choices; one must never imply
  the other.
- **Treat recovery writes as automatic pushes.** Rejected. Recovery is an
  explicit operation permitted to write the safe subset; ADR 0026's automatic
  whitelist and deliberate-removal protections remain untouched.
- **Keep the run in the renderer.** Rejected. Durable state belongs to the
  sidecar and network calls to main; main keeps the run so a closed dialog can
  reattach and a restart can resume.

## Consequences

- One consent covers a whole recovery event; a changed pair or a revoke asks
  again.
- A stopped or failed run can be resumed without duplicating writes, and the
  completion report shows completed, skipped and failed changes.
- A 429 during a large batched preview fails one chunk and continues with the
  rest; a deliberate pacing policy remains future work.
- Signing out or switching accounts mid-run leaves the run stopped rather than
  applying the remainder to a different account.
- `CONTEXT.md` defines Recovery event and Hands-off apply, and
  `docs/HARDCOVER.md` maps the consent, apply, run and batching paths.
