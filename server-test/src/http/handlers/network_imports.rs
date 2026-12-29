use crate::models::User;
use laravel::{db, prelude::*};
use serde_json::Value;

pub async fn show(
    Authenticated(user): Authenticated<User>,
    Params((depot, batch)): Params<(i64, i64)>,
) -> laravel::Result<Response> {
    let uid = user.id as i64;
    let data = db::query!(
        "SELECT i.routes FROM network_imports i JOIN live_access a ON a.depot_id=i.depot_id
         WHERE i.depot_id={depot} AND i.id={batch} AND a.user_id={uid}"
    )
    .scalar::<Value>()
    .await?
    .or_abort(404)?;
    Ok(Json(data).with_header("cache-control", "private, no-store"))
}
