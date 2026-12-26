use super::*;

// Lock both sides in a stable order before checking current memberships, including employment dates.
async fn lock_admin(uid: i64, source: i64, destination: i64) -> laravel::Result<()> {
    let expected = if source == destination { 1 } else { 2 };
    let count = db::query!(
        "SELECT count(*) FROM (SELECT d.id FROM depots d JOIN depot_access a ON a.depot_id=d.id
         WHERE d.id IN ({source},{destination}) AND a.user_id={uid} AND a.role='admin'
         ORDER BY d.id FOR UPDATE OF d) locked"
    )
    .scalar::<i64>()
    .await?;
    if count != Some(expected) {
        laravel::abort!(403, "Требуются права администратора автопарка")
    }
    let active = db::query!(
        "SELECT count(*) FROM live_access WHERE user_id={uid} AND role='admin' AND depot_id IN ({source},{destination})"
    )
    .scalar::<i64>()
    .await?;
    if active != Some(expected) {
        laravel::abort!(403, "Доступ администратора недействителен")
    }
    Ok(())
}

pub(crate) async fn create(uid: i64, source: i64, name: &str, preset: &str) -> laravel::Result<i64> {
    let name = name.trim();
    ensure(
        !name.is_empty() && !name.chars().any(char::is_control),
        "Проверь название автопарка",
    )?;
    ensure(
        matches!(preset, "empty" | "mogilev" | "mogilev_full"),
        "Неизвестный набор данных",
    )?;
    db::transaction(async |_| {
        lock_admin(uid, source, source).await?;
        let depot = db::query!("INSERT INTO depots(name) VALUES({name}) ON CONFLICT(name) DO NOTHING RETURNING id")
            .scalar::<i64>()
            .await?;
        let Some(depot) = depot else {
            laravel::abort!(422, "Название уже занято. Выбери другое название автопарка")
        };
        db::query!("INSERT INTO depot_access(depot_id,user_id,role) VALUES({depot},{uid},'admin')")
            .insert()
            .await?;
        let sid = db::query!("INSERT INTO shifts(depot_id,service_date) VALUES({depot},current_date) RETURNING id")
            .scalar::<i64>()
            .await?
            .or_abort(500)?;
        let mut details = json!({"preset":preset});
        if preset != "empty" {
            let ctx = Context {
                uid,
                sid,
                depot,
                revision: 1,
            };
            details["batch"] = json!(network::install_mogilev(&ctx).await?);
            if preset == "mogilev_full" {
                let summary = mogilev::populate(&ctx).await?;
                let payload = json!({"type":"populate_mogilev"});
                db::query!(
                    "INSERT INTO operations(shift_id,actor,operation_key,action,payload,result)
                    VALUES({sid},{uid},'initial-mogilev','populate_mogilev',{payload},{summary})"
                )
                .insert()
                .await?;
            }
        }
        db::query!(
            "INSERT INTO security_events(depot_id,actor,target,action,details)
            VALUES({depot},{uid},{uid},'depot_create',{details})"
        )
        .insert()
        .await?;
        Ok(sid)
    })
    .await
}

pub(crate) async fn grant(uid: i64, source: i64, destination: i64, target: i64, role: &str) -> laravel::Result<()> {
    ensure(
        source != destination && uid != target,
        "Выбери другой парк и другого пользователя",
    )?;
    db::transaction(async |_| {
        lock_admin(uid, source, destination).await?;
        office::validate_membership(destination, None, role, None).await?;
        let added = db::query!(
            "INSERT INTO depot_access(depot_id,user_id,role)
            SELECT {destination},user_id,{role} FROM live_access WHERE depot_id={source} AND user_id={target}
            ON CONFLICT(depot_id,user_id) DO NOTHING RETURNING user_id"
        )
        .scalar::<i64>()
        .await?;
        ensure(
            added == Some(target),
            "Проверь активность пользователя и наличие доступа в выбранном парке",
        )?;
        let details = json!({"role":role});
        db::query!(
            "INSERT INTO security_events(depot_id,actor,target,action,details)
            VALUES({destination},{uid},{target},'depot_grant',{details})"
        )
        .insert()
        .await?;
        db::query!("UPDATE depots SET security_revision=security_revision+1 WHERE id={destination}")
            .update()
            .await?;
        Ok(())
    })
    .await
}
