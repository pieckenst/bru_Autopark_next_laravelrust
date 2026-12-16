use crate::models::User;
use laravel::db;
use laravel::model::create;

/// Создать учебный парк и его администратора с переданными учётными данными.
pub async fn demo(email: &str, password: &str) -> laravel::Result<()> {
    db::transaction(async |tx| {
        crate::models::reserve_email(email).await?;
        let user = create!(User {
            name: "Диспетчер",
            email: email,
            password: password
        })
        .await?;
        let uid = user.id as i64;
        db::query!(
            "WITH d AS (INSERT INTO depots(name,demo) VALUES ('Учебный парк',true) RETURNING id)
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
