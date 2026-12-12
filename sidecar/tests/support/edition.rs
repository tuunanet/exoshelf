//! Shared harness for the edition-link integration tests: a temp library and
//! database, a no-op event sink, and JSON-RPC helpers over the edition,
//! progress, annotation, and provider methods.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use exoshelf_lib::db::connection::init_pool;
use exoshelf_lib::domain::Book;
use exoshelf_lib::repository::books;
use exoshelf_lib::rpc::{handle_request_line, EventEmitter, RequestLineOutcome};
use exoshelf_lib::services::library_reconciler::Reconciler;
use exoshelf_lib::services::library_watcher::{LibraryWatcher, WatcherConfig};
use exoshelf_lib::{AppState, ImportRegistry};
use serde_json::{json, Value};
use sqlx::SqlitePool;
use tempfile::TempDir;

pub const PROVIDER: &str = "fake";

pub fn minimal_epub() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/books/minimal.epub")
}

pub fn navigation_epub() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/epub/core/epub3/navigation.epub")
}

pub struct Env {
    pub _tmp: TempDir,
    pub db_path: PathBuf,
    pub library: PathBuf,
    pub pool: SqlitePool,
    pub watcher: Arc<LibraryWatcher>,
    pub emitter: EventEmitter,
    pub importing: ImportRegistry,
}

pub async fn setup() -> Env {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("exoshelf.db");
    let library = tmp.path().join("library");
    std::fs::create_dir_all(&library).unwrap();
    let pool = init_pool(&db_path).await.unwrap();
    let reconciler = Arc::new(Reconciler::new(
        pool.clone(),
        tmp.path().join("covers"),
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
    let emitter = EventEmitter::new(|_name: &'static str, _payload: Value| {});
    Env {
        _tmp: tmp,
        db_path,
        library,
        pool,
        watcher,
        emitter,
        importing: ImportRegistry::default(),
    }
}

impl Env {
    fn state(&self) -> Arc<AppState> {
        Arc::new(AppState {
            db: self.pool.clone(),
            db_path: self.db_path.clone(),
            watcher: Arc::clone(&self.watcher),
            startup_recovery: None,
            sync: None,
            importing: self.importing.clone(),
        })
    }

    pub fn write_book(&self, name: &str, source: &Path) -> PathBuf {
        let path = self.library.join(name);
        std::fs::copy(source, &path).unwrap();
        path
    }

    pub async fn rpc(&self, method: &str, params: Value) -> Value {
        let request = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": method,
            "params": params,
        });
        let state = self.state();
        match handle_request_line(&state, &self.emitter, &request.to_string()).await {
            RequestLineOutcome::Response(line) => {
                let response: Value = serde_json::from_str(line.trim()).unwrap();
                assert!(
                    response.get("error").is_none(),
                    "{method} failed: {response}"
                );
                response["result"].clone()
            }
            RequestLineOutcome::Malformed(err) => panic!("request was rejected: {err}"),
        }
    }

    pub async fn rpc_error(&self, method: &str, params: Value) -> String {
        let request = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": method,
            "params": params,
        });
        let state = self.state();
        match handle_request_line(&state, &self.emitter, &request.to_string()).await {
            RequestLineOutcome::Response(line) => {
                let response: Value = serde_json::from_str(line.trim()).unwrap();
                let message = response["error"]["message"]
                    .as_str()
                    .unwrap_or_else(|| panic!("{method} unexpectedly succeeded: {response}"));
                message.to_string()
            }
            RequestLineOutcome::Malformed(err) => panic!("request was rejected: {err}"),
        }
    }

    pub async fn scan(&self) {
        self.rpc(
            "scan_library",
            json!({ "path": self.library.to_string_lossy() }),
        )
        .await;
        self.watcher
            .unwatch_all(std::slice::from_ref(&self.library));
    }

    pub async fn books(&self) -> Vec<Book> {
        books::list_books(&self.pool).await.unwrap()
    }

    pub async fn history(&self) -> Vec<Value> {
        self.rpc("list_reading_history", json!({}))
            .await
            .as_array()
            .cloned()
            .unwrap_or_default()
    }

    pub async fn save_progress(&self, book_id: i64, percent: f64) {
        self.rpc(
            "save_reading_progress",
            json!({
                "bookId": book_id,
                "progress": {
                    "chapterHref": "chapter1.xhtml",
                    "cfi": "epubcfi(/6/4!/4/2,/1:0,/1:20)",
                    "characterOffset": 120,
                    "pageNumber": 7,
                    "scrollOffset": 42.5,
                    "progressPercent": percent,
                    "locator": r#"{"href":"chapter1.xhtml"}"#,
                    "progression": 0.425,
                    "locations": r#"{"progression":0.425}"#,
                    "engine": "readium",
                    "schemaVersion": 2,
                },
            }),
        )
        .await;
    }

    pub async fn annotate(&self, book_id: i64, cfi: &str) {
        self.rpc(
            "create_annotation",
            json!({
                "bookId": book_id,
                "annotation": {
                    "kind": "highlight",
                    "cfi": cfi,
                    "chapterHref": "chapter1.xhtml",
                    "text": "a passage",
                    "color": "yellow",
                },
            }),
        )
        .await;
    }

    pub async fn link_provider(&self, book_uid: &str, remote_id: &str) {
        self.rpc(
            "link_provider_book",
            json!({
                "bookUid": book_uid,
                "provider": PROVIDER,
                "remoteId": remote_id,
            }),
        )
        .await;
    }

    pub async fn set_provider_status(&self, book_uid: &str, status: &str) {
        self.rpc(
            "apply_provider_reading_update",
            json!({
                "bookUid": book_uid,
                "provider": PROVIDER,
                "status": status,
            }),
        )
        .await;
    }

    pub async fn provider_links(&self, book_uid: &str) -> Vec<Value> {
        self.rpc("list_provider_links", json!({ "bookUid": book_uid }))
            .await
            .as_array()
            .cloned()
            .unwrap_or_default()
    }

    pub async fn progress(&self, book_id: i64) -> Option<Value> {
        let value = self
            .rpc("get_reading_progress", json!({ "bookId": book_id }))
            .await;
        if value.is_null() {
            None
        } else {
            Some(value)
        }
    }

    pub async fn annotation_count(&self, book_id: i64) -> usize {
        self.rpc("list_annotations", json!({ "bookId": book_id }))
            .await
            .as_array()
            .map(Vec::len)
            .unwrap_or_default()
    }
}

pub fn find_by_path(books: &[Book], path: &Path) -> Book {
    books
        .iter()
        .find(|book| book.path == path.to_string_lossy())
        .cloned()
        .unwrap_or_else(|| panic!("book at {} was imported", path.display()))
}
