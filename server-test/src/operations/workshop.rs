use super::*;

pub(super) async fn record(ctx: &Context, command: &Command) -> laravel::Result<Value> {
    use Command::*;
    let Context { depot: d, sid, uid, .. } = *ctx;
    let id = match command {
        Defect { bus, note } => {
            text(note)?;
            let incident = db::query!(
                "INSERT INTO incidents(depot_id,bus_id,defect,actor)
                SELECT {d},id,{note},{uid} FROM buses WHERE id={bus} AND depot_id={d}
                ON CONFLICT DO NOTHING RETURNING id"
            )
            .scalar::<i64>()
            .await?;
            if let Some(i) = incident {
                db::query!(
                    "INSERT INTO affected_trips(depot_id,incident_id,trip_id)
                    SELECT {d},{i},t.id FROM trip_status t JOIN crews c ON c.id=t.crew_id
                    WHERE c.bus_id={bus} AND t.cancelled IS NULL AND t.arrived IS NULL"
                )
                .insert()
                .await?;
            }
            incident
        }
        Order {
            incident,
            bay,
            start,
            end,
        } => {
            interval(*start, *end)?;
            db::query!(
                "WITH slot AS (SELECT service_date+{start}::bigint*interval '1 minute' AS a,
                 service_date+{end}::bigint*interval '1 minute' AS b FROM shifts WHERE id={sid})
                INSERT INTO work_orders(depot_id,incident_id,bay_id,starts,ends)
                SELECT {d},i.id,bays.id,slot.a,slot.b FROM slot,incidents i,bays
                WHERE i.id={incident} AND i.depot_id={d} AND i.closed_at IS NULL AND bays.id={bay} AND bays.depot_id={d}
                AND NOT EXISTS(SELECT 1 FROM work_orders w WHERE w.bay_id={bay} AND w.starts<slot.b AND w.ends>slot.a)
                ON CONFLICT DO NOTHING RETURNING id"
            )
            .scalar::<i64>()
            .await?
        }
        Finish { order, work, labor } => {
            text(work)?;
            money(*labor)?;
            db::query!(
                "UPDATE work_orders SET work={work},labor_cost={labor},finished_at=now()
                WHERE depot_id={d} AND id={order} AND finished_at IS NULL
                AND technician IS NOT NULL AND technician_issue(technician,starts,ends) IS NULL
                AND NOT EXISTS(SELECT 1 FROM part_balances WHERE order_id={order} AND (reserved>0 OR requested>0))
                RETURNING id"
            )
            .scalar::<i64>()
            .await?
        }
        Inspect { incident, note } => {
            text(note)?;
            let result=db::query!("UPDATE incidents i SET closed_at=now(),inspector={uid},inspection={note},
                serviced_km=CASE WHEN i.plan_id IS NOT NULL THEN b.odometer END,
                serviced_on=CASE WHEN i.plan_id IS NOT NULL THEN s.service_date END
                FROM work_orders w,buses b,shifts s WHERE i.id={incident} AND i.depot_id={d} AND i.closed_at IS NULL AND w.incident_id=i.id
                AND b.id=i.bus_id AND s.id={sid} AND w.finished_at IS NOT NULL
                AND (i.plan_id IS NULL OR s.service_date>=w.starts::date) RETURNING i.id").scalar::<i64>().await?;
            if result.is_some() {
                db::query!(
                    "UPDATE service_plans p SET due_date=i.serviced_on+p.every_days,due_km=i.serviced_km+p.every_km
                  FROM incidents i WHERE i.id={incident} AND i.plan_id=p.id"
                )
                .update()
                .await?;
            }
            result
        }
        Part { sku, name, price } => {
            text(sku)?;
            text(name)?;
            money(*price)?;
            db::query!(
                "INSERT INTO parts(depot_id,sku,name,price) VALUES({d},{sku},{name},{price})
                ON CONFLICT DO NOTHING RETURNING id"
            )
            .scalar::<i64>()
            .await?
        }
        Bay { name } => {
            text(name)?;
            db::query!("INSERT INTO bays(depot_id,name) VALUES({d},{name}) ON CONFLICT DO NOTHING RETURNING id")
                .scalar::<i64>()
                .await?
        }
        Movement { order, part, kind, qty } => {
            positive(*qty)?;
            ensure((kind == "receive") == order.is_none(), "Проверь привязку к наряду")?;
            if let Some(o) = order {
                db::query!("SELECT id FROM work_orders WHERE id={o} AND depot_id={d} AND finished_at IS NULL")
                    .scalar::<i64>()
                    .await?
                    .or_abort(422)?;
            }
            let valid = db::query!(
                "SELECT CASE {kind}::text
                WHEN 'receive' THEN true WHEN 'request' THEN true
                WHEN 'withdraw' THEN coalesce(b.requested,0)>={qty}
                WHEN 'fulfill' THEN coalesce(b.requested,0)>={qty}
                WHEN 'reserve' THEN i.free>={qty}
                WHEN 'consume' THEN coalesce(b.reserved,0)>={qty}
                WHEN 'release' THEN coalesce(b.reserved,0)>={qty}
                WHEN 'return' THEN coalesce(b.used,0)>={qty}
                ELSE false END FROM inventory i LEFT JOIN part_balances b ON b.part_id=i.id AND b.order_id={order}
                WHERE i.id={part} AND i.depot_id={d}"
            )
            .scalar::<bool>()
            .await?
            .unwrap_or(false);
            ensure(
                valid,
                "Недостаточно на складе, в резерве или в заявке. Проверь количество",
            )?;
            db::query!("INSERT INTO stock_moves(depot_id,part_id,order_id,kind,qty,price,actor)
                SELECT {d},id,{order},{kind},{qty},price,{uid} FROM parts WHERE id={part} AND depot_id={d} RETURNING id")
                .scalar::<i64>().await?
        }
        _ => unreachable!(),
    };
    ensure(
        id.is_some(),
        match command {
            Defect { .. } => "Уже есть открытый запрет или автобус недоступен",
            Order { .. } => "Пост занят в этом интервале или наряд уже оформлен",
            Finish { .. } => "Проверь допуск исполнителя, закрой заявки и спиши или освободи остаток резерва",
            Inspect { .. } => "Для допуска нужен завершённый наряд и открытый дефект",
            _ => "Проверь реквизиты и уникальность записи",
        },
    )?;
    Ok(json!({"id":id}))
}
