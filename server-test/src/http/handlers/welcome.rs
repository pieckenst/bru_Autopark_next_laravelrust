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
    rate_limit::attempt(&key, limit).await??;
    let denied = || laravel::validation::InvalidInput::new().with("email", "Проверь почту и пароль");
    let user = auth.validate(&login.email, &login.password).await?.ok_or_else(denied)?;
    let uid = user.id as i64;
    let digest = user.password.as_str();
    let n = db::query!(
        "UPDATE users SET last_login_at=now() WHERE id={uid} AND password={digest}
         AND EXISTS(SELECT 1 FROM live_access WHERE user_id={uid})"
    )
    .update()
    .await?;
    if n == 0 {
        return Err(denied().into());
    }
    auth.login(&user).await?;
    rate_limit::clear(&key).await?;
    Ok(Redirect::to("/"))
}
pub async fn destroy(auth: Auth<User>, inertia: Inertia) -> laravel::Result<Redirect> {
    auth.logout().await?;
    inertia.clear_history();
    Ok(Redirect::to("/"))
}
