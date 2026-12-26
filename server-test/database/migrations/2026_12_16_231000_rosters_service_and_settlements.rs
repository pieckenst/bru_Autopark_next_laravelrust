use laravel::db::Transaction;
pub async fn migrate(tx:&mut Transaction<'_>)->laravel::Result<()>{
    for sql in [include_str!("../sql/rosters.sql"),include_str!("../sql/settlements.sql"),include_str!("../sql/registers.sql")]{
        tx.query(sql).unprepared().await?;
    }
    Ok(())
}
