use laravel::db::Transaction;

pub async fn migrate(tx: &mut Transaction<'_>) -> laravel::Result<()> {
    for sql in [
        include_str!("../sql/integrity.sql"),
        include_str!("../sql/board.sql"),
    ] {
        tx.query(sql).unprepared().await?;
    }
    Ok(())
}
