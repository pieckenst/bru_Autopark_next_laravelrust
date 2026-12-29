use laravel::db::Transaction;

pub async fn migrate(tx: &mut Transaction<'_>) -> laravel::Result<()> {
    tx.query(include_str!("../sql/depot_display_name.sql"))
        .unprepared()
        .await?;
    Ok(())
}
