use super::*;

pub(super) async fn record(ctx: &Context, command: &Command) -> laravel::Result<Value> {
    use Command::*;
    let Context { depot: d, sid, uid, .. } = *ctx;
    let id = match command {
        Substitute { crew, driver, reason } => {
            text(reason)?;
            let previous=db::query!("SELECT c.driver_id FROM crews c JOIN drivers r ON r.depot_id=c.depot_id
                WHERE c.id={crew} AND r.id={driver} AND c.shift_id={sid}
                AND NOT EXISTS(SELECT 1 FROM crews WHERE shift_id={sid} AND driver_id={driver})
                AND NOT EXISTS(SELECT 1 FROM trip_events WHERE crew_id=c.id AND kind='depart')
                AND NOT EXISTS(SELECT 1 FROM trips t JOIN trip_status v ON v.id=t.id WHERE v.crew_id=c.id AND t.pinned AND v.cancelled IS NULL)")
                .scalar::<i64>().await?;
            ensure(
                previous.is_some(),
                "Нужен свободный водитель и экипаж без отправлений и зафиксированных рейсов",
            )?;
            db::query!("UPDATE crews SET driver_id={driver},absent=false WHERE id={crew}")
                .update()
                .await?;
            let row = db::query!(
                "SELECT jsonb_build_array(available,until_min,personnel_issue) FROM crew_status WHERE id={crew}"
            )
            .scalar::<Value>()
            .await?
            .or_abort(422)?;
            ensure(
                row[2].is_null(),
                "Проверь график, документы и предсменный допуск водителя",
            )?;
            catalog::check_window(
                sid,
                *crew,
                row[0].as_i64().or_abort(422)?,
                row[1].as_i64().or_abort(422)?,
            )
            .await?;
            db::query!(
                "INSERT INTO driver_changes(shift_id,crew_id,previous,replacement,reason,actor)
                VALUES({sid},{crew},{previous},{driver},{reason},{uid}) RETURNING id"
            )
            .scalar::<i64>()
            .await?
        }
        ServicePlan {
            bus,
            title,
            every_km,
            every_days,
            due_km,
            due_date,
        } => {
            text(title)?;
            positive(*every_km)?;
            positive(*every_days)?;
            catalog::date_ok(due_date).await?;
            ensure(
                (0..=10_000_000).contains(due_km) && *every_days <= 3650,
                "Проверь срок и пробег ТО",
            )?;
            db::query!("INSERT INTO service_plans(depot_id,bus_id,title,every_km,every_days,due_km,due_date)
               SELECT {d},id,{title},{every_km},{every_days},{due_km},{due_date}::text::date FROM buses WHERE id={bus} AND depot_id={d}
               ON CONFLICT DO NOTHING RETURNING id").scalar::<i64>().await?
        }
        ServiceStart { plan } => {
            let id = db::query!(
                "INSERT INTO incidents(depot_id,bus_id,defect,actor,plan_id)
                SELECT {d},bus_id,'Плановое ТО · '||title,{uid},id FROM service_plans WHERE id={plan} AND depot_id={d}
                ON CONFLICT DO NOTHING RETURNING id"
            )
            .scalar::<i64>()
            .await?;
            if let Some(i) = id {
                db::query!("INSERT INTO affected_trips(incident_id,trip_id)
                    SELECT {i},t.id FROM trip_status t JOIN crews c ON c.id=t.crew_id JOIN incidents f ON f.bus_id=c.bus_id
                    WHERE f.id={i} AND t.cancelled IS NULL AND t.arrived IS NULL").insert().await?;
            }
            id
        }
        Technician { order, employee } => {
            db::query!(
            "UPDATE work_orders w SET technician={employee} WHERE id={order} AND depot_id={d} AND finished_at IS NULL
                AND EXISTS(SELECT 1 FROM employees e WHERE e.id={employee} AND e.depot_id={d})
                AND technician_issue({employee},w.starts,w.ends) IS NULL
                AND NOT EXISTS(SELECT 1 FROM work_orders o WHERE o.id<>w.id AND o.technician={employee}
                    AND o.starts<w.ends AND o.ends>w.starts) RETURNING id"
        )
            .scalar::<i64>()
            .await?
        }
        Reorder {
            part,
            minimum,
            unit,
            supplier,
        } => {
            text(unit)?;
            if let Some(s) = supplier {
                text(s)?
            }
            ensure((0..=1_000_000).contains(minimum), "Проверь минимальный остаток")?;
            db::query!(
                "UPDATE parts SET unit={unit},minimum={minimum},supplier={supplier}
            WHERE id={part} AND depot_id={d} RETURNING id"
            )
            .scalar::<i64>()
            .await?
        }
        Tariff {
            title,
            line,
            start,
            end,
            price,
        } => {
            text(title)?;
            catalog::date_ok(start).await?;
            catalog::date_ok(end).await?;
            money(*price)?;
            ensure(start <= end && *price > 0, "Проверь период действия и цену")?;
            db::query!(
                "INSERT INTO tariffs(depot_id,title,line_id,starts,ends,price,actor)
              SELECT {d},{title},{line},{start}::text::date,{end}::text::date,{price},{uid}
              WHERE {line}::bigint IS NULL OR EXISTS(SELECT 1 FROM lines WHERE id={line} AND depot_id={d})
              ON CONFLICT DO NOTHING RETURNING id"
            )
            .scalar::<i64>()
            .await?
        }
        TariffActive { tariff, active } => {
            db::query!("UPDATE tariffs SET active={active} WHERE id={tariff} AND depot_id={d} RETURNING id")
                .scalar::<i64>()
                .await?
        }
        _ => unreachable!(),
    };
    ensure(
        id.is_some(),
        match command {
            Technician { .. } => "Наряд закрыт или механик занят, отсутствует либо не допущен к работам",
            ServiceStart { .. } => "Требуется доступная машина без открытого запрета",
            _ => "Проверь доступность записи и уникальность реквизитов",
        },
    )?;
    Ok(json!({"id":id}))
}
