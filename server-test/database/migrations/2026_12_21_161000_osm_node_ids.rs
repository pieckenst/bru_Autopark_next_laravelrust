use laravel::db::Transaction;

pub async fn migrate(tx: &mut Transaction<'_>) -> laravel::Result<()> {
    tx.query(include_str!("../sql/osm_node_ids.sql")).unprepared().await?;
    Ok(())
}
