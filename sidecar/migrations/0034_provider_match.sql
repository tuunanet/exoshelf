-- Matched provider edition and the "nothing found" cache (tuxbooks-qcax.3).
--
-- `provider_match_cache` stores, beside the provider link, the matched remote
-- edition and the facts the Hardcover section renders from it (JSON), plus the
-- cached cover path and the reader's remote rating/status. `provider_match_miss`
-- records that a match attempt found nothing, stamped with the sidecar clock,
-- so auto-match stays quiet for 30 days; an accepted match deletes the row.
--
-- Both tables key on the durable book (`book_uid`) like the provider links and
-- cascade with it. `book_provider_links` keeps its shape and uniqueness rules
-- untouched (docs/PROVIDERS.md). Both are per-device local state: they are
-- never written into the sync folder.
--
-- Forward-only: a rolled-back app fails closed on the newer schema version.

CREATE TABLE provider_match_cache (
    book_uid   TEXT NOT NULL REFERENCES book_records(uid) ON DELETE CASCADE,
    provider   TEXT NOT NULL CHECK (trim(provider) != ''),
    edition_id INTEGER,
    facts      TEXT NOT NULL,
    cover_path TEXT,
    user_book  TEXT,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (book_uid, provider)
);

CREATE TABLE provider_match_miss (
    book_uid   TEXT NOT NULL REFERENCES book_records(uid) ON DELETE CASCADE,
    provider   TEXT NOT NULL CHECK (trim(provider) != ''),
    checked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (book_uid, provider)
);
