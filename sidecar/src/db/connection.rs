use std::path::{Path, PathBuf};

use sqlx::migrate::Migrator;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use sqlx::SqlitePool;

use crate::domain::StartupRecovery;
use crate::error::AppError;

/// The embedded migration set. After a new migration lands, opening an
/// existing database takes a consistent backup before applying it.
static MIGRATOR: Migrator = sqlx::migrate!();

/// Pre-rename checksums for migrations whose comments were edited by the
/// tracker-id rename (#542). SQLx hashes the whole file, so catalogs from
/// before that change store these old hashes; startup updates them to the
/// embedded hashes before migrating.
const RENAMED_MIGRATION_CHECKSUMS: &[(i64, &str)] = &[
    (
        11,
        "44a146ba83914427297affbdc7116925036408de0f1af8c43da23f9c6926346044605b1bbdba533f71e049b0e704e610",
    ),
    (
        17,
        "be448593b9752403da5bfd1780473820bf63105952fe1ff5f9b1e36c255494cbdb47acf1a93a4e40904ba6c807ab3cc9",
    ),
    (
        18,
        "f017b29d84aeaa098268a177cb6bc28cd2c1395ad09b703aa7680a2fe90c0729cf6de23fda82caca19efb0206ed50f40",
    ),
    (
        20,
        "347f2b78c37213dfaf5baa5a5bc9b90311625f8ce2ee16098877e6d73bb9ce8cbe9821f1f0ec72fa3f7452cda2638231",
    ),
    (
        21,
        "033fd10257eec8caa281757b11cf33970833d435400e07c3a643927a1967925fd8fe19578b1954f99049e49c9cdbb24e",
    ),
    (
        22,
        "73175376a47c517bf892474b26049fdd6b3170acd56dc024b6e974486e28199f6ff5b8aaae74492e57f42f9b301de819",
    ),
    (
        23,
        "408907dad6ae011c640b3bce67621ae14c1218ae3b559097ad17e00a34d38a65b2fcaafb78eb3402619b6381240ef856",
    ),
    (
        24,
        "5495b488dacf391289cc3e2e61d11d54af443ac85624e2bb5b897d8eb3307c87b0711ac5a32a70ab941e716120de3e03",
    ),
    (
        30,
        "56990b08c171c4a2769d92f0626bfb8f93ad28d76b77c471439c408cb46b5224281272b7a4a11261ed4ee18e45b829e0",
    ),
    (
        33,
        "19c17d7e385b9f0bb22bbe789647d1b5b643bed7b548539a657cf22a7b67700f68e4c9c915f14e7cd2a7dc48fd695ac9",
    ),
    (
        34,
        "19938e9171331b3606de8c4c062cec9a0458e3f5fa0cff8c3c9dec8520447995faef34d5120dd24a072bdfa6a220ea97",
    ),
];

/// Open (creating if needed) the SQLite database at `db_path`, run all embedded
/// migrations, and return a connection pool. Deterministic: calling it twice on
/// the same path yields the same schema. A broken existing file is quarantined
/// first (see `init_pool_recovering`); the recovery report is dropped here.
pub async fn init_pool(db_path: &Path) -> Result<SqlitePool, AppError> {
    let (pool, _recovery) = init_pool_recovering(db_path).await?;
    Ok(pool)
}

/// Open the database, self-healing a broken file: when the open or the
/// integrity check fails, move the database and its WAL and shared-memory
/// sidecars aside under a timestamped `.corrupt-*` name in the same directory,
/// then create a fresh database and migrate it. The broken files are never
/// deleted.
///
/// A failed migration or a failed pre-migration backup is deliberately *not*
/// treated as corruption (ADR 0014 D10): the original database is left in
/// place and the error is returned, so startup stops with a clear message
/// instead of starting an empty library. Returns the pool and, when a
/// quarantine happened, the from/to pair so main can report it.
pub async fn init_pool_recovering(
    db_path: &Path,
) -> Result<(SqlitePool, Option<StartupRecovery>), AppError> {
    match open_checked(db_path).await {
        Ok(pool) => Ok((pool, None)),
        Err(err @ (AppError::Migration(_) | AppError::Startup(_))) => Err(err),
        Err(err) => {
            // A missing path means an environment problem (permissions, a
            // missing parent), not a broken database; there is nothing to
            // quarantine and a retry would only repeat the failure.
            if !db_path.exists() {
                return Err(err);
            }
            eprintln!(
                "database at {} is not usable ({err}); quarantining it and starting fresh",
                db_path.display()
            );
            let recovery = quarantine_files(db_path)?;
            eprintln!(
                "quarantined broken database: {} -> {}",
                recovery.from, recovery.to
            );
            // One retry only: the broken file is gone, so a second failure is
            // a real environment error and propagates to the fatal path.
            let pool = open_checked(db_path).await?;
            Ok((pool, Some(recovery)))
        }
    }
}

/// Open the pool and verify the file before use: `PRAGMA quick_check(1)` runs
/// once right after connecting, and any result other than `ok` reads as
/// corruption. When migrations are pending on an existing database, a
/// consistent SQLite backup (WAL included) is written first. Migrations run
/// last, so a schema failure is caught too.
async fn open_checked(db_path: &Path) -> Result<SqlitePool, AppError> {
    if let Some(parent) = db_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }

    let options = SqliteConnectOptions::new()
        .filename(db_path)
        .create_if_missing(true)
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .busy_timeout(std::time::Duration::from_secs(5));

    let pool = SqlitePoolOptions::new()
        .max_connections(4)
        .connect_with(options)
        .await?;

    let integrity: String = sqlx::query_scalar("PRAGMA quick_check(1)")
        .fetch_one(&pool)
        .await?;
    if integrity != "ok" {
        return Err(AppError::InvalidInput(format!(
            "database integrity check failed: {integrity}"
        )));
    }

    if has_pending_upgrade(&pool).await? {
        let backup = backup_database(&pool, db_path).await?;
        eprintln!(
            "wrote pre-migration backup before upgrading {}: {}",
            db_path.display(),
            backup.display()
        );
    }

    run_migrations(&pool).await?;
    Ok(pool)
}

/// Whether an existing database has at least one embedded migration still to
/// apply. A database with no `_sqlx_migrations` table (fresh, or created before
/// this app used sqlx) has nothing to preserve and needs no backup.
async fn has_pending_upgrade(pool: &SqlitePool) -> Result<bool, AppError> {
    let applied: Vec<i64> = match sqlx::query_scalar("SELECT version FROM _sqlx_migrations")
        .fetch_all(pool)
        .await
    {
        Ok(versions) => versions,
        Err(sqlx::Error::Database(err)) if err.message().contains("no such table") => Vec::new(),
        Err(err) => return Err(err.into()),
    };
    if applied.is_empty() {
        return Ok(false);
    }
    Ok(MIGRATOR
        .iter()
        .map(|migration| migration.version)
        .any(|version| !applied.contains(&version)))
}

/// Write a consistent copy of the catalog before a forward-only migration.
/// `VACUUM INTO` reads through SQLite itself, so uncheckpointed WAL frames are
/// included; a plain file copy would not be. The backup is never deleted: the
/// upgrade path keeps it as the recovery point.
async fn backup_database(pool: &SqlitePool, db_path: &Path) -> Result<PathBuf, AppError> {
    let target = pre_migration_backup_target(db_path);
    let escaped = target.to_string_lossy().replace('\'', "''");
    sqlx::query(&format!("VACUUM INTO '{escaped}'"))
        .execute(pool)
        .await
        .map_err(|err| {
            AppError::Startup(format!(
                "could not write a pre-migration backup at {}: {err}",
                target.display()
            ))
        })?;
    Ok(target)
}

/// `<db filename>.pre-migration-<timestamp>.bak` beside the database, with a
/// counter if two upgrades land in the same millisecond.
fn pre_migration_backup_target(db_path: &Path) -> PathBuf {
    let parent = db_path.parent().unwrap_or_else(|| Path::new("."));
    let file_name = db_path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "exoshelf.db".to_string());
    let stamp = quarantine_stamp(chrono::Utc::now());
    for attempt in 0..1_000u32 {
        let suffix = if attempt == 0 {
            String::new()
        } else {
            format!("-{attempt}")
        };
        let candidate = parent.join(format!("{file_name}.pre-migration-{stamp}{suffix}.bak"));
        if !candidate.exists() {
            return candidate;
        }
    }
    parent.join(format!(
        "{file_name}.pre-migration-{stamp}-{}.bak",
        std::process::id()
    ))
}

async fn run_migrations(pool: &SqlitePool) -> Result<(), AppError> {
    heal_renamed_migration_checksums(pool).await?;
    MIGRATOR.run(pool).await?;
    Ok(())
}

/// Rewrite stored checksums for migration files that changed only in their
/// tracker-id comments. A stored checksum that differs in any other way is
/// left alone, so a real edit still fails closed.
async fn heal_renamed_migration_checksums(pool: &SqlitePool) -> Result<(), AppError> {
    let has_migrations_table: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = '_sqlx_migrations'",
    )
    .fetch_one(pool)
    .await?;
    if has_migrations_table == 0 {
        return Ok(());
    }
    let applied: Vec<(i64, String)> =
        sqlx::query_as("SELECT version, lower(hex(checksum)) FROM _sqlx_migrations")
            .fetch_all(pool)
            .await?;
    for migration in MIGRATOR.iter() {
        let Some(&(_, old_hex)) = RENAMED_MIGRATION_CHECKSUMS
            .iter()
            .find(|(version, _)| *version == migration.version)
        else {
            continue;
        };
        let Some((_, stored)) = applied
            .iter()
            .find(|(version, _)| *version == migration.version)
        else {
            continue;
        };
        if stored.as_str() == old_hex {
            sqlx::query("UPDATE _sqlx_migrations SET checksum = ? WHERE version = ?")
                .bind(migration.checksum.as_ref())
                .bind(migration.version)
                .execute(pool)
                .await?;
        }
    }
    Ok(())
}

/// Move the database and its sidecars aside without deleting them. The
/// database move is required for the fresh start; a sidecar that cannot move
/// is logged, not fatal, because the fresh database is created at the now-free
/// path either way.
fn quarantine_files(db_path: &Path) -> Result<StartupRecovery, AppError> {
    let target = quarantine_target(db_path);
    std::fs::rename(db_path, &target)?;
    for suffix in ["-wal", "-shm"] {
        let sidecar = append_suffix(db_path, suffix);
        if !sidecar.exists() {
            continue;
        }
        let sidecar_target = append_suffix(&target, suffix);
        if let Err(err) = std::fs::rename(&sidecar, &sidecar_target) {
            eprintln!(
                "could not move database sidecar {} aside: {err}",
                sidecar.display()
            );
        }
    }
    Ok(StartupRecovery {
        from: db_path.to_string_lossy().into_owned(),
        to: target.to_string_lossy().into_owned(),
    })
}

/// The quarantine timestamp format: human-readable UTC. Matches the reset
/// path's `quarantineStamp` in electron/main/resetData.ts; the two pinned
/// tests ("...matches the reset path format") keep the pair in step.
fn quarantine_stamp(now: chrono::DateTime<chrono::Utc>) -> String {
    now.format("%Y%m%dT%H%M%S%.3fZ").to_string()
}

/// Pick a free `<db filename>.corrupt-<timestamp>` name in the database's
/// directory. The timestamp is human-readable UTC; when that name already
/// exists (two recoveries in the same millisecond, or a Windows rename whose
/// target is present), a counter keeps the name unique.
fn quarantine_target(db_path: &Path) -> PathBuf {
    let parent = db_path.parent().unwrap_or_else(|| Path::new("."));
    let file_name = db_path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "exoshelf.db".to_string());
    let stamp = quarantine_stamp(chrono::Utc::now());
    for attempt in 0..1_000u32 {
        let candidate = if attempt == 0 {
            parent.join(format!("{file_name}.corrupt-{stamp}"))
        } else {
            parent.join(format!("{file_name}.corrupt-{stamp}-{attempt}"))
        };
        if !candidate.exists() {
            return candidate;
        }
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    parent.join(format!("{file_name}.corrupt-{stamp}-{nanos}"))
}

/// Append a SQLite sidecar suffix (`-wal`, `-shm`) to a full file name.
fn append_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path
        .file_name()
        .map(|name| name.to_os_string())
        .unwrap_or_default();
    name.push(suffix);
    path.with_file_name(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn init_pool_is_deterministic_and_idempotent() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("nested").join("exoshelf.db");

        let pool = init_pool(&db_path).await.unwrap();
        assert!(db_path.exists());

        // Re-opening the same database must succeed (migrations are idempotent).
        drop(pool);
        let pool = init_pool(&db_path).await.unwrap();
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM books")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 0);
    }

    #[tokio::test]
    async fn schema_contains_all_core_tables() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = init_pool(&tmp.path().join("t.db")).await.unwrap();

        let names: Vec<String> =
            sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
                .fetch_all(&pool)
                .await
                .unwrap();

        for expected in [
            "books",
            "collections",
            "book_collections",
            "reading_progress",
        ] {
            assert!(names.contains(&expected.to_string()), "missing {expected}");
        }
    }

    #[test]
    fn quarantine_stamp_matches_the_reset_path_format() {
        let when = chrono::DateTime::parse_from_rfc3339("2026-09-22T08:00:00.000Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        assert_eq!(quarantine_stamp(when), "20260922T080000.000Z");
    }

    #[test]
    fn quarantine_moves_the_database_and_its_sidecars_without_deleting() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("exoshelf.db");
        std::fs::write(&db_path, b"db bytes").unwrap();
        std::fs::write(tmp.path().join("exoshelf.db-wal"), b"wal bytes").unwrap();
        std::fs::write(tmp.path().join("exoshelf.db-shm"), b"shm bytes").unwrap();

        let recovery = quarantine_files(&db_path).unwrap();

        assert_eq!(recovery.from, db_path.to_string_lossy());
        let target = PathBuf::from(&recovery.to);
        let target_name = target.file_name().unwrap().to_string_lossy().into_owned();
        assert!(
            target_name.starts_with("exoshelf.db.corrupt-"),
            "name was {target_name}"
        );
        assert!(!db_path.exists(), "the broken database moves away");
        assert_eq!(std::fs::read(&target).unwrap(), b"db bytes");
        for (suffix, contents) in [("-wal", b"wal bytes"), ("-shm", b"shm bytes")] {
            assert!(
                !tmp.path().join(format!("exoshelf.db{suffix}")).exists(),
                "{suffix} sidecar moves away"
            );
            let moved = target.with_file_name(format!("{target_name}{suffix}"));
            assert_eq!(std::fs::read(&moved).unwrap(), contents);
        }
    }
}
