use crate::{models::User, operations};
use laravel::{db, prelude::*};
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
    let board=db::query!("SELECT shift_board({id},{uid}) FROM shifts WHERE id={id} AND EXISTS(SELECT 1 FROM depot_access a WHERE a.depot_id=shifts.depot_id AND a.user_id={uid})").scalar::<Value>().await?.or_abort(404)?;
    if board.is_null() {
        laravel::abort!(404)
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
