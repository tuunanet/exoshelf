//! Provider match cache, miss cache, and cover/page-count commands
//! (tuxbooks-qcax.3): the JSON-RPC methods the Hardcover adapter and the
//! renderer drive. No network call anywhere.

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

const PROVIDER: &str = "hardcover";

/// Everything one test captured: `(event name, serialized payload)`.
type FiredEvents = Vec<(&'static str, Value)>;

struct Env {
    _tmp: TempDir,
    db_path: PathBuf,
    library: PathBuf,
    covers: PathBuf,
    pool: SqlitePool,
    watcher: Arc<LibraryWatcher>,
    emitter: EventEmitter,
    fired: Arc<Mutex<FiredEvents>>,
}

async fn setup() -> Env {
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
    fn state(&self) -> Arc<AppState> {
        Arc::new(AppState {
            db: self.pool.clone(),
            db_path: self.db_path.clone(),
            watcher: Arc::clone(&self.watcher),
            startup_recovery: None,
            sync: None,
            importing: ImportRegistry::default(),
        })
    }

    fn write_book(&self, name: &str, source: &Path) -> PathBuf {
        let path = self.library.join(name);
        std::fs::copy(source, &path).unwrap();
        path
    }

    async fn raw(&self, method: &str, params: Value, id: u64) -> Value {
        let request = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        let state = self.state();
        match handle_request_line(&state, &self.emitter, &request.to_string()).await {
            RequestLineOutcome::Response(line) => serde_json::from_str(line.trim()).unwrap(),
            RequestLineOutcome::Malformed(err) => panic!("request was rejected: {err}"),
        }
    }

    /// One request expected to succeed: its `result`.
    async fn call(&self, method: &str, params: Value) -> Value {
        let response = self.raw(method, params, 1).await;
        assert!(
            response.get("error").is_none(),
            "{method} failed: {response}"
        );
        response["result"].clone()
    }

    /// One request expected to fail: its JSON-RPC error object.
    async fn call_err(&self, method: &str, params: Value) -> Value {
        let response = self.raw(method, params, 7).await;
        assert!(
            response.get("error").is_some(),
            "{method} unexpectedly succeeded: {response}"
        );
        response["error"].clone()
    }

    async fn scan(&self) {
        self.call(
            "scan_library",
            json!({ "path": self.library.to_string_lossy() }),
        )
        .await;
        self.watcher
            .unwatch_all(std::slice::from_ref(&self.library));
    }

    /// The durable uid of the imported file whose path ends in `suffix`.
    async fn uid(&self, suffix: &str) -> String {
        books::list_books(&self.pool)
            .await
            .unwrap()
            .into_iter()
            .find(|book| book.path.ends_with(suffix))
            .expect("imported book")
            .book_uid
            .expect("durable uid")
    }

    async fn state_of(&self, book_uid: &str) -> Value {
        self.call(
            "get_provider_match_state",
            json!({ "bookUid": book_uid, "provider": PROVIDER }),
        )
        .await
    }

    async fn link(&self, book_uid: &str) -> Value {
        self.call(
            "link_provider_book",
            json!({ "bookUid": book_uid, "provider": PROVIDER, "remoteId": "777" }),
        )
        .await
    }

    async fn set_match(&self, book_uid: &str, edition_id: i64, cover: bool) -> Value {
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

    fn changed_uids(&self) -> Vec<String> {
        self.fired
            .lock()
            .unwrap()
            .iter()
            .filter(|(name, _)| *name == "hardcover-changed")
            .map(|(_, payload)| payload["bookUid"].as_str().unwrap().to_string())
            .collect()
    }
}

/// One imported EPUB linked to Hardcover — the common start of every match
/// journey.
async fn linked_env() -> (Env, String) {
    let env = setup().await;
    env.write_book("book.epub", &fixture("minimal.epub"));
    env.scan().await;
    let uid = env.uid(".epub").await;
    env.link(&uid).await;
    (env, uid)
}

/// The cached facts shape the adapter stores: matched edition inside
/// `edition`, the audiobook-free switch list inside `editions`.
fn facts() -> Value {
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

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/books")
        .join(name)
}

/// A match is stored beside its link, read back as the exact state the
/// section renders, and both writes notify the renderer.
#[tokio::test(flavor = "multi_thread")]
async fn matched_edition_round_trips_through_the_json_rpc_line() {
    let (env, uid) = linked_env().await;
    let stored = env.set_match(&uid, 11, true).await;
    assert_eq!(stored["match"]["editionId"], json!(11));
    assert_eq!(stored["match"]["facts"], facts());
    assert_eq!(stored["missCheckedAt"], json!(null));
    assert_eq!(stored["userBook"], json!(null));
    let cover_path = stored["match"]["coverPath"].as_str().expect("cover path");
    assert!(
        Path::new(cover_path).is_file(),
        "the downloaded cover lands in the artwork cache"
    );

    let read_back = env.state_of(&uid).await;
    assert_eq!(read_back, stored, "get returns what set stored");

    assert_eq!(
        env.changed_uids(),
        vec![uid.clone(), uid.clone()],
        "link and match both notify the section"
    );
}

/// Switching editions moves `editionId` only; an id outside the cached
/// switch list is rejected without changing anything.
#[tokio::test(flavor = "multi_thread")]
async fn switching_the_edition_keeps_the_remote_book_and_rejects_unknown_editions() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;

    let switched = env
        .call(
            "set_provider_match_edition",
            json!({ "bookUid": uid, "provider": PROVIDER, "editionId": 22 }),
        )
        .await;
    assert_eq!(switched["match"]["editionId"], json!(22));
    assert_eq!(
        switched["match"]["facts"]["hardcoverBookId"],
        json!(777),
        "the remote book id never changes with the edition"
    );

    let err = env
        .call_err(
            "set_provider_match_edition",
            json!({ "bookUid": uid, "provider": PROVIDER, "editionId": 999 }),
        )
        .await;
    assert_eq!(err["code"], json!(-32000));
    let after = env.state_of(&uid).await;
    assert_eq!(
        after["match"]["editionId"],
        json!(22),
        "a rejected switch leaves the stored match alone"
    );
}

/// A "nothing found" answer is stamped with the sidecar clock, an accepted
/// match clears it, and unlinking drops the match and records a fresh miss.
#[tokio::test(flavor = "multi_thread")]
async fn nothing_found_is_recorded_cleared_and_refreshed_by_unlink() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;

    env.call(
        "record_provider_match_miss",
        json!({ "bookUid": uid, "provider": PROVIDER }),
    )
    .await;
    let missed = env.state_of(&uid).await;
    let checked_at = missed["missCheckedAt"].as_str().expect("miss timestamp");
    assert!(
        checked_at.ends_with('Z') && checked_at.contains('T'),
        "RFC3339 sidecar clock: {checked_at}"
    );
    assert!(
        missed["match"].is_object(),
        "recording a miss does not touch the stored match"
    );

    env.set_match(&uid, 11, false).await;
    let cleared = env.state_of(&uid).await;
    assert_eq!(
        cleared["missCheckedAt"],
        json!(null),
        "an accepted match clears the miss"
    );

    let removed = env
        .call(
            "unlink_provider_book",
            json!({ "bookUid": uid, "provider": PROVIDER }),
        )
        .await;
    assert_eq!(removed, json!(true));
    let after_unlink = env.state_of(&uid).await;
    assert_eq!(after_unlink["match"], json!(null));
    let refreshed = after_unlink["missCheckedAt"]
        .as_str()
        .expect("miss timestamp");
    assert!(
        refreshed >= checked_at,
        "unlink records a miss so auto-match stays quiet"
    );
    assert_eq!(
        env.changed_uids(),
        vec![uid.clone(); 5],
        "link, set, miss, set, and unlink each notify the section"
    );
}

/// The reader's remote rating and status merge: an omitted field keeps its
/// value, an explicit null clears it.
#[tokio::test(flavor = "multi_thread")]
async fn user_book_rating_and_status_merge_into_the_match_state() {
    let (env, uid) = linked_env().await;
    env.set_match(&uid, 11, false).await;

    let first = env
        .call(
            "set_provider_match_user_book",
            json!({ "bookUid": uid, "provider": PROVIDER,
                    "rating": 4.5, "status": "reading" }),
        )
        .await;
    assert_eq!(
        first["userBook"],
        json!({ "rating": 4.5, "status": "reading" })
    );

    let cleared = env
        .call(
            "set_provider_match_user_book",
            json!({ "bookUid": uid, "provider": PROVIDER, "rating": null }),
        )
        .await;
    assert_eq!(
        cleared["userBook"],
        json!({ "rating": null, "status": "reading" }),
        "an explicit null clears the rating and keeps the status"
    );

    let moved = env
        .call(
            "set_provider_match_user_book",
            json!({ "bookUid": uid, "provider": PROVIDER, "status": "finished" }),
        )
        .await;
    assert_eq!(
        moved["userBook"],
        json!({ "rating": null, "status": "finished" })
    );
    assert_eq!(
        env.changed_uids().len(),
        5,
        "link, match, and each write notify"
    );
}

/// The startup sweep removes an orphan cover beside a stored match cover and
/// keeps the referenced one.
#[tokio::test(flavor = "multi_thread")]
async fn a_stored_match_cover_survives_the_startup_sweep() {
    let (env, uid) = linked_env().await;
    let stored = env.set_match(&uid, 11, true).await;
    let cover = stored["match"]["coverPath"]
        .as_str()
        .expect("cover path")
        .to_string();

    let orphan = env.covers.join("orphan.png");
    std::fs::write(&orphan, b"unreferenced").unwrap();

    let removed =
        exoshelf_lib::services::artwork_cache::sweep_unreferenced_covers(&env.pool, &env.covers)
            .await
            .unwrap();

    assert_eq!(removed, 1, "only the orphan goes");
    assert!(Path::new(&cover).is_file(), "the match cover survives");
    assert!(!orphan.exists());
    assert_eq!(env.state_of(&uid).await["match"]["coverPath"], json!(cover));
}

/// A candidate cover has no database reference, so the sweep removes it.
#[tokio::test(flavor = "multi_thread")]
async fn cache_provider_cover_writes_an_unreferenced_transient_file() {
    let env = setup().await;

    let result = env
        .call(
            "cache_provider_cover",
            json!({ "bytes": BASE64.encode(b"candidate-cover"), "mediaType": "image/jpeg" }),
        )
        .await;
    let path = result["path"].as_str().expect("stored path").to_string();
    assert!(Path::new(&path).is_file());

    let removed =
        exoshelf_lib::services::artwork_cache::sweep_unreferenced_covers(&env.pool, &env.covers)
            .await
            .unwrap();
    assert_eq!(removed, 1, "no row references a candidate cover");
    assert!(!Path::new(&path).exists());
}

/// The bounded count for a PDF; null for an EPUB, an unknown book, and a
/// file the parser rejects.
#[tokio::test(flavor = "multi_thread")]
async fn count_book_pages_counts_a_pdf_and_stays_null_elsewhere() {
    let env = setup().await;
    env.write_book("book.epub", &fixture("minimal.epub"));
    env.write_book("book.pdf", &fixture("minimal.pdf"));
    env.scan().await;

    let pdf_uid = env.uid("book.pdf").await;
    let counted = env
        .call("count_book_pages", json!({ "bookUid": pdf_uid }))
        .await;
    assert_eq!(
        counted,
        json!({ "pageCount": 3 }),
        "minimal.pdf has three pages (pdfinfo)"
    );

    let epub_uid = env.uid(".epub").await;
    assert_eq!(
        env.call("count_book_pages", json!({ "bookUid": epub_uid }))
            .await,
        json!(null),
        "an EPUB has no page count"
    );

    let missing = env
        .call(
            "count_book_pages",
            json!({ "bookUid": "00000000000000000000000000000000" }),
        )
        .await;
    assert_eq!(missing, json!(null), "an unknown book counts nothing");

    // Overwrite the file with bytes the parser rejects: failure is null,
    // never an error.
    std::fs::write(env.library.join("book.pdf"), b"definitely not a pdf").unwrap();
    assert_eq!(
        env.call("count_book_pages", json!({ "bookUid": pdf_uid }))
            .await,
        json!(null),
        "a file the parser rejects counts nothing"
    );
}
