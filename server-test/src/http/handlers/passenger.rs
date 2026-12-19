use crate::models::User;
use laravel::{db, prelude::*};
use serde_json::Value;

// A private preview of one source snapshot. It deliberately has no dependency on the shift board.
pub async fn show(
    Authenticated(user): Authenticated<User>,
    Params((depot, batch)): Params<(i64, i64)>,
) -> laravel::Result<Response> {
    let uid = user.id as i64;
    let data = db::query!(
        "SELECT jsonb_build_object('depot',d.name,'retrieved',i.retrieved,'routes',ARRAY(
           SELECT jsonb_build_object('code',r->>'code','stops',r->'stops','source',r->>'source',
             'schedules',ARRAY(SELECT jsonb_build_object('days',t->'days','minutes',t->'minutes')
                FROM jsonb_array_elements(r->'schedules') t))
           FROM jsonb_array_elements(i.routes) r))
         FROM network_imports i JOIN depots d ON d.id=i.depot_id JOIN live_access a ON a.depot_id=d.id
         WHERE i.depot_id={depot} AND i.id={batch} AND a.user_id={uid}"
    )
    .scalar::<Value>()
    .await?
    .or_abort(404)?;
    Ok(Json(data).with_header("cache-control", "private, no-store"))
}

pub async fn source(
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
