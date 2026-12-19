use super::*;

// Use absolute windows so a duty after midnight still conflicts with the following service date.
pub(super) async fn check_window(sid: i64, crew: i64, start: i64, end: i64) -> laravel::Result<()> {
    interval(start, end)?;
    let conflict = db::query!("SELECT EXISTS (
        SELECT 1 FROM crews c JOIN shifts s ON c.shift_id=s.id
        JOIN crews other ON (c.driver_id=other.driver_id OR c.bus_id=other.bus_id) AND c.id<>other.id
        JOIN shifts os ON os.id=other.shift_id
        WHERE c.shift_id={sid} AND c.id={crew}
        AND tsrange(s.service_date+{start}::bigint*interval '1 minute',s.service_date+{end}::bigint*interval '1 minute')
        && tsrange(os.service_date+other.available*interval '1 minute',os.service_date+other.until_min*interval '1 minute')
    )").scalar::<bool>().await?.unwrap_or(true);
    ensure(!conflict, "Водитель или автобус уже занят в соседней смене")
}
pub(super) async fn date_ok(date: &str) -> laravel::Result<()> {
    let valid = db::query!(
        "SELECT {date}::text ~ '^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]$'
        AND pg_input_is_valid({date}::text,'date')"
    )
    .scalar::<bool>()
    .await?
    .unwrap_or(false);
    ensure(valid, "Нужна календарная дата ГГГГ-ММ-ДД")
}
pub(super) async fn record(ctx: &Context, command: &Command) -> laravel::Result<Value> {
    use Command::*;
    let Context { depot: d, sid, .. } = *ctx;
    let id = match command {
        Bus {
            number,
            model,
            capacity,
            odometer,
            norm,
        } => {
            text(number)?;
            text(model)?;
            positive(*capacity)?;
            positive(*norm)?;
            ensure((0..=10_000_000).contains(odometer), "Проверь пробег")?;
            db::query!(
                "INSERT INTO buses(depot_id,number,model,capacity,odometer,norm_ml_km)
                VALUES({d},{number},{model},{capacity},{odometer},{norm}) ON CONFLICT DO NOTHING RETURNING id"
            )
            .scalar::<i64>()
            .await?
        }
        Driver { name, license_until } => {
            text(name)?;
            date_ok(license_until).await?;
            db::query!(
                "INSERT INTO drivers(depot_id,name,license_until)
                VALUES({d},{name},{license_until}::text::date) RETURNING id"
            )
            .scalar::<i64>()
            .await?
        }
        Stop { name } => {
            text(name)?;
            db::query!("INSERT INTO stops(depot_id,name) VALUES({d},{name}) ON CONFLICT DO NOTHING RETURNING id")
                .scalar::<i64>()
                .await?
        }
        Transfer {
            origin,
            destination,
            minutes,
            meters,
            provenance,
        } => {
            positive(*minutes)?;
            positive(*meters)?;
            ensure(origin != destination, "Нужны разные остановки")?;
            let evidence = super::network::evidence(provenance.as_ref()).await?;
            let actor = ctx.uid;
            let pair = db::query!(
                "INSERT INTO road_versions(depot_id,origin,destination,minutes,meters,starts,provenance,actor)
                SELECT {d},a.id,b.id,{minutes},{meters},s.service_date,{evidence},{actor}
                FROM stops a,stops b,shifts s WHERE s.id={sid} AND a.id={origin} AND b.id={destination}
                  AND a.depot_id={d} AND b.depot_id={d}
                RETURNING jsonb_build_object('origin',origin,'destination',destination,'version',id)"
            )
            .scalar::<Value>()
            .await?
            .or_abort(422)?;
            return Ok(json!({"transfer":pair}));
        }
        DepotRun { yard, verified_only } => {
            let shift = db::query!("UPDATE shifts SET yard={yard},verified_only={verified_only}
                WHERE id={sid} AND ({yard}::bigint IS NULL OR EXISTS(SELECT FROM stops WHERE id={yard} AND depot_id={d}))
                AND NOT EXISTS(SELECT FROM trip_events WHERE shift_id={sid} AND kind='depart') RETURNING id")
                .scalar::<i64>().await?;
            ensure(
                shift.is_some(),
                "Проверь точку депо. После первого отправления изменить режим нельзя",
            )?;
            shift
        }
        Line { code, path, meters } => {
            text(code)?;
            positive(*meters)?;
            ensure(
                (2..=150).contains(&path.len()) && path.windows(2).all(|p| p[0] != p[1]),
                "Проверь последовательность остановок",
            )?;
            let line = db::query!(
                "INSERT INTO lines(depot_id,code,variant,meters)
                SELECT {d},{code},coalesce(max(variant),0)+1,{meters} FROM lines WHERE depot_id={d} AND code={code}
                ON CONFLICT DO NOTHING RETURNING id"
            )
            .scalar::<i64>()
            .await?
            .or_abort(409)?;
            let nodes = json!(path);
            let count = db::query!(
                "WITH added AS (INSERT INTO line_stops
                SELECT {d},{line},p.n,s.id FROM jsonb_array_elements_text({nodes}) WITH ORDINALITY p(id,n)
                JOIN stops s ON s.id=p.id::bigint AND s.depot_id={d} RETURNING stop_id)
                SELECT count(*) FROM added"
            )
            .scalar::<i64>()
            .await?;
            ensure(count == Some(path.len() as i64), "Некоторые остановки недоступны")?;
            Some(line)
        }
        Crew {
            bus,
            driver,
            location,
            available,
            until,
            reserve,
        } => {
            interval(*available, *until)?;
            let issue = db::query!(
                "SELECT coalesce(vehicle_issue(b.id,s.service_date+{available}::int/1440,s.service_date+({until}::int-1)/1440),'')
                 FROM buses b JOIN shifts s ON s.depot_id=b.depot_id
                 WHERE b.id={bus} AND b.depot_id={d} AND s.id={sid}"
            ).scalar::<String>().await?;
            if let Some(reason) = issue
                && !reason.is_empty()
            {
                laravel::abort!(422, "Выпуск запрещён · {}", reason);
            }
            let new = db::query!(
                "INSERT INTO crews(depot_id,shift_id,bus_id,driver_id,location,available,until_min,reserve)
                SELECT {d},{sid},b.id,r.id,s.id,{available},{until},{reserve} FROM buses b,drivers r,stops s
                WHERE b.id={bus} AND r.id={driver} AND s.id={location}
                AND vehicle_issue(b.id,(SELECT service_date FROM shifts WHERE id={sid})+{available}::int/1440,(SELECT service_date FROM shifts WHERE id={sid})+({until}::int-1)/1440) IS NULL AND b.depot_id={d} AND r.depot_id={d} AND s.depot_id={d}
                AND driver_assigned(r.employee_id,{sid},{available}::int,{until}::int)
                ON CONFLICT DO NOTHING RETURNING id"
            )
            .scalar::<i64>()
            .await?;
            if let Some(id) = new {
                check_window(sid, id, *available, *until).await?;
            }
            new
        }
        Trip {
            label,
            line,
            start,
            end,
            demand,
            fare,
        } => {
            text(label)?;
            interval(*start, *end)?;
            positive(*demand)?;
            positive(*fare)?;
            let fits = db::query!(
                "SELECT route_fits(l.id,s.service_date,{end}::int-{start}::int)
                 FROM lines l JOIN shifts s ON s.depot_id=l.depot_id
                 WHERE l.id={line} AND l.depot_id={d} AND s.id={sid}"
            )
            .scalar::<bool>()
            .await?;
            ensure(fits != Some(false), "Время рейса меньше времени объезда")?;
            db::query!(
                "INSERT INTO trips(depot_id,shift_id,label,line_id,start_min,end_min,demand,fare)
                SELECT {d},{sid},{label},id,{start},{end},{demand},{fare} FROM lines WHERE id={line} AND depot_id={d}
                AND route_fits(id,(SELECT service_date FROM shifts WHERE id={sid}),{end}::int-{start}::int)
                ON CONFLICT DO NOTHING RETURNING id"
            )
            .scalar::<i64>()
            .await?
        }
        Shift { date, copy } => {
            date_ok(date).await?;
            let new = db::query!(
                "INSERT INTO shifts(depot_id,service_date,prep,yard,verified_only)
                SELECT {d},{date}::text::date,prep,CASE WHEN {copy} THEN yard END,{copy} AND verified_only
                FROM shifts WHERE id={sid} ON CONFLICT DO NOTHING RETURNING id"
            )
            .scalar::<i64>()
            .await?;
            if let Some(n) = new
                && *copy
            {
                let fits = db::query!(
                    "SELECT NOT EXISTS(SELECT FROM trips WHERE shift_id={sid}
                    AND NOT route_fits(line_id,{date}::text::date,end_min-start_min))"
                )
                .scalar::<bool>()
                .await?;
                ensure(fits == Some(true), "Время рейса меньше времени объезда")?;
                let unavailable = db::query!(
                    "SELECT EXISTS(SELECT 1 FROM crews c JOIN drivers r ON r.id=c.driver_id
                    JOIN shifts ns ON ns.id={n} WHERE c.shift_id={sid} AND (NOT driver_assigned(r.employee_id,{n},c.available,c.until_min) OR vehicle_issue(c.bus_id,ns.service_date+c.available/1440,ns.service_date+(c.until_min-1)/1440) IS NOT NULL))"
                )
                .scalar::<bool>()
                .await?
                .unwrap_or(true);
                ensure(
                    !unavailable,
                    "Проверь назначение водителей и допуски автобусов на дату копирования",
                )?;
                db::query!("INSERT INTO trips(depot_id,shift_id,label,line_id,start_min,end_min,demand,fare)
                    SELECT {d},{n},label,line_id,start_min,end_min,demand,fare FROM trips WHERE shift_id={sid} ORDER BY id").insert().await?;
                db::query!("INSERT INTO crews(depot_id,shift_id,bus_id,driver_id,location,available,until_min,reserve,break_start,break_end)
                    SELECT {d},{n},bus_id,driver_id,location,available,until_min,reserve,break_start,break_end
                    FROM crews WHERE shift_id={sid} ORDER BY id").insert().await?;
                let overlap = db::query!("SELECT EXISTS(SELECT 1 FROM crews c JOIN shifts s ON c.shift_id=s.id
                    JOIN crews o ON (o.driver_id=c.driver_id OR o.bus_id=c.bus_id) AND o.shift_id<>s.id
                    JOIN shifts os ON os.id=o.shift_id WHERE s.id={n}
                    AND tsrange(s.service_date+c.available*interval '1 minute',s.service_date+c.until_min*interval '1 minute')
                    && tsrange(os.service_date+o.available*interval '1 minute',os.service_date+o.until_min*interval '1 minute'))")
                    .scalar::<bool>().await?.unwrap_or(true);
                ensure(!overlap, "Дежурства пересекаются с соседней сменой")?;
            }
            new
        }
        _ => unreachable!(),
    };
    ensure(id.is_some(), "Запись уже существует или выбранный ресурс недоступен")?;
    Ok(json!({"id":id}))
}
