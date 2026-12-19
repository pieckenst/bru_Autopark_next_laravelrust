use crate::{models::User, operations::depots};
use laravel::prelude::*;
use serde_json::{Value, json};

#[laravel::input]
#[validate(authenticated)]
pub struct CreateDepot {
    source: i64,
    #[validate(required, max_length(120))]
    name: String,
    preset: String,
}

pub async fn store(
    Authenticated(actor): Authenticated<User>,
    Valid(form): Valid<CreateDepot>,
) -> laravel::Result<Json<Value>> {
    let id = depots::create(actor.id as i64, form.source, &form.name, &form.preset).await?;
    Ok(Json(json!({"id":id})))
}

#[laravel::input]
#[validate(authenticated)]
pub struct Membership {
    source: i64,
    target: i64,
    role: String,
}

pub async fn grant(
    Authenticated(actor): Authenticated<User>,
    Params(destination): Params<i64>,
    Valid(form): Valid<Membership>,
) -> laravel::Result<Json<Value>> {
    depots::grant(actor.id as i64, form.source, destination, form.target, &form.role).await?;
    Ok(Json(json!({"id":form.target})))
}
