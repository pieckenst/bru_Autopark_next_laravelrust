use laravel::db::Transaction;

pub async fn migrate(tx: &mut Transaction<'_>) -> laravel::Result<()> {
    // Installing the preset must never insert operational data during an upgrade.
    tx.query(concat!(
        include_str!("../sql/driver_windows.sql"),
        include_str!("../sql/mogilev/vehicles.sql"),
        include_str!("../sql/mogilev/staff.sql"),
        include_str!("../sql/mogilev/workshop.sql"),
        include_str!("../sql/mogilev/service.sql"),
    ))
    .unprepared()
    .await?;
    Ok(())
}
