//! Hardcover settings (per-device switch and sign-in state) and the
//! matched-edition storage commands (exoshelf-qcax.3).

use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::commands;
use crate::commands::hardcover::HardcoverSession;
use crate::domain::ProviderUserBookPatch;
use crate::AppState;

use super::{parse_params, BookUidArgs, EventEmitter, RpcError};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct HardcoverEnabledArgs {
    enabled: bool,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct HardcoverSessionArgs {
    signed_in: bool,
    username: Option<String>,
    error: Option<String>,
}

impl From<HardcoverSessionArgs> for HardcoverSession {
    fn from(args: HardcoverSessionArgs) -> Self {
        Self {
            signed_in: args.signed_in,
            username: args.username,
            error: args.error,
            account_id: None,
        }
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProviderMatchArgs {
    book_uid: String,
    provider: String,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetMatchArgs {
    book_uid: String,
    provider: String,
    #[serde(default)]
    edition_id: Option<i64>,
    facts: Value,
    #[serde(default)]
    cover_bytes: Option<String>,
    #[serde(default)]
    cover_media_type: Option<String>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetEditionArgs {
    book_uid: String,
    provider: String,
    edition_id: i64,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetUserBookArgs {
    book_uid: String,
    provider: String,
    #[serde(default)]
    hardcover_book_id: Option<i64>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct MovePositionArgs {
    book_uid: String,
    provider: String,
    progress_percent: f64,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AckProgressArgs {
    book_uid: String,
    provider: String,
    queued_at: String,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheCoverArgs {
    bytes: String,
    media_type: String,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClearAccountCacheArgs {
    provider: String,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncChoiceArgs {
    choice: commands::hardcover::SyncChoice,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecoveryDirtyReadsArgs {
    account_id: i64,
    #[serde(default)]
    reads: std::collections::BTreeMap<i64, Vec<i64>>,
}

/// Tri-state extraction for the user-book fields: absent keeps the stored
/// value, an explicit null clears it, a value writes it. `Option<T>` cannot
/// tell the first two apart — serde maps JSON null to `None`.
fn optional_field<T: DeserializeOwned>(
    params: &Value,
    key: &str,
) -> Result<Option<Option<T>>, RpcError> {
    match params.get(key) {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(value) => {
            let parsed = serde_json::from_value(value.clone())
                .map_err(|err| RpcError::invalid_params(err.to_string()))?;
            Ok(Some(Some(parsed)))
        }
    }
}

/// Tell the section its state changed: `{ bookUid }` on `hardcover-changed`,
/// the payload every mutating match method and the link/unlink arms emit.
pub(super) fn emit_hardcover_changed(events: &EventEmitter, book_uid: &str) {
    events.emit(
        "hardcover-changed",
        &serde_json::json!({ "bookUid": book_uid }),
    );
}

pub(super) async fn dispatch(
    state: &AppState,
    events: &EventEmitter,
    method: &str,
    params: &Value,
) -> Result<Option<Value>, RpcError> {
    match method {
        "hardcover_status" => Ok(Some(call!(commands::hardcover::status(state)))),
        "hardcover_set_enabled" => {
            let p: HardcoverEnabledArgs = parse_params(params)?;
            let result = call!(commands::hardcover::set_enabled(state, p.enabled));
            events.emit(
                "hardcover-settings-changed",
                &serde_json::json!({ "enabled": p.enabled }),
            );
            Ok(Some(result))
        }
        "hardcover_set_session" => {
            let p: HardcoverSessionArgs = parse_params(params)?;
            let mut session = HardcoverSession::from(p);
            session.account_id = optional_field::<i64>(params, "accountId")?;
            let signed_in = session.signed_in;
            let result = call!(commands::hardcover::set_session(state, session));
            events.emit(
                "hardcover-settings-changed",
                &serde_json::json!({ "signedIn": signed_in }),
            );
            Ok(Some(result))
        }
        "hardcover_confirm_account" => {
            let result = call!(commands::hardcover::confirm_account(state));
            events.emit("hardcover-settings-changed", &serde_json::json!({}));
            Ok(Some(result))
        }
        "hardcover_decline_account" => {
            let result = call!(commands::hardcover::decline_account(state));
            events.emit("hardcover-settings-changed", &serde_json::json!({}));
            Ok(Some(result))
        }
        "hardcover_set_sync_choice" => {
            let p: SyncChoiceArgs = parse_params(params)?;
            Ok(Some(call!(commands::hardcover::set_sync_choice(
                state, p.choice
            ))))
        }
        "hardcover_set_recovery_consent" => Ok(Some(call!(
            commands::hardcover::set_recovery_consent(state)
        ))),
        "hardcover_clear_recovery_consent" => Ok(Some(call!(
            commands::hardcover::clear_recovery_consent(state)
        ))),
        "hardcover_get_recovery_dirty_reads" => {
            let p: RecoveryDirtyReadsArgs = parse_params(params)?;
            Ok(Some(call!(commands::hardcover::recovery_dirty_reads(
                state,
                p.account_id
            ))))
        }
        "hardcover_set_recovery_dirty_reads" => {
            let p: RecoveryDirtyReadsArgs = parse_params(params)?;
            Ok(Some(call!(commands::hardcover::set_recovery_dirty_reads(
                state,
                p.account_id,
                p.reads
            ))))
        }
        "get_provider_match_state" => {
            let p: ProviderMatchArgs = parse_params(params)?;
            Ok(Some(call!(
                commands::provider_match::get_provider_match_state(state, p.book_uid, p.provider)
            )))
        }
        "set_provider_match" => {
            let p: SetMatchArgs = parse_params(params)?;
            let result = call!(commands::provider_match::set_provider_match(
                state,
                p.book_uid.clone(),
                p.provider,
                p.edition_id,
                p.facts,
                p.cover_bytes,
                p.cover_media_type
            ));
            emit_hardcover_changed(events, &p.book_uid);
            Ok(Some(result))
        }
        "set_provider_match_edition" => {
            let p: SetEditionArgs = parse_params(params)?;
            let result = call!(commands::provider_match::set_provider_match_edition(
                state,
                p.book_uid.clone(),
                p.provider,
                p.edition_id
            ));
            emit_hardcover_changed(events, &p.book_uid);
            Ok(Some(result))
        }
        "set_provider_match_user_book" => {
            let p: SetUserBookArgs = parse_params(params)?;
            let patch = ProviderUserBookPatch {
                rating: optional_field::<f64>(params, "rating")?,
                status: optional_field::<String>(params, "status")?,
                user_book_id: optional_field::<i64>(params, "userBookId")?,
                progress: optional_field::<f64>(params, "progress")?,
                progress_pages: optional_field::<i64>(params, "progressPages")?,
                edition_id: optional_field::<i64>(params, "editionId")?,
                removed_on_site: optional_field::<bool>(params, "removedOnSite")?,
            };
            let result = call!(commands::provider_match::set_provider_match_user_book(
                state,
                p.book_uid.clone(),
                p.provider,
                patch,
                p.hardcover_book_id
            ));
            emit_hardcover_changed(events, &p.book_uid);
            Ok(Some(result))
        }
        "hardcover_rebuild_evidence" => Ok(Some(call!(
            commands::providers::hardcover_rebuild_evidence(state)
        ))),
        "list_pending_provider_progress" => Ok(Some(call!(
            commands::providers::list_pending_provider_progress(state)
        ))),
        "get_pending_provider_progress" => {
            let p: ProviderMatchArgs = parse_params(params)?;
            Ok(Some(call!(
                commands::providers::get_pending_provider_progress(state, p.book_uid, p.provider)
            )))
        }
        "ack_provider_progress" => {
            let p: AckProgressArgs = parse_params(params)?;
            Ok(Some(call!(commands::providers::ack_provider_progress(
                state,
                p.book_uid,
                p.provider,
                p.queued_at
            ))))
        }
        "move_to_provider_position" => {
            let p: MovePositionArgs = parse_params(params)?;
            Ok(Some(call!(commands::providers::move_to_provider_position(
                state,
                events,
                p.book_uid,
                p.provider,
                p.progress_percent
            ))))
        }
        "record_provider_match_miss" => {
            let p: ProviderMatchArgs = parse_params(params)?;
            let result = call!(commands::provider_match::record_provider_match_miss(
                state,
                p.book_uid.clone(),
                p.provider
            ));
            emit_hardcover_changed(events, &p.book_uid);
            Ok(Some(result))
        }
        "cache_provider_cover" => {
            let p: CacheCoverArgs = parse_params(params)?;
            Ok(Some(call!(commands::provider_match::cache_provider_cover(
                state,
                p.bytes,
                p.media_type
            ))))
        }
        "clear_provider_match_account_cache" => {
            let p: ClearAccountCacheArgs = parse_params(params)?;
            Ok(Some(call!(
                commands::provider_match::clear_provider_match_account_cache(state, p.provider)
            )))
        }
        "count_book_pages" => {
            let p: BookUidArgs = parse_params(params)?;
            Ok(Some(call!(commands::reader::count_book_pages(
                state, p.book_uid
            ))))
        }
        _ => Ok(None),
    }
}
