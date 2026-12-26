use crate::models::User;
use laravel::{db, prelude::*};
use serde_json::Value;

pub async fn show(
    Authenticated(user): Authenticated<User>,
    Params((sid, bundle)): Params<(i64, String)>,
) -> laravel::Result<Response> {
    let uid = user.id as i64;
    let data = db::query!(
        "SELECT jsonb_build_object('total',u.total,'dataset',u.dataset,
           'parts',coalesce((SELECT jsonb_object_agg(part,encode(sha256(convert_to(payload,'UTF8')),'hex'))
              FROM geo_parts WHERE depot_id=s.depot_id AND actor={uid} AND bundle=u.bundle),jsonb_build_object()))
         FROM shifts s JOIN live_access l ON l.depot_id=s.depot_id
         LEFT JOIN geo_uploads u ON u.depot_id=s.depot_id AND u.actor={uid} AND u.bundle={bundle}
           AND (u.dataset IS NOT NULL OR u.touched>=now()-interval '24 hours')
         WHERE s.id={sid} AND l.user_id={uid} AND (l.role='admin' OR 'catalog'=ANY(l.permissions))
           AND length({bundle})=64 AND {bundle}::text !~ '[^0-9a-f]'"
    )
    .scalar::<Value>()
    .await?
    .or_abort(404)?;
    Ok(Json(data).with_header("cache-control", "private, no-store"))
}
