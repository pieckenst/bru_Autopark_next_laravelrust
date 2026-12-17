use crate::planning::Input;
use crate::{models::User, operations};
use laravel::{db, prelude::*};
use serde::Deserialize;
use serde_json::Value;

pub async fn index(Authenticated(user): Authenticated<User>) -> laravel::Result<Response> {
    let uid = user.id as i64;
    let data = db::query!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'date',s.service_date,'depot',d.name)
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
        "SELECT shift_board({id},{uid}) || CASE WHEN {calculation}::bigint IS NULL THEN jsonb_build_object()
            ELSE jsonb_build_object('calculation',(SELECT to_jsonb(c)-'snapshot' FROM calculations c
                WHERE c.id={calculation} AND c.shift_id=s.id)) END || jsonb_build_object(
            'office',office_data({id},{uid}) || registers({id},{uid}) || hr_records({id},{uid}) || economics({id},{uid}),
            'history',ARRAY(SELECT to_jsonb(e) FROM (
                SELECT o.id,o.action,o.created_at,u.name,o.payload,o.result FROM operations o JOIN users u ON u.id=o.actor
                WHERE o.shift_id=s.id AND o.action<>'office' AND 'audit'=ANY(a.permissions)
                ORDER BY o.id DESC LIMIT 100
            ) e))
            FROM shifts s JOIN live_access a ON a.depot_id=s.depot_id
            WHERE s.id={id} AND a.user_id={uid}"
    )
    .scalar::<Value>()
    .await?
    .or_abort(404)?;
    if calculation.is_some() && board["calculation"].is_null() {
        laravel::abort!(404)
    }
    board["drivers"] = board["office"]["drivers"].clone();
    if !board["trips"].is_array() {
        board["trips"] = serde_json::json!([]);
    }
    let input = Input::deserialize(&board)?;
    for (trip, issue) in board["trips"]
        .as_array_mut()
        .into_iter()
        .flatten()
        .zip(input.conflicts())
    {
        trip["conflict"] = serde_json::to_value(issue)?;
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
    if !allowed("hr")
        && !allowed("control")
        && let Some(alternatives) = board["calculation"].get_mut("alternatives")
    {
        // Saved proposal rows can describe several crews in a single reason.
        for method in ["baseline", "greedy", "best"] {
            if let Some(rows) = alternatives
                .get_mut(method)
                .and_then(|plan| plan["rows"].as_array_mut())
            {
                for row in rows {
                    if let Some(reason) = row["reason"].as_str() {
                        row["reason"] = reason.replace("нет предсменного допуска", "экипаж недоступен").into();
                    }
                }
            }
        }
    }
    if !money && let Some(history) = board["history"].as_array_mut() {
        for entry in history {
            entry["payload"] = Value::Null;
            entry["result"] = Value::Null;
        }
    }
    if !sales {
        board["tickets"] = serde_json::json!([]);
        for t in board["trips"].as_array_mut().into_iter().flatten() {
            t["required"] = t["demand"].clone();
            t["revenue"] = 0.into();
            t["sold"] = 0.into();
            t["refunds"] = 0.into();
        }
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
