use crate::models::User;
use laravel::{db, prelude::*};
use serde_json::Value;

#[laravel::query]
pub struct Comparison {
    against: Option<i64>,
}

pub async fn show(
    Authenticated(user): Authenticated<User>,
    Params((sid, id)): Params<(i64, i64)>,
    Query(filter): Query<Comparison>,
) -> laravel::Result<Response> {
    let uid = user.id as i64;
    let against = filter.against;
    let data = db::query!(
        "SELECT jsonb_build_object('manifest',g.manifest,'checksum',g.checksum,
        'features',ARRAY(SELECT body FROM geo_features WHERE dataset=g.id ORDER BY key),
        'positions',ARRAY(SELECT body FROM geo_features WHERE dataset=coalesce(
            (SELECT platforms FROM geo_bindings WHERE dataset=g.id),
            (SELECT id FROM geo_sets p WHERE p.depot_id=g.depot_id AND p.kind='stops' AND p.coverage @> g.starts))
            AND g.kind IN ('routes','matrix','depots','restrictions') ORDER BY key),
        'against',old.id,'changes',ARRAY(
            SELECT jsonb_build_object('id',coalesce(a.key,b.key),'before',a.body,'after',b.body)
            FROM (SELECT * FROM geo_features WHERE dataset=old.id) a
            FULL JOIN (SELECT * FROM geo_features WHERE dataset=g.id) b USING(key)
            WHERE a.object_id IS DISTINCT FROM b.object_id ORDER BY coalesce(a.key,b.key)))
        FROM shifts s JOIN live_access l ON l.depot_id=s.depot_id
        JOIN geo_sets g ON g.depot_id=s.depot_id AND g.id={id}
        LEFT JOIN geo_sets old ON old.depot_id=g.depot_id AND old.kind=g.kind
            AND CASE WHEN {against}::bigint IS NULL THEN old.coverage @> s.service_date ELSE old.id={against} END
        WHERE s.id={sid} AND l.user_id={uid} AND (l.role='admin' OR 'catalog'=ANY(l.permissions))
            AND ({against}::bigint IS NULL OR old.id IS NOT NULL)"
    )
    .scalar::<Value>()
    .await?
    .or_abort(404)?;
    Ok(Json(data).with_header("cache-control", "private, no-store"))
}
