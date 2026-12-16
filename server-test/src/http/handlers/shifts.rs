use crate::planning::Input;
use crate::{models::User, operations};
use laravel::{db, prelude::*};
use serde::Deserialize;
use serde_json::Value;

pub async fn index(Authenticated(user): Authenticated<User>) -> laravel::Result<Json<Value>> {
    let uid = user.id as i64;
    let data = db::query!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'date',s.service_date,'depot',d.name)
        ORDER BY s.service_date DESC,d.name),'[]') FROM shifts s JOIN depot_access a ON s.depot_id=a.depot_id
        JOIN depots d ON d.id=s.depot_id WHERE a.user_id={uid}"
    )
    .scalar::<Value>()
    .await?
    .or_abort(404)?;
    Ok(Json(data))
}
pub async fn show(Authenticated(user): Authenticated<User>, Params(id): Params<i64>) -> laravel::Result<Json<Value>> {
    let uid = user.id as i64;
    let mut board = db::query!(
        "SELECT shift_board({id},{uid}) FROM shifts s JOIN depot_access a ON a.depot_id=s.depot_id
            WHERE s.id={id} AND a.user_id={uid}"
    )
    .scalar::<Value>()
    .await?
    .or_abort(404)?;
    let input = Input::deserialize(&board)?;
    let trips = board["trips"].as_array_mut().or_abort(500)?;
    for (trip, issue) in trips.iter_mut().zip(input.conflicts()) {
        trip["conflict"] = serde_json::to_value(issue)?;
    }
    Ok(Json(board))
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
