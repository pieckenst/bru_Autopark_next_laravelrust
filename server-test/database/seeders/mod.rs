use crate::models::User;
use laravel::db;
use laravel::model::create;

/// Создать парк с начальным набором синтетических записей и его администратора.
pub async fn demo(email: &str, password: &str) -> laravel::Result<()> {
    db::transaction(async |tx| {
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
                 ORDER BY n LIMIT 1 RETURNING id)
            INSERT INTO depot_access SELECT id,{uid},'admin' FROM d"
        )
        .insert()
        .await?;
        tx.query(include_str!("../sql/demo.sql")).unprepared().await?;
        Ok(())
    })
    .await
}

pub async fn people() -> laravel::Result<()> {
    db::transaction(async |tx| {
        tx.query(include_str!("../sql/staff_demo.sql")).unprepared().await?;
        Ok(())
    })
    .await
}
