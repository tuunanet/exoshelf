//! Reading-sync sidecar contract (tuxbooks-qcax.6): queued-turn events,
//! compare-and-delete acknowledgement, Mark as finished, reader open/close,
//! and the explicit "Go there" write.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use exoshelf_lib::db::connection::init_pool;
use exoshelf_lib::domain::Book;
use exoshelf_lib::repository::{books, providers};
use exoshelf_lib::rpc::{handle_request_line, EventEmitter, RequestLineOutcome};
use exoshelf_lib::services::library_reconciler::Reconciler;
use exoshelf_lib::services::library_watcher::{LibraryWatcher, WatcherConfig};
use exoshelf_lib::{AppState, ImportRegistry};
use serde_json::{json, Value};
use sqlx::SqlitePool;
use tempfile::TempDir;

const PROVIDER: &str = "hardcover";

fn minimal_epub() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/books/minimal.epub")
}

type Fired = Arc<Mutex<Vec<(String, Value)>>>;

struct Env {
    _tmp: TempDir,
    db_path: PathBuf,
    library: PathBuf,
    pool: SqlitePool,
    watcher: Arc<LibraryWatcher>,
    emitter: EventEmitter,
    fired: Fired,
    importing: ImportRegistry,
}

async fn setup() -> Env {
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
    let fired: Fired = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&fired);
    let emitter = EventEmitter::new(move |name: &'static str, payload: Value| {
        sink.lock().unwrap().push((name.to_string(), payload));
    });
    Env {
        _tmp: tmp,
        db_path,
        library,
        pool,
        watcher,
        emitter,
        fired,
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

    async fn rpc(&self, method: &str, params: Value) -> Value {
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

    async fn scan(&self) {
        let path = self.library.join("book.epub");
        std::fs::copy(minimal_epub(), &path).unwrap();
        self.rpc(
            "scan_library",
            json!({ "path": self.library.to_string_lossy() }),
        )
        .await;
        self.watcher
            .unwatch_all(std::slice::from_ref(&self.library));
    }

    async fn book(&self) -> Book {
        books::list_books(&self.pool)
            .await
            .unwrap()
            .into_iter()
            .next()
            .expect("scanned book")
    }

    async fn link(&self, uid: &str) {
        self.rpc(
            "link_provider_book",
            json!({ "bookUid": uid, "provider": PROVIDER, "remoteId": "777" }),
        )
        .await;
    }

    fn events_named(&self, name: &str) -> Vec<Value> {
        self.fired
            .lock()
            .unwrap()
            .iter()
            .filter(|(fired, _)| fired == name)
            .map(|(_, payload)| payload.clone())
            .collect()
    }

    fn clear_events(&self) {
        self.fired.lock().unwrap().clear();
    }
}

async fn prepared() -> (Env, Book, String) {
    let env = setup().await;
    env.scan().await;
    let book = env.book().await;
    let uid = book.book_uid.clone().expect("durable uid");
    env.link(&uid).await;
    env.clear_events();
    (env, book, uid)
}

/// A local page-turn is announced with its link and percent, carries a
/// version token, and an ack removes only the version that was sent.
#[tokio::test(flavor = "multi_thread")]
async fn page_turn_is_announced_and_acknowledged_by_version() {
    let (env, book, uid) = prepared().await;

    env.rpc(
        "save_reading_progress",
        json!({ "bookId": book.id, "progress": { "progressPercent": 30.0 } }),
    )
    .await;

    let queued = env.events_named("provider-progress-queued");
    assert_eq!(queued.len(), 1, "one event per linked provider");
    assert_eq!(queued[0]["bookUid"], json!(uid));
    assert_eq!(queued[0]["provider"], json!(PROVIDER));
    assert_eq!(queued[0]["progressPercent"], json!(30.0));
    assert_eq!(queued[0]["finished"], json!(false));

    let pending = env
        .rpc(
            "get_pending_provider_progress",
            json!({ "bookUid": uid, "provider": PROVIDER }),
        )
        .await;
    let token = pending["queuedAt"]
        .as_str()
        .expect("version token")
        .to_string();
    assert_eq!(pending["progressPercent"], json!(30.0));

    let stale = env
        .rpc(
            "ack_provider_progress",
            json!({ "bookUid": uid, "provider": PROVIDER, "queuedAt": "2000-01-01T00:00:00.000Z" }),
        )
        .await;
    assert_eq!(
        stale,
        json!(false),
        "a stale ack leaves the new turn queued"
    );
    assert_eq!(
        providers::pending_progress(&env.pool, &uid, PROVIDER)
            .await
            .unwrap(),
        Some(30.0)
    );

    let acked = env
        .rpc(
            "ack_provider_progress",
            json!({ "bookUid": uid, "provider": PROVIDER, "queuedAt": token }),
        )
        .await;
    assert_eq!(acked, json!(true));
    assert_eq!(
        providers::pending_progress(&env.pool, &uid, PROVIDER)
            .await
            .unwrap(),
        None
    );
}

/// Mark as finished queues the last percent and announces `finished: true`,
/// which the adapter sends at once with the Read status.
#[tokio::test(flavor = "multi_thread")]
async fn mark_finished_queues_the_last_page_and_announces_it() {
    let (env, book, uid) = prepared().await;

    env.rpc("mark_book_finished", json!({ "bookId": book.id }))
        .await;

    let pending = env
        .rpc(
            "get_pending_provider_progress",
            json!({ "bookUid": uid, "provider": PROVIDER }),
        )
        .await;
    assert_eq!(pending["progressPercent"], json!(100.0));

    let queued = env.events_named("provider-progress-queued");
    assert_eq!(queued.len(), 1);
    assert_eq!(queued[0]["progressPercent"], json!(100.0));
    assert_eq!(queued[0]["finished"], json!(true));
}

/// "Go there" writes the percent and clears the saved place without queueing
/// a page-turn; it tells the library and the section about the change.
#[tokio::test(flavor = "multi_thread")]
async fn go_there_clears_the_saved_place_without_queueing() {
    let (env, book, uid) = prepared().await;
    env.rpc(
        "save_reading_progress",
        json!({
            "bookId": book.id,
            "progress": {
                "progressPercent": 20.0,
                "chapterHref": "chapter-2.xhtml",
                "cfi": "epubcfi(/6/4)",
                "pageNumber": 40,
                "locator": "{\"href\":\"chapter-2.xhtml\"}",
            },
        }),
    )
    .await;
    let queued = env
        .rpc(
            "get_pending_provider_progress",
            json!({ "bookUid": uid, "provider": PROVIDER }),
        )
        .await;
    env.rpc(
        "ack_provider_progress",
        json!({
            "bookUid": uid,
            "provider": PROVIDER,
            "queuedAt": queued["queuedAt"].as_str().unwrap(),
        }),
    )
    .await;
    env.clear_events();

    env.rpc(
        "move_to_provider_position",
        json!({ "bookUid": uid, "provider": PROVIDER, "progressPercent": 80.0 }),
    )
    .await;

    let progress = env
        .rpc("get_reading_progress", json!({ "bookId": book.id }))
        .await;
    assert_eq!(progress["progressPercent"], json!(80.0));
    assert!(
        progress["chapterHref"].is_null(),
        "the saved place is cleared"
    );
    assert!(progress["cfi"].is_null());
    assert!(progress["pageNumber"].is_null());
    assert!(progress["locator"].is_null());
    assert_eq!(
        env.book().await.progress_percent,
        Some(80.0),
        "the library row reflects the moved position"
    );
    assert_eq!(
        providers::pending_progress(&env.pool, &uid, PROVIDER)
            .await
            .unwrap(),
        None,
        "Go there must not echo back to the provider"
    );
    assert_eq!(env.events_named("library-changed").len(), 1);
    assert_eq!(env.events_named("hardcover-changed").len(), 1);

    let err = exoshelf_lib::services::providers::write_provider_position(&env.pool, &uid, 100.0)
        .await
        .unwrap_err();
    assert!(
        err.to_string().contains("cannot finish"),
        "a remote position never finishes a book locally: {err}"
    );
}

/// Reader open and close announce the durable book so main can do its
/// per-open display read and drain on close.
#[tokio::test(flavor = "multi_thread")]
async fn reader_open_and_close_announce_the_book() {
    let (env, book, uid) = prepared().await;

    env.rpc("reader_opened", json!({ "bookId": book.id })).await;
    env.rpc("reader_closed", json!({ "bookId": book.id })).await;

    assert_eq!(env.events_named("reader-opened")[0]["bookUid"], json!(uid));
    assert_eq!(env.events_named("reader-closed")[0]["bookUid"], json!(uid));
}
