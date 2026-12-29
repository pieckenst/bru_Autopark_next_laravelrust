use laravel::db::Transaction;

pub async fn migrate(tx: &mut Transaction<'_>) -> laravel::Result<()> {
    tx.query(include_str!("../sql/geo_calendar.sql")).unprepared().await?;
    Ok(())
}
