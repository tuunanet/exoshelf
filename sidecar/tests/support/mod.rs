//! Shared JSON-RPC harness for the provider-match integration tests: a temp
//! library and database, an event sink, and thin helpers over
//! `handle_request_line`.

#![allow(dead_code)]

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use exoshelf_lib::db::connection::init_pool;
use exoshelf_lib::repository::books;
use exoshelf_lib::rpc::{handle_request_line, EventEmitter, RequestLineOutcome};
use exoshelf_lib::services::library_reconciler::Reconciler;
use exoshelf_lib::services::library_watcher::{LibraryWatcher, WatcherConfig};
use exoshelf_lib::{AppState, ImportRegistry};
use serde_json::{json, Value};
use sqlx::SqlitePool;
use tempfile::TempDir;

pub const PROVIDER: &str = "hardcover";

/// Everything one test captured: `(event name, serialized payload)`.
pub type FiredEvents = Vec<(&'static str, Value)>;

pub struct Env {
    pub _tmp: TempDir,
    pub db_path: PathBuf,
    pub library: PathBuf,
    pub covers: PathBuf,
    pub pool: SqlitePool,
    pub watcher: Arc<LibraryWatcher>,
    pub emitter: EventEmitter,
    pub fired: Arc<Mutex<FiredEvents>>,
}

pub async fn setup() -> Env {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("exoshelf.db");
    let library = tmp.path().join("library");
    let covers = tmp.path().join("covers");
    std::fs::create_dir_all(&library).unwrap();
    std::fs::create_dir_all(&covers).unwrap();
    let pool = init_pool(&db_path).await.unwrap();
    let reconciler = Arc::new(Reconciler::new(
        pool.clone(),
        covers.clone(),
        vec![],
        tokio::runtime::Handle::current(),
        Box::new(|_change| {}),
    ));
    let watcher = Arc::new(
        LibraryWatcher::start(WatcherConfig {
            reconciler,
            debounce: std::time::Duration::from_millis(50),
        })
        .unwrap(),
    );
    let fired: Arc<Mutex<FiredEvents>> = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&fired);
    let emitter = EventEmitter::new(move |name: &'static str, payload: Value| {
        sink.lock().unwrap().push((name, payload));
    });
    Env {
        _tmp: tmp,
        db_path,
        library,
        covers,
        pool,
        watcher,
        fired,
        emitter,
    }
}

impl Env {
    pub fn state(&self) -> Arc<AppState> {
        Arc::new(AppState {
            db: self.pool.clone(),
            db_path: self.db_path.clone(),
            watcher: Arc::clone(&self.watcher),
            startup_recovery: None,
            sync: None,
            importing: ImportRegistry::default(),
        })
    }

    pub fn write_book(&self, name: &str, source: &Path) -> PathBuf {
        let path = self.library.join(name);
        std::fs::copy(source, &path).unwrap();
        path
    }

    pub async fn raw(&self, method: &str, params: Value, id: u64) -> Value {
        let request = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        let state = self.state();
        match handle_request_line(&state, &self.emitter, &request.to_string()).await {
            RequestLineOutcome::Response(line) => serde_json::from_str(line.trim()).unwrap(),
            RequestLineOutcome::Malformed(err) => panic!("request was rejected: {err}"),
        }
    }

    /// One request expected to succeed: its `result`.
    pub async fn call(&self, method: &str, params: Value) -> Value {
        let response = self.raw(method, params, 1).await;
        assert!(
            response.get("error").is_none(),
            "{method} failed: {response}"
        );
        response["result"].clone()
    }

    /// One request expected to fail: its JSON-RPC error object.
    pub async fn call_err(&self, method: &str, params: Value) -> Value {
        let response = self.raw(method, params, 7).await;
        assert!(
            response.get("error").is_some(),
            "{method} unexpectedly succeeded: {response}"
        );
        response["error"].clone()
    }

    pub async fn scan(&self) {
        self.call(
            "scan_library",
            json!({ "path": self.library.to_string_lossy() }),
        )
        .await;
        self.watcher
            .unwatch_all(std::slice::from_ref(&self.library));
    }

    /// The durable uid of the imported file whose path ends in `suffix`.
    pub async fn uid(&self, suffix: &str) -> String {
        books::list_books(&self.pool)
            .await
            .unwrap()
            .into_iter()
            .find(|book| book.path.ends_with(suffix))
            .expect("imported book")
            .book_uid
            .expect("durable uid")
    }

    pub async fn state_of(&self, book_uid: &str) -> Value {
        self.call(
            "get_provider_match_state",
            json!({ "bookUid": book_uid, "provider": PROVIDER }),
        )
        .await
    }

    pub async fn link(&self, book_uid: &str) -> Value {
        self.link_remote(book_uid, "777").await
    }

    pub async fn link_remote(&self, book_uid: &str, remote_id: &str) -> Value {
        self.call(
            "link_provider_book",
            json!({ "bookUid": book_uid, "provider": PROVIDER, "remoteId": remote_id }),
        )
        .await
    }

    pub async fn set_match(&self, book_uid: &str, edition_id: i64, cover: bool) -> Value {
        let mut params = json!({
            "bookUid": book_uid,
            "provider": PROVIDER,
            "editionId": edition_id,
            "facts": facts(),
        });
        if cover {
            params["coverBytes"] = json!(BASE64.encode(b"hardcover-cover-bytes"));
            params["coverMediaType"] = json!("image/png");
        }
        self.call("set_provider_match", params).await
    }

    pub fn changed_uids(&self) -> Vec<String> {
        self.fired
            .lock()
            .unwrap()
            .iter()
            .filter(|(name, _)| *name == "hardcover-changed")
            .map(|(_, payload)| payload["bookUid"].as_str().unwrap().to_string())
            .collect()
    }

    /// The unique book uids the section was notified about, without pinning how
    /// many times each mutation emitted.
    pub fn changed_uid_set(&self) -> BTreeSet<String> {
        self.changed_uids().into_iter().collect()
    }

    /// Record the verified Hardcover account the way Electron main does after
    /// a `me` read: the device-local identity every cached user book is
    /// scoped to (exoshelf-8sfi.1).
    pub async fn set_verified_account(&self, account_id: Option<i64>) {
        match account_id {
            Some(id) => {
                sqlx::query(
                    "INSERT INTO sync_meta (key, value) VALUES \
                     ('hardcover_verified_account_id', ?1) \
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                )
                .bind(id.to_string())
                .execute(&self.pool)
                .await
                .unwrap();
            }
            None => {
                sqlx::query("DELETE FROM sync_meta WHERE key = 'hardcover_verified_account_id'")
                    .execute(&self.pool)
                    .await
                    .unwrap();
            }
        }
    }
}

/// One imported EPUB linked to Hardcover — the common start of every match
/// journey.
pub async fn linked_env() -> (Env, String) {
    let env = setup().await;
    env.write_book("book.epub", &fixture("minimal.epub"));
    env.scan().await;
    let uid = env.uid(".epub").await;
    env.link(&uid).await;
    (env, uid)
}

/// The cached facts shape the adapter stores: matched edition inside
/// `edition`, the audiobook-free switch list inside `editions`.
pub fn facts() -> Value {
    json!({
        "hardcoverBookId": 777,
        "slug": "the-book",
        "title": "The Book",
        "authors": ["Ada Author"],
        "year": 1999,
        "series": null,
        "genres": ["Fiction"],
        "rating": 4.5,
        "ratingsCount": 9218,
        "edition": { "id": 11, "format": "paperback", "pages": 320,
                     "publisher": "Pub", "isbn13": "9780000000011",
                     "isbn10": null, "releaseYear": 1999 },
        "editions": [
            { "id": 11, "format": "paperback", "pages": 320, "publisher": "Pub",
              "isbn13": "9780000000011", "isbn10": null, "releaseYear": 1999 },
            { "id": 22, "format": "hardcover", "pages": 344, "publisher": "Pub",
              "isbn13": "9780000000028", "isbn10": null, "releaseYear": 1999 }
        ]
    })
}

pub fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/books")
        .join(name)
}

pub mod edition;
