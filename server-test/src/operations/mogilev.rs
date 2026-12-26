use super::*;

// Called only inside create/apply with the depot locked. Guard both data provenance
// and the initial structure before inserting anything. Never clear a working depot.
pub(super) async fn populate(ctx: &Context) -> laravel::Result<Value> {
    let Context { depot: d, uid, sid, .. } = *ctx;
    let snapshot: Value = serde_json::from_str(include_str!("../../database/data/mogilev-20261217.json"))?;
    let routes = &snapshot["routes"];
    let version = snapshot["version"].as_str().or_abort(500)?;
    let fleet: Value = serde_json::from_str(include_str!("../../database/data/mogilev-vehicles-20261217.json"))?;
    let batch = db::query!(
        "SELECT i.id FROM network_imports i JOIN shifts s ON s.depot_id=i.depot_id
        JOIN live_access a ON a.depot_id=s.depot_id AND a.user_id={uid} AND a.role='admin'
        WHERE i.depot_id={d} AND s.id={sid} AND i.version={version} AND i.routes={routes}::jsonb
        AND NOT EXISTS(SELECT FROM security_events WHERE depot_id={d} AND action='populate_mogilev')
        AND NOT EXISTS(SELECT FROM buses WHERE depot_id={d})
        AND NOT EXISTS(SELECT FROM employees WHERE depot_id={d})
        AND NOT EXISTS(SELECT FROM parts WHERE depot_id={d})
        AND NOT EXISTS(SELECT FROM bays WHERE depot_id={d})
        AND NOT EXISTS(SELECT FROM lines WHERE depot_id={d})
        AND NOT EXISTS(SELECT FROM transfers WHERE depot_id={d})
        AND NOT EXISTS(SELECT FROM road_versions WHERE depot_id={d})
        AND NOT EXISTS(SELECT FROM tariffs WHERE depot_id={d})
        AND NOT EXISTS(SELECT FROM training_sessions WHERE depot_id={d})
        AND NOT EXISTS(SELECT FROM qualification_rules WHERE depot_id={d})
        AND NOT EXISTS(SELECT FROM shifts o JOIN plans p ON p.shift_id=o.id WHERE o.depot_id={d})
        AND NOT EXISTS(SELECT FROM shifts o WHERE o.depot_id={d} AND o.prep>25)
        AND (SELECT count(*) FROM departments WHERE depot_id={d})=2
        AND (SELECT count(*) FROM positions WHERE depot_id={d})=2
        AND (SELECT count(*) FROM positions p JOIN departments h ON p.department_id=h.id
            WHERE p.depot_id={d} AND p.active AND h.active AND p.hourly=0 AND
             ((h.code='OP' AND p.title='Водитель автобуса' AND p.specialty='driver' AND p.slots=100)
             OR (h.code='TECH' AND p.title='Механик' AND p.specialty='mechanic' AND p.slots=10)))=2
        AND NOT EXISTS(SELECT FROM jsonb_array_elements(i.routes) r,
            LATERAL jsonb_array_elements_text(r->'stops') n(name)
            WHERE NOT EXISTS(SELECT FROM stops WHERE depot_id={d} AND name=n.name))"
    )
    .scalar::<i64>()
    .await?;
    let Some(batch) = batch else {
        laravel::abort!(
            422,
            "Для заполнения нужен исходный парк Могилёва без рабочих записей. Существующие данные сохранены. Можно создать отдельный парк."
        )
    };
    let prior = db::query!("SELECT coalesce(current_setting('autopark.origin',true),'')")
        .scalar::<String>()
        .await?
        .or_abort(500)?;
    db::query!("SELECT set_config('autopark.origin','mogilev_model',true)")
        .select()
        .await?;
    let result = db::query!("SELECT mogilev_populate({d},{uid},{sid},{batch},{fleet})")
        .scalar::<Value>()
        .await?
        .or_abort(500)?;
    db::query!("SELECT set_config('autopark.origin',{prior},true)")
        .select()
        .await?;
    Ok(result)
}
