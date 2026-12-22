//! Per-device Hardcover settings. The switch, the sign-in state, and the
//! account binding live in the local database (the `sync_meta` key/value
//! table, like the sync auto-retry flag), never in the shared cloud-sync
//! folder. Tokens do not reach the sidecar: Electron main owns them.
//!
//! Two identities matter (exoshelf-8sfi.1). The *verified* account is the
//! numeric id the signed-in token answered `me` with; it resets whenever the
//! identity cannot be verified (sign-out, revocation, probe failure). The
//! *binding* (`hardcover_account_id`) is the account this device's held
//! Hardcover work belongs to; it survives sign-out, so a same-account
//! reconnect is recognized and a different account's session cannot send the
//! held work. A username is display data and never decides either.
//!
//! The sync decision (exoshelf-8sfi.2) is the reader's explicit choice for
//! one verified account — future-only sync or an intentional pause. It is
//! bound to that account's id, so a different account never inherits it, and
//! it carries the consent cutoff Electron main applies to the outgoing queue.

use serde::Serialize;

use crate::error::AppError;
use crate::repository::provider_match as repo;
use crate::sync::clock::{delete_meta, get_meta, now_rfc3339, set_meta};
use crate::AppState;

const META_ENABLED: &str = "hardcover_enabled";
const META_SIGNED_IN: &str = "hardcover_signed_in";
const META_USERNAME: &str = "hardcover_username";
const META_ERROR: &str = "hardcover_error";
const META_ACCOUNT: &str = "hardcover_account_id";
const META_VERIFIED_ACCOUNT: &str = "hardcover_verified_account_id";
const META_LEGACY_PROMPT: &str = "hardcover_legacy_prompt";
const META_CHOICE_ACCOUNT: &str = "hardcover_sync_choice_account";
const META_CHOICE: &str = "hardcover_sync_choice";
const META_CHOICE_AT: &str = "hardcover_sync_choice_at";

/// The only provider with an account binding; the cached-entry table is
/// provider-generic but the account concept is the Hardcover integration's.
const ACCOUNT_PROVIDER: &str = "hardcover";

const MAX_USERNAME_LEN: usize = 200;
const MAX_ERROR_LEN: usize = 2000;

/// Why automatic writes are held, or `None` while the verified account owns
/// this device's work. The renderer renders the copy; the sidecar decides.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WriteHold {
    /// Verified account matches the binding: automatic writes may run.
    None,
    /// A different verified account is signed in; the bound account's work
    /// stays held.
    DifferentAccount,
    /// The token's identity is not verified (sign-out, revocation, failed
    /// probe), so nothing may be written.
    Unverified,
    /// The verified account is not bound to this device's held work and the
    /// one-time ownership prompt has not been answered.
    LegacyPending,
    /// The reader declined the ownership prompt; the held work stays held.
    LegacyDeclined,
    /// The verified account is unbound and there is no held work to prompt
    /// about; binding happens at sign-in, so this is transient.
    Unbound,
}

/// The reader's explicit sync decision for one verified account
/// (exoshelf-8sfi.2). Nothing is decided silently: until the reader picks,
/// automatic writes stay held exactly as the account hold leaves them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncChoice {
    /// Sync only progress and finishes queued after the consent.
    FutureOnly,
    /// Stay signed in with automatic writes off, by choice.
    Paused,
}

impl SyncChoice {
    fn as_meta(&self) -> &'static str {
        match self {
            SyncChoice::FutureOnly => "future_only",
            SyncChoice::Paused => "paused",
        }
    }

    fn from_meta(raw: Option<&str>) -> Option<Self> {
        match raw {
            Some("future_only") => Some(SyncChoice::FutureOnly),
            Some("paused") => Some(SyncChoice::Paused),
            _ => None,
        }
    }
}

/// One recorded sync decision: the verified account it belongs to, the
/// choice, and the RFC 3339 consent cutoff. The record is device-local and
/// single-slot; a decision made for a later account replaces it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncChoiceRecord {
    pub account_id: i64,
    pub choice: SyncChoice,
    pub consented_at: String,
}

/// The renderer-facing Hardcover state. `signedIn` and `username` describe the
/// last sign-in recorded on this device; Electron main only reports signed-in
/// when it also holds a token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardcoverStatus {
    pub enabled: bool,
    pub signed_in: bool,
    pub username: Option<String>,
    pub error: Option<String>,
    /// The account this device's held Hardcover work is bound to.
    pub account_id: Option<i64>,
    /// The account id the signed-in token was last verified against.
    pub verified_account_id: Option<i64>,
    pub write_hold: WriteHold,
    /// The recorded sync decision, whoever it belongs to. Callers match
    /// `account_id` against the live verified identity before trusting it.
    pub sync_choice: Option<SyncChoiceRecord>,
}

/// One sign-in outcome written to the local database.
pub struct HardcoverSession {
    pub signed_in: bool,
    pub username: Option<String>,
    pub error: Option<String>,
    /// Tri-state: `None` keeps the recorded verified account, `Some(None)`
    /// clears it (sign-out, revocation), `Some(Some(id))` records a verified
    /// identity.
    pub account_id: Option<Option<i64>>,
}

fn clean(value: Option<String>, max_len: usize, label: &str) -> Result<Option<String>, AppError> {
    match value {
        None => Ok(None),
        Some(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.chars().count() > max_len {
                return Err(AppError::InvalidInput(format!("{label} is too long")));
            }
            Ok(Some(trimmed.to_string()))
        }
    }
}

async fn meta_i64(state: &AppState, key: &str) -> Result<Option<i64>, AppError> {
    let raw = get_meta(&state.db, key).await?;
    let Some(raw) = raw else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    match trimmed.parse::<i64>() {
        Ok(id) if id > 0 => Ok(Some(id)),
        _ => Ok(None),
    }
}

async fn sync_choice_of(state: &AppState) -> Result<Option<SyncChoiceRecord>, AppError> {
    let account = meta_i64(state, META_CHOICE_ACCOUNT).await?;
    let Some(account) = account else {
        return Ok(None);
    };
    let Some(choice) = SyncChoice::from_meta(get_meta(&state.db, META_CHOICE).await?.as_deref())
    else {
        return Ok(None);
    };
    let Some(consented_at) = get_meta(&state.db, META_CHOICE_AT).await? else {
        return Ok(None);
    };
    Ok(Some(SyncChoiceRecord {
        account_id: account,
        choice,
        consented_at,
    }))
}

pub async fn status(state: &AppState) -> Result<HardcoverStatus, AppError> {
    let account = meta_i64(state, META_ACCOUNT).await?;
    let verified = meta_i64(state, META_VERIFIED_ACCOUNT).await?;
    let signed_in = get_meta(&state.db, META_SIGNED_IN).await?.as_deref() == Some("1");
    let legacy_declined =
        get_meta(&state.db, META_LEGACY_PROMPT).await?.as_deref() == Some("declined");
    let write_hold = match (account, verified) {
        (Some(bound), Some(current)) if bound == current => WriteHold::None,
        (Some(_), Some(_)) => WriteHold::DifferentAccount,
        (None, Some(_)) if legacy_declined => WriteHold::LegacyDeclined,
        (None, Some(_)) if repo::has_held_account_work(&state.db, ACCOUNT_PROVIDER).await? => {
            WriteHold::LegacyPending
        }
        (None, Some(_)) => WriteHold::Unbound,
        (_, None) => WriteHold::Unverified,
    };
    Ok(HardcoverStatus {
        enabled: get_meta(&state.db, META_ENABLED).await?.as_deref() == Some("1"),
        signed_in,
        username: get_meta(&state.db, META_USERNAME).await?,
        error: get_meta(&state.db, META_ERROR).await?,
        account_id: account,
        verified_account_id: verified,
        write_hold,
        sync_choice: sync_choice_of(state).await?,
    })
}

/// Flip the per-device switch. Turning it off keeps the sign-in, the links,
/// and the binding.
pub async fn set_enabled(state: &AppState, enabled: bool) -> Result<HardcoverStatus, AppError> {
    set_meta(&state.db, META_ENABLED, if enabled { "1" } else { "0" }).await?;
    status(state).await
}

/// Record the sign-in outcome. Signing out clears the account name and can
/// carry the reason (a revoked or unrefreshable sign-in). Provider links and
/// the account binding are untouched.
pub async fn set_session(
    state: &AppState,
    session: HardcoverSession,
) -> Result<HardcoverStatus, AppError> {
    let username = clean(session.username, MAX_USERNAME_LEN, "username")?;
    let error = clean(session.error, MAX_ERROR_LEN, "error")?;

    set_meta(
        &state.db,
        META_SIGNED_IN,
        if session.signed_in { "1" } else { "0" },
    )
    .await?;
    match username {
        Some(name) if session.signed_in => set_meta(&state.db, META_USERNAME, &name).await?,
        _ => delete_meta(&state.db, META_USERNAME).await?,
    }
    match error {
        Some(message) => set_meta(&state.db, META_ERROR, &message).await?,
        None => delete_meta(&state.db, META_ERROR).await?,
    }
    match session.account_id {
        None => {}
        Some(None) => delete_meta(&state.db, META_VERIFIED_ACCOUNT).await?,
        Some(Some(id)) if id > 0 => {
            set_meta(&state.db, META_VERIFIED_ACCOUNT, &id.to_string()).await?
        }
        Some(Some(_)) => {}
    }
    status(state).await
}

/// Bind the verified account to this device's held work. The one-time legacy
/// prompt's confirm action: the binding is set, the prompt flag goes, and the
/// held cached entries are adopted under the verified account.
pub async fn confirm_account(state: &AppState) -> Result<HardcoverStatus, AppError> {
    let verified = meta_i64(state, META_VERIFIED_ACCOUNT)
        .await?
        .ok_or_else(|| {
            AppError::InvalidInput("Hardcover sign-in is not verified yet; try again".into())
        })?;
    set_meta(&state.db, META_ACCOUNT, &verified.to_string()).await?;
    delete_meta(&state.db, META_LEGACY_PROMPT).await?;
    repo::adopt_user_books(&state.db, ACCOUNT_PROVIDER, verified).await?;
    status(state).await
}

/// Decline the one-time legacy ownership prompt: the held work stays held and
/// is never assigned or sent automatically.
pub async fn decline_account(state: &AppState) -> Result<HardcoverStatus, AppError> {
    set_meta(&state.db, META_LEGACY_PROMPT, "declined").await?;
    status(state).await
}

/// Record the reader's explicit sync decision for the verified account. The
/// consent cutoff is now: pending turns queued before it stay held forever
/// under this decision, so opting in can never drain earlier activity.
pub async fn set_sync_choice(
    state: &AppState,
    choice: SyncChoice,
) -> Result<HardcoverStatus, AppError> {
    let verified = meta_i64(state, META_VERIFIED_ACCOUNT)
        .await?
        .ok_or_else(|| {
            AppError::InvalidInput("Hardcover sign-in is not verified yet; try again".into())
        })?;
    set_meta(&state.db, META_CHOICE_ACCOUNT, &verified.to_string()).await?;
    set_meta(&state.db, META_CHOICE, choice.as_meta()).await?;
    set_meta(&state.db, META_CHOICE_AT, &now_rfc3339()).await?;
    status(state).await
}
