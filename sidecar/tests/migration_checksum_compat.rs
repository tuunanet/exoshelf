//! Upgrade compatibility for migration comments renamed with the tracker-id
//! change (#542): existing catalogs carry the old file checksums and must heal
//! before SQLx compares them, while unrelated checksum edits still fail closed.

use std::fs;
use std::path::Path;

use exoshelf_lib::db::connection::{init_pool, init_pool_recovering};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

const OLD_RENAMED_CHECKSUMS: &[(i64, &str)] = &[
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
];

const OLD_0034_CHECKSUM: &str =
    "19938e9171331b3606de8c4c062cec9a0458e3f5fa0cff8c3c9dec8520447995faef34d5120dd24a072bdfa6a220ea97";

fn hex_bytes(hex: &str) -> Vec<u8> {
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
        .collect()
}

/// A copy of the migration set up to and including `max_version`, so a test
/// can build the schema an earlier release shipped.
async fn migrator_through(dir: &Path, max_version: u64) -> sqlx::migrate::Migrator {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
    let target = dir.join(format!("migrations-{max_version}"));
    fs::create_dir_all(&target).unwrap();
    for entry in fs::read_dir(&source).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(version) = name
            .split('_')
            .next()
            .and_then(|digits| digits.parse::<u64>().ok())
        else {
            continue;
        };
        if version <= max_version {
            fs::copy(entry.path(), target.join(&name)).unwrap();
        }
    }
    sqlx::migrate::Migrator::new(target).await.unwrap()
}

#[tokio::test]
async fn pre_rename_catalog_heals_checksums_and_applies_0034() -> anyhow::Result<()> {
    let tmp = tempfile::tempdir()?;
    let db_path = tmp.path().join("exoshelf.db");
    let fixture = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(&db_path)
                .create_if_missing(true),
        )
        .await?;
    migrator_through(tmp.path(), 33).await.run(&fixture).await?;
    for (version, old_hex) in OLD_RENAMED_CHECKSUMS {
        let changed = sqlx::query("UPDATE _sqlx_migrations SET checksum = ? WHERE version = ?")
            .bind(hex_bytes(old_hex))
            .bind(version)
            .execute(&fixture)
            .await?
            .rows_affected();
        assert_eq!(changed, 1, "version {version} must be applied");
    }
    fixture.close().await;

    let (pool, recovery) = init_pool_recovering(&db_path).await?;
    assert!(recovery.is_none());
    let versions: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations")
        .fetch_one(&pool)
        .await?;
    assert_eq!(versions, 34);
    drop(pool);

    let backups = fs::read_dir(tmp.path())?
        .filter_map(|entry| entry.ok())
        .filter(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with("exoshelf.db.pre-migration-")
        })
        .count();
    assert_eq!(backups, 1, "the pending 0034 upgrade takes a backup first");

    let (pool, recovery) = init_pool_recovering(&db_path).await?;
    assert!(recovery.is_none(), "the healed catalog reopens cleanly");
    drop(pool);
    Ok(())
}

#[tokio::test]
async fn pre_rename_0034_checksum_heals_on_an_already_upgraded_catalog() -> anyhow::Result<()> {
    let tmp = tempfile::tempdir()?;
    let db_path = tmp.path().join("exoshelf.db");
    let pool = init_pool(&db_path).await?;
    sqlx::query("UPDATE _sqlx_migrations SET checksum = ? WHERE version = 34")
        .bind(hex_bytes(OLD_0034_CHECKSUM))
        .execute(&pool)
        .await?;
    drop(pool);

    let pool = init_pool(&db_path).await?;
    let stored: String =
        sqlx::query_scalar("SELECT lower(hex(checksum)) FROM _sqlx_migrations WHERE version = 34")
            .fetch_one(&pool)
            .await?;
    assert_ne!(
        stored, OLD_0034_CHECKSUM,
        "0034's stored checksum moves to the embedded hash"
    );
    drop(pool);
    let pool = init_pool(&db_path).await?;
    drop(pool);
    Ok(())
}

#[tokio::test]
async fn unrelated_checksum_change_still_fails_closed() -> anyhow::Result<()> {
    let tmp = tempfile::tempdir()?;
    let db_path = tmp.path().join("exoshelf.db");
    let pool = init_pool(&db_path).await?;
    sqlx::query("UPDATE _sqlx_migrations SET checksum = ? WHERE version = 11")
        .bind(vec![0u8; 48])
        .execute(&pool)
        .await?;
    drop(pool);

    let error = match init_pool_recovering(&db_path).await {
        Ok(_) => panic!("a real checksum edit must still be rejected"),
        Err(error) => error,
    };
    assert!(
        error.to_string().contains("migration 11"),
        "unexpected error: {error}"
    );
    assert!(db_path.exists(), "the failed catalog is left in place");
    for entry in fs::read_dir(tmp.path())? {
        let name = entry?.file_name().to_string_lossy().into_owned();
        assert!(
            !name.contains(".corrupt-"),
            "a migration mismatch must not quarantine: {name}"
        );
    }
    Ok(())
}
