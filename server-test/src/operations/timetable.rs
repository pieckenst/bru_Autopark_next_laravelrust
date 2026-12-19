use super::*;

async fn period(first: &str, last: &str) -> laravel::Result<()> {
    catalog::date_ok(first).await?;
    catalog::date_ok(last).await?;
    let valid = db::query!("SELECT {last}::text::date-{first}::text::date BETWEEN 0 AND 30")
        .scalar::<bool>()
        .await?
        .unwrap_or(false);
    ensure(valid, "Выбери период от 1 до 31 суток")
}

async fn validity(first: &str, last: &Option<String>, weekdays: i64) -> laravel::Result<()> {
    catalog::date_ok(first).await?;
    if let Some(last) = last {
        catalog::date_ok(last).await?;
        ensure(first <= last.as_str(), "Окончание действия раньше начала")?;
    }
    ensure((1..=127).contains(&weekdays), "Выбери хотя бы один день недели")
}

fn bounded(preview: Value) -> laravel::Result<Value> {
    ensure(
        preview["rows"].as_array().is_some_and(|rows| rows.len() <= 5000),
        "В периоде больше 5000 рейсов. Сократи диапазон дат.",
    )?;
    Ok(preview)
}

pub(crate) async fn preview(uid: i64, sid: i64, first: &str, last: &str, line: Option<i64>) -> laravel::Result<Value> {
    period(first, last).await?;
    let data = db::query!(
        "SELECT timetable_preview(d.id,{first}::text::date,{last}::text::date,{line}::bigint)
            || jsonb_build_object('revision',d.revision)
        FROM shifts s JOIN depots d ON d.id=s.depot_id JOIN live_access a ON a.depot_id=d.id
        WHERE s.id={sid} AND a.user_id={uid} AND 'dispatcher'=ANY(a.permissions)
            AND ({line}::bigint IS NULL OR EXISTS(SELECT 1 FROM lines WHERE id={line} AND depot_id=d.id))"
    )
    .scalar::<Value>()
    .await?
    .or_abort(404)?;
    bounded(data)
}

pub(super) async fn record(ctx: &Context, command: &Command) -> laravel::Result<Value> {
    let d = ctx.depot;
    let id = match command {
        Command::TimetableTemplate {
            template,
            line,
            label,
            start,
            end,
            demand,
            fare,
            first,
            last,
            weekdays,
        } => {
            text(label)?;
            interval(*start, *end)?;
            positive(*demand)?;
            positive(*fare)?;
            validity(first, last, *weekdays).await?;
            if let Some(id) = template {
                // Exceptions outside a changed validity interval remain recorded but do not apply.
                db::query!(
                    "UPDATE timetable_templates t SET line_id=l.id,label={label},start_min={start},end_min={end},
                        demand={demand},fare={fare},first_date={first}::text::date,last_date={last}::text::date,weekdays={weekdays}
                    FROM lines l WHERE t.id={id} AND t.depot_id={d} AND l.id={line} AND l.depot_id={d} AND t.geo_set IS NULL
                    RETURNING t.id"
                ).scalar::<i64>().await?
            } else {
                db::query!(
                    "INSERT INTO timetable_templates(depot_id,line_id,label,start_min,end_min,demand,fare,first_date,last_date,weekdays)
                    SELECT {d},id,{label},{start},{end},{demand},{fare},{first}::text::date,{last}::text::date,{weekdays}
                    FROM lines WHERE id={line} AND depot_id={d} RETURNING id"
                ).scalar::<i64>().await?
            }
        }
        Command::TimetableSeries {
            line,
            label,
            start,
            last_start,
            duration,
            headway,
            demand,
            fare,
            first,
            last,
            weekdays,
        } => {
            text(label)?;
            ensure(label.len() <= 494, "Обозначение ряда слишком длинное")?;
            ensure(
                (0..2880).contains(start)
                    && (*start..2880).contains(last_start)
                    && (1..=2880).contains(duration)
                    && (1..=2880).contains(headway)
                    && start + ((last_start - start) / headway) * headway + duration <= 2880,
                "Проверь время отправления, время в пути и интервал",
            )?;
            ensure((last_start - start) / headway < 250, "Не более 250 рейсов в одном ряду")?;
            positive(*demand)?;
            positive(*fare)?;
            validity(first, last, *weekdays).await?;
            let created = db::query!(
                "WITH departures AS (
                    SELECT m,{label}::text||' '||lpad((m/60)::text,2,'0')||':'||lpad((m%60)::text,2,'0') AS label
                    FROM generate_series({start}::int,{last_start}::int,{headway}::int) m
                ), added AS (
                    INSERT INTO timetable_templates(depot_id,line_id,label,start_min,end_min,demand,fare,first_date,last_date,weekdays)
                    SELECT {d},l.id,p.label,p.m,p.m+{duration},{demand},{fare},{first}::text::date,{last}::text::date,{weekdays}
                    FROM lines l CROSS JOIN departures p
                    WHERE l.id={line} AND l.depot_id={d} AND NOT EXISTS(
                        SELECT 1 FROM timetable_templates t JOIN departures e ON e.label=t.label
                        CROSS JOIN LATERAL (SELECT greatest(t.first_date,{first}::text::date) lo,
                            least(t.last_date,{last}::text::date) hi) bounds
                        WHERE t.depot_id={d} AND t.active AND (hi IS NULL OR lo<=hi) AND (
                            EXISTS (SELECT FROM timetable_exceptions x WHERE x.template_id=t.id AND x.included
                                AND x.service_date>=lo AND (hi IS NULL OR x.service_date<=hi)
                                AND ({weekdays}::int & (1 << (extract(isodow FROM x.service_date)::int-1)))<>0)
                            OR EXISTS (
                                -- Count weekly occurrences against exclusions without expanding an unbounded calendar.
                                SELECT FROM generate_series(0,6) offsets(n)
                                CROSS JOIN LATERAL (SELECT lo+n AS day,extract(isodow FROM lo+n)::int AS dow) slot
                                WHERE (t.weekdays & {weekdays}::int & (1 << (dow-1)))<>0
                                AND (hi IS NULL OR (day<=hi AND (hi-day)/7 >= (
                                    SELECT count(*) FROM timetable_exceptions x WHERE x.template_id=t.id AND NOT x.included
                                    AND x.service_date BETWEEN day AND hi AND extract(isodow FROM x.service_date)=dow
                                )))
                            )))
                    ORDER BY p.m RETURNING id
                ) SELECT count(*) FROM added"
            ).scalar::<i64>().await?.or_abort(500)?;
            ensure(
                created == (last_start - start) / headway + 1,
                "Маршрут недоступен или обозначения ряда пересекаются с действующими шаблонами",
            )?;
            return Ok(json!({"created":created}));
        }
        Command::TimetableActive { template, active } => {
            db::query!(
                "UPDATE timetable_templates SET active={active} WHERE id={template} AND depot_id={d} AND geo_set IS NULL RETURNING id"
            )
            .scalar::<i64>()
            .await?
        }
        Command::TimetableException { template, date, mode } => {
            catalog::date_ok(date).await?;
            ensure(
                matches!(mode.as_str(), "include" | "exclude" | "normal"),
                "Проверь вид исключения",
            )?;
            let allowed = db::query!(
                "SELECT EXISTS(SELECT 1 FROM timetable_templates WHERE depot_id={d} AND id={template} AND geo_set IS NULL
                    AND ({mode}::text='normal' OR ({date}::text::date>=first_date
                        AND (last_date IS NULL OR {date}::text::date<=last_date))))"
            )
            .scalar::<bool>()
            .await?
            .unwrap_or(false);
            ensure(allowed, "Дата вне периода действия или шаблон недоступен")?;
            if mode == "normal" {
                db::query!(
                    "DELETE FROM timetable_exceptions WHERE depot_id={d} AND template_id={template}
                    AND service_date={date}::text::date"
                )
                .delete()
                .await?;
            } else {
                let included = mode == "include";
                db::query!(
                    "INSERT INTO timetable_exceptions(depot_id,template_id,service_date,included)
                    VALUES({d},{template},{date}::text::date,{included})
                    ON CONFLICT(template_id,service_date) DO UPDATE SET included=excluded.included"
                )
                .insert()
                .await?;
            }
            Some(*template)
        }
        Command::TimetableGenerate { first, last, line } => return generate(ctx, first, last, *line).await,
        _ => unreachable!(),
    };
    ensure(id.is_some(), "Шаблон или маршрут недоступен")?;
    Ok(json!({"id":id}))
}

async fn generate(ctx: &Context, first: &str, last: &str, line: Option<i64>) -> laravel::Result<Value> {
    period(first, last).await?;
    let Context { depot: d, uid, sid, .. } = *ctx;
    if let Some(line) = line {
        let own = db::query!("SELECT EXISTS(SELECT 1 FROM lines WHERE id={line} AND depot_id={d})")
            .scalar::<bool>()
            .await?
            .unwrap_or(false);
        ensure(own, "Маршрут недоступен")?;
    }
    let preview = bounded(
        db::query!("SELECT timetable_preview({d},{first}::text::date,{last}::text::date,{line}::bigint)")
            .scalar::<Value>()
            .await?
            .or_abort(500)?,
    )?;
    ensure(
        preview["conflicts"].as_u64() == Some(0),
        "Есть конфликты расписания. Проверь предпросмотр.",
    )?;
    let rows = &preview["rows"];
    let created = preview["new"].as_u64().or_abort(500)?;
    let mut run = None;
    if created > 0 {
        let id = db::query!(
            "INSERT INTO timetable_runs(depot_id,source_shift,actor,first_date,last_date)
            VALUES({d},{sid},{uid},{first}::text::date,{last}::text::date) RETURNING id"
        )
        .scalar::<i64>()
        .await?
        .or_abort(500)?;
        db::query!(
            "INSERT INTO shifts(depot_id,service_date,prep)
            SELECT DISTINCT {d},p.day,s.prep FROM jsonb_to_recordset({rows}) p(day date,status text)
            CROSS JOIN shifts s WHERE s.id={sid} AND p.status='new'
            ON CONFLICT(depot_id,service_date) DO NOTHING"
        )
        .insert()
        .await?;
        db::query!("INSERT INTO trips(depot_id,shift_id,label,line_id,start_min,end_min,demand,fare,timetable_template_id,timetable_run_id)
            SELECT {d},s.id,p.label,p.line_id,p.start_min,p.end_min,p.demand,p.fare,p.template_id,{id}
            FROM jsonb_to_recordset({rows}) p(day date,status text,label text,line_id bigint,start_min int,end_min int,demand int,fare bigint,template_id bigint)
            JOIN shifts s ON s.depot_id={d} AND s.service_date=p.day WHERE p.status='new'
            ORDER BY p.day,p.start_min,p.template_id").insert().await?;
        run = Some(id);
    }
    Ok(json!({"run":run,"created":created,"existing":preview["existing"],"new_shifts":preview["new_shifts"]}))
}
