use crate::planning::{Alternatives, Input};
use crate::{models::User, operations};
use laravel::{db, prelude::*};
use serde::Deserialize;
use serde_json::Value;

pub async fn index(Authenticated(user): Authenticated<User>) -> laravel::Result<Response> {
    let uid = user.id as i64;
    let data = db::query!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'date',s.service_date,
        'depot',d.name,'depot_id',d.id,'role',a.role)
        ORDER BY s.service_date DESC,d.name),'[]') FROM shifts s JOIN live_access a ON s.depot_id=a.depot_id
        JOIN depots d ON d.id=s.depot_id WHERE a.user_id={uid}"
    )
    .scalar::<Value>()
    .await?
    .or_abort(404)?;
    Ok(Json(data).with_header("cache-control", "private, no-store"))
}
pub async fn show(Authenticated(user): Authenticated<User>, Params(id): Params<i64>) -> laravel::Result<Response> {
    board(user.id as i64, id, None).await
}

pub async fn proposal(
    Authenticated(user): Authenticated<User>,
    Params((id, calculation)): Params<(i64, i64)>,
) -> laravel::Result<Response> {
    board(user.id as i64, id, Some(calculation)).await
}

#[laravel::query]
pub struct Comparison {
    against: Option<i64>,
}

pub async fn dataset(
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

#[laravel::query]
pub struct TimetableFilter {
    line: Option<i64>,
}

pub async fn timetable(
    Authenticated(user): Authenticated<User>,
    Params((id, first, last)): Params<(i64, String, String)>,
    Query(filter): Query<TimetableFilter>,
) -> laravel::Result<Response> {
    let data = operations::timetable::preview(user.id as i64, id, &first, &last, filter.line).await?;
    Ok(Json(data).with_header("cache-control", "private, no-store"))
}

pub async fn vehicle(
    Authenticated(user): Authenticated<User>,
    Params((id, bus)): Params<(i64, i64)>,
) -> laravel::Result<Response> {
    let uid = user.id as i64;
    let data =
        db::query!("SELECT data FROM (SELECT vehicle_record({id},{uid},{bus}) AS data) q WHERE data IS NOT NULL")
            .scalar::<Value>()
            .await?
            .or_abort(404)?;
    Ok(Json(data).with_header("cache-control", "private, no-store"))
}

pub async fn history(
    Authenticated(user): Authenticated<User>,
    Params((id, employee)): Params<(i64, i64)>,
) -> laravel::Result<Response> {
    let uid = user.id as i64;
    let data = db::query!(
        "SELECT to_jsonb(ARRAY(
          SELECT to_jsonb(h)||jsonb_build_object('author',u.name)
          FROM personnel_events h JOIN users u ON h.actor=u.id
          WHERE h.depot_id=s.depot_id AND h.employee_id={employee} ORDER BY h.id DESC))
        FROM shifts s JOIN live_access a ON a.depot_id=s.depot_id
        JOIN employees e ON e.id={employee} AND e.depot_id=s.depot_id
        WHERE s.id={id} AND a.user_id={uid} AND 'hr'=ANY(a.permissions)"
    )
    .scalar::<Value>()
    .await?
    .or_abort(404)?;
    Ok(Json(data).with_header("cache-control", "private, no-store"))
}

async fn board(uid: i64, id: i64, calculation: Option<i64>) -> laravel::Result<Response> {
    let mut board = db::query!(
        "SELECT shift_board({id},{uid}) || jsonb_build_object(
            'depot_id',s.depot_id,'calculation',calc.proposal,'calculation_projection',calc.projection,
            'datasets',CASE WHEN 'catalog'=ANY(a.permissions) OR a.role='admin' THEN geo_catalog(s.depot_id) ELSE '[]'::jsonb END,
            'stops',geo_stops(s.depot_id,s.service_date),
            'plan_sources',(SELECT jsonb_object_agg(p.version,g.sources) FROM plans p
                JOIN geo_plan_sources g ON g.plan_id=p.id WHERE p.shift_id=s.id),
            'cancelled_by_calculation',CASE WHEN EXISTS(
                SELECT FROM trip_events e WHERE e.shift_id=s.id AND e.kind='cancel'
            ) THEN (SELECT jsonb_object_agg(c.id,ARRAY(
                SELECT t.id FROM jsonb_to_recordset(c.snapshot->'trips') t(id bigint,cancelled integer)
                WHERE t.cancelled IS NOT NULL
            )) FROM calculations c WHERE c.shift_id=s.id AND (
                c.id=calc.id OR EXISTS(SELECT FROM plans p WHERE p.shift_id=s.id AND p.calculation_id=c.id)
            )) END,
            'dispatch_requirements',CASE WHEN 'dispatcher'=ANY(a.permissions) AND NOT (a.permissions && ARRAY['cashier','finance'])
                THEN (SELECT jsonb_object_agg(t.id,t.required) FROM trip_status t WHERE t.shift_id=s.id AND t.required<>t.demand) END,
            'mogilev_populated',EXISTS(SELECT FROM security_events WHERE depot_id=s.depot_id AND action='populate_mogilev'),
            'timetable',timetable_register(s.depot_id),
            'cards',ARRAY(SELECT details FROM vehicle_cards WHERE depot_id=s.depot_id
                AND a.permissions && ARRAY['catalog','mechanic','dispatcher','finance'] ORDER BY bus_id),
            'network',network_register(s.depot_id),
            'ledger',ledger_register(s.id,{uid}),
            'shared_accounts',ARRAY(SELECT x.user_id FROM depot_access x
                WHERE x.depot_id=s.depot_id AND a.role='admin' AND EXISTS(
                    SELECT 1 FROM depot_access other WHERE other.user_id=x.user_id AND other.depot_id<>s.depot_id)),
            'office',office_data({id},{uid}) || registers({id},{uid}) || hr_records({id},{uid}) || economics({id},{uid}),
            'history',ARRAY(SELECT to_jsonb(e) FROM (
                SELECT o.id,o.action,o.created_at,u.name,
                    CASE WHEN o.action='network' AND o.payload->'change'->>'action'='import'
                        THEN jsonb_build_object('type',o.action,'change',((o.payload->'change')-'routes'::text)
                               ||jsonb_build_object('directions',jsonb_array_length(o.payload->'change'->'routes')))
                        ELSE o.payload END AS payload,o.result FROM operations o JOIN users u ON u.id=o.actor
                WHERE o.shift_id=s.id AND o.action<>'office' AND 'audit'=ANY(a.permissions)
                ORDER BY o.id DESC LIMIT 100
            ) e))
            FROM shifts s JOIN live_access a ON a.depot_id=s.depot_id
            LEFT JOIN LATERAL (SELECT c.id,(to_jsonb(c)-'snapshot') || jsonb_build_object(
                'sources',c.snapshot->'sources','legacy_matrix', NOT jsonb_exists(c.snapshot,'sources')
                    OR NOT jsonb_exists(c.snapshot,'verified_only')) AS proposal,
                planning_projection(c.snapshot,a.permissions,a.employee_id) AS projection
                FROM calculations c WHERE c.shift_id=s.id AND ({calculation}::bigint IS NULL OR c.id={calculation})
                ORDER BY c.id DESC LIMIT 1) calc ON true
            WHERE s.id={id} AND a.user_id={uid}"
    )
    .scalar::<Value>()
    .await?
    .or_abort(404)?;
    if calculation.is_some() && board["calculation"].is_null() {
        laravel::abort!(404)
    }
    let shared = board.as_object_mut().and_then(|b| b.remove("shared_accounts"));
    if let Some(ids) = shared.as_ref().and_then(Value::as_array)
        && let Some(users) = board["office"]["users"].as_array_mut()
    {
        for account in users.iter_mut().filter(|u| ids.contains(&u["id"])) {
            account["shared"] = Value::Bool(true);
            account["sessions"] = Value::Null;
            account["last_login"] = Value::Null;
        }
    }
    let saved_projection = board.as_object_mut().and_then(|b| b.remove("calculation_projection"));
    let dispatch_requirements = board.as_object_mut().and_then(|b| b.remove("dispatch_requirements"));
    board["drivers"] = board["office"]["drivers"].clone();
    if !board["trips"].is_array() {
        board["trips"] = serde_json::json!([]);
    }
    let mut input = Input::deserialize(&board)?;
    // Dispatch must still flag assignments that cannot operate, without disclosing sales thresholds.
    let conflicts = if let Some(requirements) = dispatch_requirements.as_ref().and_then(Value::as_object) {
        let public: Vec<_> = input
            .conflicts()
            .into_iter()
            .map(|issue| issue.map(str::to_owned))
            .collect();
        for trip in &mut input.trips {
            if let Some(required) = requirements.get(&trip.id.to_string()).and_then(Value::as_i64) {
                trip.required = required;
            }
        }
        input
            .conflicts()
            .into_iter()
            .zip(public)
            .map(|(actual, public)| {
                actual.map(|issue| {
                    if public.as_deref() == Some(issue) {
                        issue
                    } else {
                        "нужна проверка назначения"
                    }
                })
            })
            .collect()
    } else {
        input.conflicts()
    };
    for (trip, conflict) in board["trips"].as_array_mut().into_iter().flatten().zip(conflicts) {
        trip["conflict"] = serde_json::to_value(conflict)?;
    }
    let allowed = |permission: &str| {
        board["office"]["permissions"]
            .as_array()
            .is_some_and(|v| v.iter().any(|p| p == permission))
    };
    let money = allowed("finance");
    let sales = allowed("cashier") || money;
    let stock = allowed("stock") || allowed("mechanic") || money;
    let fuel = allowed("dispatcher") || money;
    let hr = allowed("hr");
    if (!sales || (!hr && !allowed("control")))
        && let Some(alternatives) = board.get_mut("calculation").and_then(|c| c.get_mut("alternatives"))
    {
        let mut choices: Alternatives = serde_json::from_value(alternatives.clone())?;
        let snapshot = saved_projection.and_then(|data| serde_json::from_value::<Input>(data).ok());
        for plan in [&mut choices.baseline, &mut choices.greedy, &mut choices.best]
            .into_iter()
            .flatten()
        {
            if let Some(input) = &snapshot {
                input.project_reasons(plan, choices.allow_reserve);
            } else {
                for row in &mut plan.rows {
                    row.reason = "Подробности недоступны".into();
                }
            }
        }
        *alternatives = serde_json::to_value(choices)?;
    }
    if !money && let Some(history) = board["history"].as_array_mut() {
        for entry in history {
            entry["payload"] = Value::Null;
            entry["result"] = Value::Null;
        }
    }
    if !hr {
        for crew in board["crews"].as_array_mut().into_iter().flatten() {
            crew["license_until"] = Value::Null;
        }
    }
    if !sales {
        board["tickets"] = serde_json::json!([]);
    }
    if !stock {
        for k in ["parts", "balances", "orders"] {
            board[k] = serde_json::json!([]);
        }
    }
    if !fuel {
        board["fuel"] = serde_json::json!([]);
    }
    if !money
        && !board["office"]["permissions"]
            .as_array()
            .is_some_and(|v| v.iter().any(|p| p == "hr"))
    {
        for p in board["office"]["positions"].as_array_mut().into_iter().flatten() {
            p["hourly"] = Value::Null;
        }
    }
    Ok(Json(board).with_header("cache-control", "private, no-store"))
}

#[laravel::input]
#[validate(authenticated)]
pub struct Operation {
    #[validate(required, max_length(100))]
    key: String,
    #[validate(min_value(1))]
    revision: i64,
    command: Value,
}
pub async fn store(
    Authenticated(user): Authenticated<User>,
    Params(id): Params<i64>,
    Valid(body): Valid<Operation>,
) -> laravel::Result<Json<Value>> {
    let Ok(command) = serde_json::from_value::<operations::Command>(body.command) else {
        laravel::abort!(422, "Проверь вид операции и поля команды")
    };
    Ok(Json(
        operations::apply(user.id as i64, id, body.revision, &body.key, command).await?,
    ))
}
