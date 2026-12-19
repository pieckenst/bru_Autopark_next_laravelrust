use super::*;
use crate::planning::Provenance;
use std::collections::HashSet;

pub(super) async fn evidence(data: Option<&Provenance>) -> laravel::Result<Option<Value>> {
    let Some(data) = data else { return Ok(None) };
    text(&data.source)?;
    let date = &data.retrieved;
    catalog::date_ok(date).await?;
    ensure(
        db::query!("SELECT {date}::text::date<=current_date")
            .scalar::<bool>()
            .await?
            == Some(true),
        "Дата получения не может быть в будущем",
    )?;
    Ok(Some(json!(data)))
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Geometry {
    #[serde(rename = "type")]
    kind: String,
    coordinates: Vec<[f64; 2]>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Schedule {
    days: i64,
    minutes: Vec<i64>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Direction {
    external_id: String,
    code: String,
    source: String,
    stops: Vec<String>,
    schedules: Vec<Schedule>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Point {
    stop: i64,
    arrival: i64,
    departure: i64,
    meters: i64,
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    Stop {
        stop: i64,
        code: String,
        latitude: Option<f64>,
        longitude: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        provenance: Option<Provenance>,
        address: Option<String>,
        zone: Option<String>,
        accessible: Option<bool>,
    },
    Edition {
        line: i64,
        starts: String,
        ends: String,
        detour: bool,
        reason: String,
        meters: i64,
        points: Vec<Point>,
        #[serde(skip_serializing_if = "Option::is_none")]
        duration_min: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        provenance: Option<Provenance>,
        #[serde(skip_serializing_if = "Option::is_none")]
        geometry: Option<Geometry>,
    },
    Import {
        schema: i64,
        version: String,
        retrieved: String,
        routes: Vec<Direction>,
    },
    Discard {
        batch: i64,
    },
    Publish {
        batch: i64,
        external_id: String,
        names: Vec<String>,
        meters: i64,
        duration: Option<i64>,
        demand: Option<i64>,
        fare: Option<i64>,
        first: Option<String>,
        last: Option<String>,
    },
}
fn validate(routes: &[Direction]) -> laravel::Result<()> {
    let mut ids = HashSet::new();
    ensure((1..=200).contains(&routes.len()), "Нужно от 1 до 200 направлений")?;
    for r in routes {
        for s in [&r.code, &r.external_id, &r.source] {
            text(s)?;
        }
        ensure(
            r.source.starts_with("https://")
                && r.source.len() > 8
                && ids.insert(r.external_id.trim())
                && (2..=150).contains(&r.stops.len()),
            "Проверь ссылку, повтор кода направления и число остановок",
        )?;
        for s in &r.stops {
            text(s)?;
        }
        let mut used = 0;
        for times in &r.schedules {
            ensure(
                (1..=127).contains(&times.days)
                    && (used & times.days) == 0
                    && (1..=300).contains(&times.minutes.len())
                    && times.minutes.iter().all(|m| (0..2880).contains(m))
                    && times.minutes.windows(2).all(|p| p[0] < p[1]),
                "Проверь дни, порядок и дубликаты отправлений",
            )?;
            used |= times.days;
        }
    }
    Ok(())
}
pub(super) async fn install_mogilev(ctx: &Context) -> laravel::Result<i64> {
    let mut snapshot: Value = serde_json::from_str(include_str!("../../database/data/mogilev-20261217.json"))?;
    snapshot["action"] = json!("import");
    let change = serde_json::from_value(snapshot)?;
    let batch = record(ctx, &change).await?["id"].as_i64().or_abort(500)?;
    let d = ctx.depot;
    // Keep repeated stops in each journey. The editable directory is keyed by name, not by platform.
    db::query!(
        "INSERT INTO stops(depot_id,name)
        SELECT DISTINCT i.depot_id,n.name FROM network_imports i
        CROSS JOIN LATERAL jsonb_array_elements(i.routes) r
        CROSS JOIN LATERAL jsonb_array_elements_text(r->'stops') n(name)
        WHERE i.depot_id={d} AND i.id={batch} ORDER BY n.name"
    )
    .insert()
    .await?;
    Ok(batch)
}

pub(super) async fn record(ctx: &Context, change: &Change) -> laravel::Result<Value> {
    use Change::*;
    let Context { depot: d, uid, .. } = *ctx;
    let id = match change {
        Stop {
            stop,
            code,
            latitude,
            longitude,
            provenance,
            address,
            zone,
            accessible,
        } => {
            text(code)?;
            for s in [address, zone].into_iter().flatten() {
                text(s)?;
            }
            ensure(
                matches!((latitude, longitude), (None, None))
                    || matches!((latitude,longitude),(Some(a),Some(b)) if a.abs()<=90. && b.abs()<=180.),
                "Проверь пару координат WGS84",
            )?;
            ensure(
                latitude.is_some() || provenance.is_none(),
                "Укажи координаты для источника",
            )?;
            let source = evidence(provenance.as_ref()).await?;
            let code = code.trim().to_uppercase();
            db::query!("UPDATE stops SET code={code},latitude={latitude},longitude={longitude},provenance={source},address={address},zone={zone},accessible={accessible}
                WHERE id={stop} AND depot_id={d} AND NOT EXISTS(SELECT FROM stops WHERE id<>{stop} AND depot_id={d} AND code={code}) RETURNING id")
                .scalar::<i64>().await?
        }
        Edition {
            line,
            starts,
            ends,
            detour,
            reason,
            meters,
            points,
            duration_min,
            geometry,
            provenance,
        } => {
            let source = evidence(provenance.as_ref()).await?;
            if let Some(path) = geometry {
                ensure(source.is_some(), "Укажи источник, дату получения и качество геометрии")?;
                ensure(
                    path.kind == "LineString"
                        && (2..=2000).contains(&path.coordinates.len())
                        && path.coordinates.iter().all(|[x, y]| x.abs() <= 180. && y.abs() <= 90.)
                        && path.coordinates.windows(2).any(|p| p[0] != p[1]),
                    "Нужен GeoJSON LineString из 2–2000 точек WGS84 в порядке долгота, широта",
                )?;
            }
            let shape = geometry.as_ref().map(|g| json!(g));
            catalog::date_ok(starts).await?;
            catalog::date_ok(ends).await?;
            text(reason)?;
            positive(*meters)?;
            ensure(
                starts <= ends && points.len() <= 148,
                "Проверь срок действия и число остановок",
            )?;
            let endpoints = db::query!(
                "SELECT jsonb_build_array(origin,destination) FROM line_details WHERE id={line} AND depot_id={d}"
            )
            .scalar::<Value>()
            .await?
            .or_abort(422)?;
            let mut last = endpoints[0].as_i64().or_abort(422)?;
            let (mut offset, mut distance) = (0, 0);
            for p in points {
                ensure(
                    last != p.stop
                        && offset < p.arrival
                        && p.arrival <= p.departure
                        && p.departure < 2880
                        && p.meters > distance
                        && p.meters < *meters,
                    "Нарушена последовательность остановок, времени или расстояния",
                )?;
                (last, offset, distance) = (p.stop, p.departure, p.meters);
            }
            ensure(endpoints[1] != last, "Повтор конечной остановки")?;
            ensure(
                duration_min.is_none_or(|m| m > offset && m <= 2880),
                "Прибытие на конечную должно быть позже последней промежуточной остановки",
            )?;
            let nodes = json!(points);
            db::query!("INSERT INTO route_editions(depot_id,line_id,actor,starts,ends,detour,reason,meters,points,last_offset,duration_min,provenance,geometry)
                SELECT {d},{line},{uid},{starts}::text::date,{ends}::text::date,{detour},{reason},{meters},{nodes},{offset},{duration_min},{source},{shape}
                WHERE NOT EXISTS(SELECT FROM jsonb_to_recordset({nodes}) p(stop bigint)
                   LEFT JOIN stops s ON s.id=p.stop AND s.depot_id={d} WHERE s.id IS NULL)
                ON CONFLICT DO NOTHING RETURNING id").scalar::<i64>().await?
        }
        Import {
            schema,
            version,
            retrieved,
            routes,
        } => {
            ensure(*schema == 1, "Поддерживается формат сети версии 1")?;
            text(version)?;
            catalog::date_ok(retrieved).await?;
            validate(routes)?;
            let routes = json!(routes);
            ensure(routes.to_string().len() <= 500_000, "Раздели файл на пакеты до 500 КБ")?;
            db::query!("INSERT INTO network_imports(depot_id,actor,version,retrieved,routes,fingerprint)
                VALUES({d},{uid},{version},{retrieved}::text::date,{routes},encode(sha256(convert_to({routes}::jsonb::text,'UTF8')),'hex'))
                ON CONFLICT DO NOTHING RETURNING id").scalar::<i64>().await?
        }
        Discard { batch } => {
            db::query!(
                "DELETE FROM network_imports i WHERE id={batch} AND depot_id={d}
            AND NOT EXISTS(SELECT FROM network_promotions p WHERE p.batch=i.id) RETURNING id"
            )
            .scalar::<i64>()
            .await?
        }
        Publish {
            batch,
            external_id,
            names,
            meters,
            duration,
            demand,
            fare,
            first,
            last,
        } => {
            let allowed = db::query!(
                "SELECT 'dispatcher'=ANY(permissions) FROM live_access WHERE user_id={uid} AND depot_id={d}"
            )
            .scalar::<bool>()
            .await?;
            if allowed != Some(true) {
                laravel::abort!(403, "Для публикации нужны также права диспетчера")
            }
            text(external_id)?;
            positive(*meters)?;
            let row = db::query!(
                "SELECT r FROM network_imports i,jsonb_array_elements(i.routes) r WHERE i.depot_id={d}
                AND i.id={batch} AND r->>'external_id'={external_id} AND NOT EXISTS(
                    SELECT FROM network_promotions p WHERE p.batch=i.id AND p.external_id={external_id})"
            )
            .scalar::<Value>()
            .await?
            .or_abort(422)?;
            let r: Direction = serde_json::from_value(row)?;
            ensure(names.len() == r.stops.len(), "Проверь число остановок")?;
            let calendar = match (duration, demand, fare, first, last) {
                (None, None, None, None, None) if r.schedules.is_empty() => None,
                (Some(duration), Some(demand), Some(fare), Some(first), Some(last)) if !r.schedules.is_empty() => {
                    for n in [duration, demand, fare] {
                        positive(*n)?;
                    }
                    catalog::date_ok(first).await?;
                    catalog::date_ok(last).await?;
                    ensure(
                        first <= last
                            && r.schedules
                                .iter()
                                .all(|t| t.minutes.last().is_some_and(|m| m + duration <= 2880)),
                        "Проверь календарь и длительность до 48:00",
                    )?;
                    Some((duration, demand, fare, first, last))
                }
                _ => laravel::abort!(422, "Проверь параметры календаря и наличие отправлений в пакете"),
            };
            for s in names {
                text(s)?;
                ensure(s == s.trim(), "Убери пробелы по краям названия")?;
            }
            ensure(
                names.windows(2).all(|p| p[0] != p[1]),
                "Уточни площадки одноимённых соседних остановок",
            )?;
            let names = json!(names);
            db::query!(
                "INSERT INTO stops(depot_id,name) SELECT DISTINCT {d},value FROM jsonb_array_elements_text({names})
                ON CONFLICT(depot_id,name) DO NOTHING"
            )
            .insert()
            .await?;
            let path = db::query!(
                "SELECT jsonb_agg(s.id ORDER BY n) FROM jsonb_array_elements_text({names}) WITH ORDINALITY p(value,n)
                JOIN stops s ON s.name=p.value AND s.depot_id={d}"
            )
            .scalar::<Value>()
            .await?
            .or_abort(422)?;
            let code = r.code;
            let duplicate = db::query!(
                "SELECT EXISTS(SELECT FROM line_details WHERE depot_id={d} AND code={code} AND to_jsonb(path)={path})"
            )
            .scalar::<bool>()
            .await?;
            ensure(duplicate == Some(false), "Маршрут с таким путём уже есть в реестре")?;
            let added = catalog::record(
                ctx,
                &Command::Line {
                    code,
                    path: serde_json::from_value(path)?,
                    meters: *meters,
                },
            )
            .await?;
            let line = added["id"].as_i64().or_abort(422)?;
            db::query!("INSERT INTO network_promotions(depot_id,batch,external_id,line_id) VALUES({d},{batch},{external_id},{line})").insert().await?;
            if let Some((duration, demand, fare, first, last)) = calendar {
                let times = json!(r.schedules);
                db::query!("INSERT INTO timetable_templates(depot_id,line_id,label,start_min,end_min,demand,fare,first_date,last_date,weekdays)
                SELECT {d},{line},'МГ-'||{line}::bigint::text||'-'||m::text,m,m+{duration}::int,{demand},{fare},{first}::text::date,{last}::text::date,bit_or(days)
                FROM jsonb_to_recordset({times}) t(days int,minutes jsonb),LATERAL
                (SELECT value::int AS m FROM jsonb_array_elements_text(minutes)) dep GROUP BY m ORDER BY m").insert().await?;
            }
            Some(line)
        }
    };
    ensure(
        id.is_some(),
        "Запись недоступна, повторяется или пересекается с действующей версией",
    )?;
    Ok(json!({"id":id}))
}
