-- Account-scoped cache of the reader's remote library entry (exoshelf-8sfi.1).
--
-- The cached user book (rating, status, position, removal marker) belongs to
-- one Hardcover account, not to the book alone: two accounts on one device
-- must never see or write each other's cached entry, and a failed sign-out
-- cleanup or a revoked token must not leak the previous account's data into
-- the next sign-in. `account_id` is the Hardcover user id, or 0 for rows
-- written before an account was verified — those stay held and invisible
-- until the reader confirms they belong to the signed-in account.
--
-- The rows move out of `provider_match_cache`, which keeps only the
-- book-level data (edition, facts, cover) that every account shares. Both
-- tables key on the durable book and cascade with it; both are per-device
-- local state, never in the sync folder.
--
-- Forward-only: a rolled-back app fails closed on the newer schema version.

CREATE TABLE provider_user_book_cache (
    book_uid   TEXT NOT NULL REFERENCES book_records(uid) ON DELETE CASCADE,
    provider   TEXT NOT NULL CHECK (trim(provider) != ''),
    account_id INTEGER NOT NULL DEFAULT 0 CHECK (account_id >= 0),
    user_book  TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (book_uid, provider, account_id)
);

INSERT INTO provider_user_book_cache (book_uid, provider, account_id, user_book)
SELECT book_uid, provider, 0, user_book
FROM provider_match_cache
WHERE user_book IS NOT NULL;

ALTER TABLE provider_match_cache DROP COLUMN user_book;
