use super::*;
use std::collections::HashSet;

#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    Upload {
        bundle: String,
        part: i64,
        total: i64,
        chunk: String,
        signature: String,
    },
    Discard {
        bundle: String,
    },
    Complete {
        bundle: String,
    },
    Import {
        manifest: Value,
        features: Vec<Value>,
        checksum: Option<String>,
    },
    Check {
        id: i64,
    },
    Approve {
        id: i64,
    },
    Activate {
        id: i64,
    },
    Restore {
        id: i64,
    },
    Archive {
        id: i64,
    },
    Reject {
        id: i64,
    },
}

impl Change {
    pub fn permission(&self) -> &'static str {
        match self {
            Self::Discard { .. }
            | Self::Upload { .. }
            | Self::Complete { .. }
            | Self::Import { .. }
            | Self::Check { .. } => "catalog",
            _ => "admin",
        }
    }

    pub fn changes_planning(&self) -> bool {
        matches!(
            self,
            Self::Activate { .. } | Self::Restore { .. } | Self::Archive { .. }
        )
    }
}

// Audit and idempotency keys identify the request without keeping a second copy of the geometry.
pub(super) async fn audit(payload: &Value) -> laravel::Result<Value> {
    ensure(
        serde_json::to_vec(payload)?.len() <= 1_500_000,
        "Операция превышает 1,5 МБ. Используй загрузку частями",
    )?;
    let digest = db::query!("SELECT encode(sha256(convert_to({payload}::jsonb::text,'UTF8')),'hex')")
        .scalar::<String>()
        .await?
        .or_abort(500)?;
    let mut compact = payload.clone();
    if let Some(obj) = compact["change"].as_object_mut() {
        obj.remove("chunk");
        obj.remove("features");
        obj.remove("manifest");
        obj.insert("digest".into(), json!(digest));
    }
    Ok(compact)
}

fn field<'a>(v: &'a Value, k: &str) -> laravel::Result<&'a str> {
    let val = v[k].as_str().or_abort(422)?;
    text(val)?;
    Ok(val)
}

fn coordinate(pair: &Value) -> bool {
    pair.as_array().is_some_and(|p| {
        p.len() == 2 && p[0].as_f64().is_some_and(|n| n.abs() <= 180.) && p[1].as_f64().is_some_and(|n| n.abs() <= 90.)
    })
}

fn structure(kind: &str, f: &Value, replay: bool) -> laravel::Result<()> {
    let g = &f["geometry"];
    let coordinates = &g["coordinates"];
    if kind == "stops" {
        ensure(g["type"] == "Point" && coordinate(coordinates), "Нужна точка WGS84")?;
        field(f, "direction")?;
    } else if matches!(kind, "routes" | "matrix") {
        ensure(
            g["type"] == "LineString"
                && coordinates.as_array().is_some_and(|p| {
                    (2..=2000).contains(&p.len()) && p.iter().all(coordinate) && p.windows(2).any(|w| w[0] != w[1])
                }),
            "Проверь геометрию LineString",
        )?;
    } else {
        ensure(g.is_null(), "Геометрия задаётся для платформ, трасс и переездов")?;
    }
    if matches!(kind, "matrix" | "depots" | "restrictions") {
        field(f, "from")?;
        field(f, "to")?;
    }
    if kind == "routes" {
        ensure(
            (replay && f.get("duration_min").is_none())
                || f["duration_min"].as_i64().is_some_and(|m| (1..=2880).contains(&m)),
            "Укажи полную продолжительность до конечной, от 1 до 2880 минут",
        )?;
        ensure(
            f["path"]
                .as_array()
                .is_some_and(|p| (2..=150).contains(&p.len()) && p.iter().all(Value::is_string))
                && f["points"].as_array().is_some_and(|p| {
                    p.iter().all(|v| {
                        ["stop", "meters", "arrival", "departure"]
                            .iter()
                            .all(|k| v[*k].is_i64())
                    })
                }),
            "Нужны последовательность платформ и промежуточные времена",
        )?;
    }
    let numeric: &[&str] = match kind {
        "stops" => &["stop"],
        "routes" => &["line", "meters"],
        "schedules" => &["line", "start", "end", "demand", "fare", "weekdays"],
        "matrix" => &["seconds", "meters"],
        "depots" => &["yard"],
        _ => &[],
    };
    ensure(
        numeric.iter().all(|k| f[*k].is_i64()),
        "Нужны целочисленные реквизиты объекта",
    )
}

// Only the additive platform workflow carries this marker. Ordinary imports and
// historical exports retain their original semantics.
async fn check_platform_merge(ctx: &Context, manifest: &Value, entries: &Value) -> laravel::Result<()> {
    let Some(marker) = manifest["routing"].get("platform_merge") else {
        return Ok(());
    };
    let d = ctx.depot;
    let sid = ctx.sid;
    ensure(
        marker == 1
            && manifest["routing"]["depot"] == d
            && manifest["kind"] == "stops"
            && manifest["quality"] == "estimate"
            && manifest["starts"] == manifest["ends"],
        "Проверь парк, период и качество сводного набора платформ",
    )?;
    let valid = db::query!(
        "WITH input AS (SELECT {manifest}::jsonb AS m), base AS (
          SELECT g.id,g.checksum,g.version,g.manifest->>'retrieved' AS received FROM geo_sets g,input
          WHERE g.depot_id={d} AND g.kind='stops' AND g.coverage @> (m->>'starts')::date
        ), items AS (SELECT value AS body,value->>'id' AS key FROM jsonb_array_elements({entries}::jsonb)),
        original AS (SELECT f.key,f.body FROM geo_features f JOIN base ON base.id=f.dataset),
        additions AS (SELECT i.body AS f FROM items i LEFT JOIN original o USING(key) WHERE o.key IS NULL),
        paths AS (
          SELECT l.id,e.id AS edition,CASE WHEN e.id IS NULL THEN p.stops ELSE
            ARRAY[p.stops[1]] || ARRAY(SELECT (v->>'stop')::bigint FROM jsonb_array_elements(e.points) v)
                || ARRAY[p.stops[cardinality(p.stops)]] END AS path
          FROM lines l JOIN shifts s ON s.depot_id=l.depot_id AND s.id={sid}
          CROSS JOIN LATERAL route_edition(l.id,s.service_date) e
          CROSS JOIN LATERAL (SELECT array_agg(stop_id ORDER BY ordinal) AS stops FROM line_stops WHERE line_id=l.id) p
          WHERE l.depot_id={d})
        SELECT EXISTS(SELECT FROM shifts WHERE id={sid} AND depot_id={d} AND service_date=(m->>'starts')::date)
          AND (m->'parent'->>'checksum') IS NOT DISTINCT FROM (SELECT checksum FROM base)
          AND (m->'parent'->>'version') IS NOT DISTINCT FROM (SELECT version FROM base)
          AND NOT EXISTS(SELECT FROM original o LEFT JOIN items i USING(key) WHERE i.body IS DISTINCT FROM o.body)
          AND EXISTS(SELECT FROM additions)
          AND m->>'retrieved'=greatest((SELECT received FROM base),
              (SELECT max(f->'observation'->>'received') FROM additions))
          AND NOT EXISTS(SELECT FROM items WHERE body->'line' IS NOT NULL AND body->'ordinal' IS NOT NULL
              GROUP BY body->'line',body->'edition',body->'ordinal' HAVING count(*)>1)
          AND NOT EXISTS(SELECT FROM additions GROUP BY f->'line',f->'ordinal' HAVING count(*)>1)
          AND NOT EXISTS(SELECT FROM additions GROUP BY f->'observation'->>'id' HAVING count(*)>1)
          AND NOT EXISTS(SELECT FROM additions
            LEFT JOIN paths p ON p.id::text=f->>'line'
            LEFT JOIN geo_osm_stops n ON n.depot_id={d} AND 'node/'||n.node_id=f->'observation'->>'id'
              AND to_char(n.observed_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')=f->'observation'->>'at'
            WHERE p.id IS NULL OR to_jsonb(p.id) IS DISTINCT FROM f->'line' OR to_jsonb(p.edition) IS DISTINCT FROM f->'edition'
              OR NOT EXISTS(SELECT FROM unnest(p.path) WITH ORDINALITY a(stop,ord)
                WHERE to_jsonb(ord)=f->'ordinal' AND to_jsonb(stop)=f->'stop')
              OR n.node_id IS NULL OR n.geometry IS DISTINCT FROM f->'geometry'
              OR n.name IS DISTINCT FROM f->'observation'->>'name'
              OR to_char(n.received_at AT TIME ZONE 'UTC','YYYY-MM-DD') IS DISTINCT FROM f->'observation'->>'received')
          FROM input"
    )
    .scalar::<bool>()
    .await?;
    ensure(
        valid == Some(true),
        "Проверь базовую версию, дату смены, порядок остановок и исходные узлы. Нельзя удалять или менять позиции исходной сети.",
    )
}

async fn load(
    ctx: &Context,
    manifest: &Value,
    features: &[Value],
    checksum: &Option<String>,
) -> laravel::Result<Value> {
    let d = ctx.depot;
    let uid = ctx.uid;
    let kind = field(manifest, "kind")?;
    ensure(
        matches!(
            kind,
            "stops" | "matrix" | "depots" | "routes" | "schedules" | "restrictions"
        ) && manifest["format"] == 1,
        "Проверь слой и версию формата",
    )?;
    for k in ["source", "license", "version"] {
        field(manifest, k)?;
    }
    for k in ["retrieved", "starts", "ends"] {
        catalog::date_ok(field(manifest, k)?).await?;
    }
    let retrieved = field(manifest, "retrieved")?;
    ensure(
        field(manifest, "starts")? <= field(manifest, "ends")?
            && db::query!("SELECT {retrieved}::text::date<=current_date")
                .scalar::<bool>()
                .await?
                == Some(true),
        "Проверь даты получения и действия",
    )?;
    ensure(
        matches!(manifest["quality"].as_str(), Some("verified" | "estimate")) && manifest["routing"].is_object(),
        "Проверь качество и параметры маршрутизации",
    )?;
    if kind == "matrix" {
        ensure(
            manifest["routing"]["profile"] == "bus",
            "Для матрицы нужен профиль автобуса",
        )?;
        for k in ["provider", "profile", "graph"] {
            field(&manifest["routing"], k)?;
        }
    }
    ensure(
        !features.is_empty() && features.len() <= 25000,
        "В наборе должно быть от 1 до 25000 объектов",
    )?;
    // A pre-duration export may only identify the original immutable set.
    // geo_load recomputes the digest over the full manifest and all sorted objects.
    let replay = if kind == "routes" && features.iter().any(|f| f.get("duration_min").is_none()) {
        db::query!("SELECT EXISTS(SELECT FROM geo_sets WHERE depot_id={d} AND kind='routes' AND manifest={manifest} AND checksum={checksum}::text)")
            .scalar::<bool>().await? == Some(true)
    } else {
        false
    };
    let mut ids = HashSet::new();
    for f in features {
        ensure(ids.insert(field(f, "id")?), "Повтор идентификатора объекта")?;
        structure(kind, f, replay)?;
    }
    let entries = json!(features);
    if manifest["routing"].get("platform_merge").is_some()
        && db::query!("SELECT NOT EXISTS(SELECT FROM geo_sets WHERE depot_id={d} AND manifest={manifest}::jsonb)")
            .scalar::<bool>()
            .await?
            == Some(true)
    {
        check_platform_merge(ctx, manifest, &entries).await?;
    }
    let id = db::query!("SELECT geo_load({d},{uid},{manifest},{entries},{checksum}::text)")
        .scalar::<i64>()
        .await?
        .or_abort(500)?;
    ensure(id != -1, "Контрольная сумма не совпадает")?;
    if id == 0 {
        laravel::abort!(409, "Версия уже занята другим содержимым")
    }
    Ok(json!({"dataset":id}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Bundle {
    manifest: Value,
    checksum: Option<String>,
    features: Vec<Value>,
}

async fn complete(ctx: &Context, bundle: &str) -> laravel::Result<Value> {
    let d = ctx.depot;
    let uid = ctx.uid;
    if let Some(id) = db::query!(
        "SELECT dataset FROM geo_uploads WHERE depot_id={d} AND actor={uid} AND bundle={bundle} AND dataset IS NOT NULL"
    )
    .scalar::<i64>()
    .await?
    {
        return Ok(json!({"dataset":id}));
    }
    let body = db::query!("SELECT coalesce(geo_assemble({d},{uid},{bundle}),'')")
        .scalar::<String>()
        .await?
        .or_abort(500)?;
    ensure(
        !body.is_empty(),
        "Не все части получены или контрольная сумма пакета не совпадает",
    )?;
    ensure(
        body.len() <= 24_000_000,
        "Пакет превышает 24 МБ после преобразования в JSON",
    )?;
    let Ok(data) = serde_json::from_str::<Bundle>(&body) else {
        laravel::abort!(422, "Проверь структуру пакета")
    };
    let result = load(ctx, &data.manifest, &data.features, &data.checksum).await?;
    let id = result["dataset"].as_i64().or_abort(500)?;
    db::query!("UPDATE geo_uploads SET dataset={id},receipts=ARRAY(
      SELECT encode(sha256(convert_to(payload,'UTF8')),'hex') FROM geo_parts
      WHERE depot_id={d} AND actor={uid} AND bundle={bundle} ORDER BY part) WHERE depot_id={d} AND actor={uid} AND bundle={bundle}")
        .update()
        .await?;
    db::query!("DELETE FROM geo_parts WHERE depot_id={d} AND actor={uid} AND bundle={bundle}")
        .delete()
        .await?;
    Ok(result)
}

pub(super) async fn record(ctx: &Context, change: &Change) -> laravel::Result<Value> {
    use Change::*;
    let d = ctx.depot;
    let uid = ctx.uid;
    let (id, allowed, next): (&i64, &[&str], &str) = match change {
        Upload {
            bundle,
            part,
            total,
            chunk,
            signature,
        } => {
            ensure(
                db::query!("SELECT geo_stage({d},{uid},{bundle},{part},{total},{chunk},{signature})")
                    .scalar::<bool>()
                    .await?
                    == Some(true),
                "Проверь номер, размер, контрольную сумму части и лимит открытых пакетов",
            )?;
            return Ok(json!({"received":part,"total":total}));
        }
        Discard { bundle } => {
            let removed = db::query!(
                "DELETE FROM geo_uploads WHERE depot_id={d} AND actor={uid}
                 AND bundle={bundle} AND dataset IS NULL RETURNING true"
            )
            .scalar::<bool>()
            .await?;
            ensure(removed == Some(true), "Пакет уже собран или недоступен")?;
            return Ok(json!({"discarded":true}));
        }
        Complete { bundle } => return complete(ctx, bundle).await,
        Import {
            manifest,
            features,
            checksum,
        } => return load(ctx, manifest, features, checksum).await,
        Check { id } => (id, &["loaded", "checked"], "checked"),
        Approve { id } => (id, &["checked"], "approved"),
        Activate { id } => (id, &["checked", "approved"], "active"),
        Restore { id } => (id, &["archived"], "active"),
        Archive { id } => (id, &["active"], "archived"),
        Reject { id } => (id, &["loaded", "checked", "approved"], "rejected"),
    };
    let current = db::query!("SELECT state FROM geo_sets WHERE depot_id={d} AND id={id} FOR UPDATE")
        .scalar::<String>()
        .await?
        .or_abort(404)?;
    ensure(
        allowed.contains(&current.as_str()),
        "Переход из текущего состояния недоступен",
    )?;
    let mut issues = json!([]);
    if next == "archived" {
        ensure(
            db::query!("SELECT geo_retire({id},{uid})").scalar::<bool>().await? == Some(true),
            "Сначала архивируй зависимые слои на этот период",
        )?;
        return Ok(json!({"dataset":id,"state":next,"issues":issues}));
    } else if next != "rejected" && next != "active" {
        issues = db::query!("SELECT geo_issues({id})")
            .scalar::<Value>()
            .await?
            .or_abort(500)?;
        let valid = issues.as_array().is_some_and(Vec::is_empty);
        ensure(
            valid || next == "checked",
            "Изменились зависимости. Проверь совместимость версий",
        )?;
        db::query!("UPDATE geo_sets SET validation=jsonb_build_object('issues',{issues}::jsonb,'at',now(),'actor',{uid}::bigint) WHERE id={id}").update().await?;
        if !valid {
            return Ok(json!({"dataset":id,"state":current,"issues":issues}));
        }
    }
    if next == "active" {
        if let Some(pack) = db::query!(
            "SELECT jsonb_build_object('manifest',manifest,'entries',ARRAY(SELECT body FROM geo_features WHERE dataset={id}))
             FROM geo_sets WHERE id={id} AND depot_id={d} AND jsonb_exists(manifest->'routing','platform_merge')"
        ).scalar::<Value>().await? {
            check_platform_merge(ctx,&pack["manifest"],&pack["entries"]).await?;
            ensure(db::query!("SELECT NOT EXISTS(SELECT FROM geo_sets g JOIN geo_sets t ON t.id={id}
                WHERE g.depot_id={d} AND g.kind='stops' AND g.coverage @> t.starts AND g.manifest->>'quality'='verified')")
                .scalar::<bool>().await?==Some(true),"Оценочная версия не может заменить проверенные платформы")?;
        }
        let compatible = db::query!("SELECT geo_publish({id},{uid})").scalar::<bool>().await?;
        ensure(
            compatible == Some(true),
            "Версия несовместима с действующими наборами. Проверь платформы и даты",
        )?;
    } else {
        db::query!("UPDATE geo_sets SET state={next} WHERE id={id}")
            .update()
            .await?;
        db::query!("INSERT INTO geo_events(dataset,actor,state) VALUES({id},{uid},{next})")
            .insert()
            .await?;
    }
    Ok(json!({"dataset":id,"state":next,"issues":issues}))
}
