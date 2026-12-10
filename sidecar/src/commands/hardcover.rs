//! Per-device Hardcover settings. The switch and the sign-in state live in the
//! local database (the `sync_meta` key/value table, like the sync auto-retry
//! flag), never in the shared cloud-sync folder. Tokens do not reach the
//! sidecar: Electron main owns them.

use serde::Serialize;

use crate::error::AppError;
use crate::sync::clock::{delete_meta, get_meta, set_meta};
use crate::AppState;

const META_ENABLED: &str = "hardcover_enabled";
const META_SIGNED_IN: &str = "hardcover_signed_in";
const META_USERNAME: &str = "hardcover_username";
const META_ERROR: &str = "hardcover_error";

const MAX_USERNAME_LEN: usize = 200;
const MAX_ERROR_LEN: usize = 2000;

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
}

/// One sign-in outcome written to the local database.
pub struct HardcoverSession {
    pub signed_in: bool,
    pub username: Option<String>,
    pub error: Option<String>,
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

pub async fn status(state: &AppState) -> Result<HardcoverStatus, AppError> {
    Ok(HardcoverStatus {
        enabled: get_meta(&state.db, META_ENABLED).await?.as_deref() == Some("1"),
        signed_in: get_meta(&state.db, META_SIGNED_IN).await?.as_deref() == Some("1"),
        username: get_meta(&state.db, META_USERNAME).await?,
        error: get_meta(&state.db, META_ERROR).await?,
    })
}

/// Flip the per-device switch. Turning it off keeps the sign-in and the links.
pub async fn set_enabled(state: &AppState, enabled: bool) -> Result<HardcoverStatus, AppError> {
    set_meta(&state.db, META_ENABLED, if enabled { "1" } else { "0" }).await?;
    status(state).await
}

/// Record the sign-in outcome. Signing out clears the account name and can
/// carry the reason (a revoked or unrefreshable sign-in). Provider links are
/// untouched.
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
    status(state).await
}
