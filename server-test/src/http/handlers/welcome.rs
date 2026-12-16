use crate::models::User;
use laravel::hash::Password;
use laravel::inertia::{self, Inertia, Page, props};
use laravel::prelude::*;
use laravel::rate_limit::{self, Limit};
use laravel::validation::ValidRequest;
use laravel::{auth::Auth, db};

#[laravel::auth::page(login)]
pub async fn show(auth: Auth<User>) -> laravel::Result<Page> {
    let mut user = None;
    if let Some(u) = auth.user().await? {
        let uid = u.id as i64;
        if db::query!("SELECT EXISTS(SELECT 1 FROM live_access WHERE user_id={uid})")
            .scalar::<bool>()
            .await?
            .unwrap_or(false)
        {
            user = Some(u.name.clone());
        } else {
            auth.logout().await?;
        }
    }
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
    let uid = auth.user().await?.or_abort(401)?.id as i64;
    let n = db::query!(
        "UPDATE users SET last_login_at=now() WHERE id={uid} AND EXISTS(SELECT 1 FROM live_access WHERE user_id={uid})"
    )
    .update()
    .await?;
    if n == 0 {
        auth.logout().await?;
        rate_limit::hit(&key, limit).await?;
        laravel::abort!(403, "Нет активного доступа к парку")
    }
    rate_limit::clear(&key).await?;
    Ok(Redirect::to("/"))
}
pub async fn destroy(auth: Auth<User>, inertia: Inertia) -> laravel::Result<Redirect> {
    auth.logout().await?;
    inertia.clear_history();
    Ok(Redirect::to("/"))
}
