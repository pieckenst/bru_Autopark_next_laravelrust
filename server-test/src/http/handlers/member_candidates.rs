use crate::models::User;
use laravel::{db, prelude::*};
use serde_json::Value;

// A directory for one ordered pair of parks, never a global account lookup.
pub async fn index(
    Authenticated(actor): Authenticated<User>,
    Params((destination, source)): Params<(i64, i64)>,
) -> laravel::Result<Response> {
    let uid = actor.id as i64;
    let data = db::query!(
        "SELECT coalesce((SELECT jsonb_agg(jsonb_build_object(
            'id',u.id,'name',u.name,'email',u.email,'role',m.role,'enabled',m.enabled,
            'active',current_access.user_id IS NOT NULL) ORDER BY lower(u.name),u.id)
          FROM live_access a JOIN users u ON u.id=a.user_id
          LEFT JOIN depot_access m ON m.user_id=u.id AND m.depot_id={destination}
          LEFT JOIN live_access current_access ON current_access.user_id=m.user_id
            AND current_access.depot_id=m.depot_id
          WHERE a.depot_id={source} AND a.user_id<>{uid}), '[]'::jsonb)
        WHERE (SELECT count(*) FROM live_access WHERE user_id={uid} AND role='admin'
          AND depot_id IN ({destination},{source}))=2"
    )
    .scalar::<Value>()
    .await?
    .or_abort(404)?;
    Ok(Json(data).with_header("cache-control", "private, no-store"))
}
