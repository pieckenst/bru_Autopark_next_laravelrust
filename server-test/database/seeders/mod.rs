use crate::models::User;
use laravel::model::create;
use laravel::{db, prelude::*};

/// Создать парк с начальным набором синтетических записей и его администратора.
pub async fn demo(email: &str, password: &str) -> laravel::Result<()> {
    db::transaction(async |tx| {
        // The initial park is shared even when the two administrators have different emails.
        db::query!("SELECT pg_advisory_xact_lock(17421, 1)").select().await?;
        crate::models::reserve_email(email).await?;
        let existing = db::query!("SELECT EXISTS(SELECT 1 FROM depots WHERE demo)")
            .scalar::<bool>()
            .await?
            .unwrap_or(false);
        if existing {
            laravel::abort!(409, "Парк с начальным набором записей уже существует");
        }
        let user = create!(User {
            name: "Диспетчер",
            email: email,
            password: password
        })
        .await?;
        let uid = user.id as i64;
        db::query!(
            "WITH d AS (INSERT INTO depots(name,demo)
                 SELECT 'Автопарк №'||n,true FROM generate_series(1,(SELECT count(*)+1 FROM depots)) n
                 WHERE NOT EXISTS (SELECT 1 FROM depots WHERE name='Автопарк №'||n)
                 ORDER BY n LIMIT 1 RETURNING id),
            granted AS (INSERT INTO depot_access SELECT id,{uid},'admin' FROM d RETURNING depot_id)
            SELECT set_config('autopark.demo_depot',depot_id::text,true) FROM granted"
        )
        .scalar::<String>()
        .await?
        .or_abort(500)?;
        let prior = db::query!("SELECT coalesce(current_setting('autopark.origin',true),'')")
            .scalar::<String>()
            .await?
            .or_abort(500)?;
        db::query!("SELECT set_config('autopark.origin','initial',true)")
            .select()
            .await?;
        tx.query(include_str!("../sql/demo.sql")).unprepared().await?;
        db::query!("SELECT set_config('autopark.origin',{prior},true)")
            .select()
            .await?;
        Ok(())
    })
    .await
}

pub async fn people() -> laravel::Result<()> {
    db::transaction(async |tx| {
        let prior = db::query!("SELECT coalesce(current_setting('autopark.origin',true),'')")
            .scalar::<String>()
            .await?
            .or_abort(500)?;
        db::query!("SELECT set_config('autopark.origin','initial',true)")
            .select()
            .await?;
        tx.query(include_str!("../sql/staff_demo.sql")).unprepared().await?;
        db::query!("SELECT set_config('autopark.origin',{prior},true)")
            .select()
            .await?;
        Ok(())
    })
    .await
}
