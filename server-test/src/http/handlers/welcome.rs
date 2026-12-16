use crate::models::User;
use laravel::auth::Auth;
use laravel::hash::Password;
use laravel::inertia::{self, Inertia, Page, props};
use laravel::prelude::*;
use laravel::rate_limit::{self, Limit};
use laravel::validation::ValidRequest;

#[laravel::auth::page(login)]
pub async fn show(auth: Auth<User>) -> laravel::Result<Page> {
    let user = auth.user().await?.map(|u| u.name.clone());
    Ok(inertia::render("Welcome", props! { user => user }))
}

#[laravel::input]
#[validate(anyone)]
pub struct Login {
    #[transform(lowercase)]
    #[validate(required, email)]
    email: String,
    #[validate(required)]
    password: Password,
}

pub async fn store(auth: Auth<User>, login: ValidRequest<Login>) -> laravel::Result<Redirect> {
    let key = format!("login:{}|{}", login.email, login.request().ip());
    let limit = Limit::per_minute(5);
    rate_limit::check(&key, limit).await??;
    if let Err(e) = auth.attempt(&login.email, &login.password).await {
        rate_limit::hit(&key, limit).await?;
        return Err(e);
    }
    rate_limit::clear(&key).await?;
    Ok(Redirect::to("/"))
}
pub async fn destroy(auth: Auth<User>, inertia: Inertia) -> laravel::Result<Redirect> {
    auth.logout().await?;
    inertia.clear_history();
    Ok(Redirect::to("/"))
}
