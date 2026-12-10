//! Hardcover settings commands (per-device switch and sign-in state).

use serde_json::Value;

use crate::commands;
use crate::AppState;

use super::{parse_params, RpcError};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct HardcoverEnabledArgs {
    enabled: bool,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct HardcoverSessionArgs {
    signed_in: bool,
    #[serde(default)]
    username: Option<String>,
    #[serde(default)]
    error: Option<String>,
}

pub(super) async fn dispatch(
    state: &AppState,
    method: &str,
    params: &Value,
) -> Result<Option<Value>, RpcError> {
    match method {
        "hardcover_status" => Ok(Some(call!(commands::hardcover::status(state)))),
        "hardcover_set_enabled" => {
            let p: HardcoverEnabledArgs = parse_params(params)?;
            Ok(Some(call!(commands::hardcover::set_enabled(
                state, p.enabled
            ))))
        }
        "hardcover_set_session" => {
            let p: HardcoverSessionArgs = parse_params(params)?;
            Ok(Some(call!(commands::hardcover::set_session(
                state,
                p.signed_in,
                p.username,
                p.error
            ))))
        }
        _ => Ok(None),
    }
}
