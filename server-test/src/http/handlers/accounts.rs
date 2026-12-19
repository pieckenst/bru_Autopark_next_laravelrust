use crate::{models::User, operations::office};
use laravel::{
    auth::Auth,
    db,
    hash::{self, Password},
    model::create,
    prelude::*,
};
use serde_json::{Value, json};

#[laravel::input]
#[validate(authenticated)]
pub struct Provision {
    revision: i64,
    #[validate(required, max_length(120))]
    name: String,
    #[transform(lowercase)]
    #[validate(required, email, max_length(200))]
    email: String,
    role: String,
    employee: Option<i64>,
    #[validate(required)]
    password: Password,
}
#[laravel::input]
#[validate(authenticated)]
pub struct Reset {
    revision: i64,
    #[validate(required)]
    password: Password,
}
#[laravel::input]
#[validate(authenticated)]
pub struct ChangePassword {
    #[validate(required, current_password)]
    current_password: Password,
    #[validate(required)]
    password: Password,
}

fn check_secret(value: &Password) -> laravel::Result<()> {
    if !crate::models::valid_secret(value.as_str()) {
        laravel::abort!(422, "Пароль должен содержать минимум 10 символов, максимум 72 байта")
    }
    Ok(())
}
// Reject unauthorised callers before spending a bcrypt round. Recheck under the depot lock.
async fn admin_digest(uid: i64, sid: i64, password: &Password) -> laravel::Result<hash::PasswordHash> {
    db::query!(
        "SELECT a.user_id FROM live_access a JOIN shifts s USING(depot_id)
        WHERE s.id={sid} AND a.user_id={uid} AND a.role='admin'"
    )
    .scalar::<i64>()
    .await?
    .or_abort(403)?;
    hash::make(password).await
}

async fn locked_admin(uid: i64, sid: i64, revision: i64) -> laravel::Result<i64> {
    let d = db::query!(
        "SELECT d.id FROM depots d JOIN shifts s ON s.depot_id=d.id
        WHERE s.id={sid} AND d.security_revision={revision} FOR UPDATE OF d"
    )
    .scalar::<i64>()
    .await?
    .or_abort(409)?;
    db::query!("SELECT user_id FROM live_access WHERE user_id={uid} AND depot_id={d} AND role='admin'")
        .scalar::<i64>()
        .await?
        .or_abort(403)?;
    Ok(d)
}
async fn audit(d: i64, uid: i64, target: i64, action: &str, details: Value) -> laravel::Result<Json<Value>> {
    db::query!("INSERT INTO security_events(depot_id,actor,target,action,details) VALUES({d},{uid},{target},{action},{details})")
        .insert()
        .await?;
    db::query!("UPDATE depots SET security_revision=security_revision+1 WHERE id={d}")
        .update()
        .await?;
    Ok(Json(json!({"id":target})))
}

pub async fn store(
    Authenticated(actor): Authenticated<User>,
    Params(sid): Params<i64>,
    Valid(form): Valid<Provision>,
) -> laravel::Result<Json<Value>> {
    let uid = actor.id as i64;
    check_secret(&form.password)?;
    let digest = admin_digest(uid, sid, &form.password).await?;
    db::transaction(async |_| {
        let d = locked_admin(uid, sid, form.revision).await?;
        let role = &form.role;
        let emp = form.employee;
        office::validate_membership(d, emp, role, None).await?;
        let email = &form.email;
        crate::models::reserve_email(email).await?;
        let user = create!(User {
            name: &form.name,
            email: &form.email,
            password: digest
        })
        .await?;
        let id = user.id as i64;
        db::query!("INSERT INTO depot_access(depot_id,user_id,role,employee_id) VALUES({d},{id},{role},{emp})")
            .insert()
            .await?;
        audit(d, uid, id, "create", json!({"employee":emp,"role":role})).await
    })
    .await
}

pub async fn update(
    Authenticated(actor): Authenticated<User>,
    Params((sid, target)): Params<(i64, i64)>,
    Valid(form): Valid<Reset>,
) -> laravel::Result<Json<Value>> {
    let uid = actor.id as i64;
    check_secret(&form.password)?;
    if uid == target {
        laravel::abort!(422, "Используй изменение собственного пароля")
    }
    let digest = admin_digest(uid, sid, &form.password).await?;
    db::transaction(async |_| {
        let d = locked_admin(uid, sid, form.revision).await?;
        office::local_account(d, target).await?;
        db::query!("UPDATE users SET password={digest},remember_token=NULL,updated_at=now() WHERE id={target}")
            .update()
            .await?;
        db::query!("DELETE FROM sessions WHERE user_id={target}")
            .delete()
            .await?;
        audit(d, uid, target, "reset", json!({})).await
    })
    .await
}

pub async fn password(auth: Auth<User>, form: Valid<ChangePassword>) -> laravel::Result<Json<Value>> {
    check_secret(&form.password)?;
    if form.current_password.as_str() == form.password.as_str() {
        laravel::abort!(422, "Укажи новый пароль")
    }
    let user = auth.user().await?.or_abort(401)?;
    let uid = user.id as i64;
    let verified = user.password.as_str();
    // Keep the guard's session rotation, but only after locking the password it verified.
    db::transaction(async |_| {
        db::query!("SELECT id FROM users WHERE id={uid} AND password={verified} FOR UPDATE")
            .scalar::<i64>()
            .await?
            .or_abort(409)?;
        auth.update_password(&form.password).await?;
        Ok(())
    })
    .await?;
    Ok(Json(json!({"changed":true})))
}
