use super::*;
use std::collections::HashSet;

#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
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
            Self::Import { .. } | Self::Check { .. } => "catalog",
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
    let digest = db::query!("SELECT encode(sha256(convert_to({payload}::jsonb::text,'UTF8')),'hex')")
        .scalar::<String>()
        .await?
        .or_abort(500)?;
    let mut compact = payload.clone();
    if let Some(obj) = compact["change"].as_object_mut() {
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

fn structure(kind: &str, f: &Value) -> laravel::Result<()> {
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
        !features.is_empty() && features.len() <= 5000,
        "В наборе должно быть от 1 до 5000 объектов",
    )?;
    let mut ids = HashSet::new();
    for f in features {
        ensure(ids.insert(field(f, "id")?), "Повтор идентификатора объекта")?;
        structure(kind, f)?;
    }
    let entries = json!(features);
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

// A road shape must visit the declared stop positions in order. Never snap to the
// opposite platform or infer a missing section from the coordinates.
async fn validate_positions(id: i64, issues: &mut Value) -> laravel::Result<()> {
    let rows = db::query!("SELECT to_jsonb(ARRAY(SELECT jsonb_build_object('id',f.key,'shape',f.body->'geometry'->'coordinates',
        'verified',g.manifest->>'quality'='verified' AND a.manifest->>'quality'<>'verified',
        'positions',ARRAY(SELECT p.body->'geometry'->'coordinates'
            FROM jsonb_array_elements_text(CASE WHEN g.kind='routes' THEN f.body->'path' ELSE jsonb_build_array(f.body->'from',f.body->'to') END)
                WITH ORDINALITY point(key,n)
            JOIN geo_features p ON p.dataset=a.id AND p.key=point.key ORDER BY point.n))
        FROM geo_sets g JOIN geo_features f ON f.dataset=g.id JOIN geo_sets a ON a.depot_id=g.depot_id AND a.kind='stops' AND a.state='active'
        WHERE g.id={id} AND g.kind IN ('matrix','routes')))")
        .scalar::<Value>().await?.or_abort(500)?;
    for row in rows.as_array().or_abort(500)? {
        let shape = row["shape"].as_array().or_abort(422)?;
        let points = row["positions"].as_array().or_abort(422)?;
        let mut path = shape.iter();
        let same = |a: &Value, b: &Value| a[0].as_f64() == b[0].as_f64() && a[1].as_f64() == b[1].as_f64();
        let valid = points.len() >= 2
            && same(&points[0], &shape[0])
            && same(points.last().unwrap(), shape.last().unwrap())
            && points.iter().all(|p| path.any(|v| same(p, v)));
        let problem = if !valid {
            "Трасса должна проходить через позиции остановок по порядку, включая начало и конец"
        } else if row["verified"] == true {
            "Для проверенной трассы нужны проверенные позиции"
        } else {
            continue;
        };
        issues
            .as_array_mut()
            .or_abort(500)?
            .push(json!({"id":row["id"],"problem":problem}));
    }
    Ok(())
}

pub(super) async fn record(ctx: &Context, change: &Change) -> laravel::Result<Value> {
    use Change::*;
    let d = ctx.depot;
    let uid = ctx.uid;
    let (id, allowed, next): (&i64, &[&str], &str) = match change {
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
        let safe=db::query!("SELECT kind<>'stops' OR NOT EXISTS(
            SELECT 1 FROM geo_sets g WHERE g.depot_id={d} AND g.state='active' AND g.kind IN ('routes','matrix','depots','restrictions'))
            FROM geo_sets WHERE id={id}").scalar::<bool>().await?;
        ensure(safe == Some(true), "Сначала архивируй зависимые слои")?;
        db::query!("UPDATE timetable_templates SET active=false WHERE geo_set={id}")
            .update()
            .await?;
    } else if next != "rejected" {
        issues = db::query!("SELECT geo_issues({id})")
            .scalar::<Value>()
            .await?
            .or_abort(500)?;
        if issues.as_array().is_some_and(Vec::is_empty) {
            validate_positions(*id, &mut issues).await?;
        }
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
        if current == "checked" {
            db::query!("INSERT INTO geo_events(dataset,actor,state) VALUES({id},{uid},'approved')")
                .insert()
                .await?;
        }
        let compatible = db::query!("SELECT geo_publish({id},{uid})").scalar::<bool>().await?;
        ensure(
            compatible == Some(true),
            "Версия несовместима с действующими наборами. Проверь платформы и даты",
        )?;
        let unsafe_downgrade = db::query!(
            "SELECT EXISTS(SELECT FROM geo_sets s JOIN geo_sets g ON g.depot_id=s.depot_id
           WHERE s.id={id} AND s.kind='stops' AND s.manifest->>'quality'='estimate'
           AND g.kind IN ('matrix','routes') AND g.state='active' AND g.manifest->>'quality'='verified')"
        )
        .scalar::<bool>()
        .await?;
        ensure(
            unsafe_downgrade == Some(false),
            "Сначала архивируй наборы с проверенными трассами",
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
