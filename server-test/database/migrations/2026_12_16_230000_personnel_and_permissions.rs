use laravel::db::Transaction;

pub async fn migrate(tx: &mut Transaction<'_>) -> laravel::Result<()> {
    for sql in [
        include_str!("../sql/personnel.sql"),
        include_str!("../sql/access.sql"),
        include_str!("../sql/office.sql"),
    ] {
        tx.query(sql).unprepared().await?;
    }
    Ok(())
}
