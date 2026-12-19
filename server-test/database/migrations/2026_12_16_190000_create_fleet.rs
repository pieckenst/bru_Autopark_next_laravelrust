use laravel::db::Transaction;

pub async fn migrate(tx: &mut Transaction<'_>) -> laravel::Result<()> {
    for sql in [
        include_str!("../sql/fleet.sql"),
        include_str!("../sql/views.sql"),
    ] {
        tx.query(sql).unprepared().await?;
    }
    Ok(())
}
