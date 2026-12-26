use super::*;

#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    Card(Box<Profile>),
    Document {
        bus: i64,
        kind: String,
        number: String,
        issued: String,
        expires: String,
        mandatory: bool,
    },
    CorrectDocument {
        bus: i64,
        document: i64,
        expires: String,
        reason: String,
    },
    Install {
        bus: i64,
        title: String,
        serial: String,
        warranty: Option<String>,
    },
    Remove {
        bus: i64,
        component: i64,
        reason: String,
    },
    Position {
        bus: i64,
        location: i64,
        fuel_ml: Option<i64>,
        source: String,
    },
}

impl Change {
    pub(super) fn permission(&self) -> &'static str {
        match self {
            Self::Install { .. } | Self::Remove { .. } => "mechanic",
            Self::Position { .. } => "dispatcher",
            _ => "catalog",
        }
    }
}

fn plate_key(value: &str) -> String {
    value
        .to_uppercase()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| {
            "АВЕКМНОРСТУХІ"
                .chars()
                .position(|k| k == c)
                .map_or(c, |n| "ABEKMHOPCTYXI".as_bytes()[n] as char)
        })
        .collect()
}

pub(super) async fn record(ctx: &Context, change: &Change) -> laravel::Result<Value> {
    use Change::*;
    let Context { depot: d, uid, .. } = *ctx;
    let mut event = serde_json::to_value(change)?;
    let bus = event["bus"].as_i64().or_abort(422)?;
    let previous = db::query!(
        "SELECT to_jsonb(b)||jsonb_build_object('card',v.details) FROM buses b
        LEFT JOIN vehicle_cards v ON v.bus_id=b.id WHERE b.id={bus} AND b.depot_id={d}"
    )
    .scalar::<Value>()
    .await?
    .or_abort(422)?;
    let id = match change {
        Card(profile) => {
            let Profile {
                number,
                plate,
                vin,
                maker,
                model,
                year,
                category,
                owner,
                state,
                seated,
                standing,
                columns,
                accessible,
                special,
                exits,
                reason,
                modification,
                ..
            } = profile.as_ref();
            for s in [number, plate, maker, model, category, owner, reason] {
                text(s)?;
            }
            if let Some(s) = modification {
                text(s)?;
            }
            // Keep source metadata server-owned. Missing registry fields can be completed later,
            // but verified identifiers cannot be cleared or omitted on a new manual card.
            let card = &previous["card"];
            let imported = card["sourcePlate"].is_string();
            if imported {
                event["sourcePlate"] = card["sourcePlate"].clone();
                event["sourceStatus"] = card["sourceStatus"].clone();
            }
            let vin = vin.as_deref().map(|v| v.trim().to_ascii_uppercase());
            let plate = plate_key(plate);
            let number = number.trim();
            ensure(
                match vin.as_deref() {
                    Some(v) => {
                        v.len() == 17
                            && v.bytes()
                                .all(|c| c.is_ascii_alphanumeric() && !matches!(c, b'I' | b'O' | b'Q'))
                    }
                    None => imported && card["vin"].is_null(),
                },
                "VIN должен содержать 17 латинских букв и цифр без I, O и Q",
            )?;
            ensure(
                (4..=16).contains(&plate.len()) && plate.bytes().all(|c| c.is_ascii_alphanumeric()),
                "Проверь госномер",
            )?;
            ensure(
                matches!(state.as_str(), "active" | "reserve" | "idle" | "archived")
                    && year.map_or(imported && card["year"].is_null(), |y| (1900..=9999).contains(&y))
                    && (0..=500).contains(seated)
                    && (0..=500).contains(standing)
                    && seated + standing > 0
                    && (1..=8).contains(columns)
                    && (1..=20).contains(exits),
                "Проверь статус, год и схему салона",
            )?;
            let mut used = std::collections::HashSet::new();
            for list in [accessible, special].into_iter().flatten() {
                text(list)?;
                for raw in list.split(',') {
                    ensure(
                        raw.trim()
                            .parse::<i64>()
                            .is_ok_and(|n| n > 0 && n <= *seated && used.insert(n)),
                        "Номера особых мест должны быть уникальны и входить в схему",
                    )?;
                }
            }
            event["plate"] = json!(plate);
            event["vin"] = json!(vin);
            event["number"] = json!(number);
            let changed_layout = ["seated", "standing", "columns", "accessible", "special"]
                .iter()
                .any(|k| previous["card"][k] != event[k]);
            let capacity = seated + standing;
            let id=db::query!("UPDATE buses SET number={number},plate={plate},model={model},state={state},capacity={capacity},seated={seated}
                WHERE depot_id={d} AND id={bus} AND coalesce({year}::bigint,1900)<=extract(year FROM current_date)+1
                AND NOT EXISTS(SELECT 1 FROM buses x LEFT JOIN vehicle_cards v ON v.bus_id=x.id WHERE x.depot_id={d}
                    AND x.id<>{bus} AND (x.number={number} OR x.plate={plate} OR v.vin={vin}))
                AND NOT EXISTS(SELECT 1 FROM crews c JOIN trip_status t ON t.crew_id=c.id
                    WHERE c.bus_id={bus} AND t.cancelled IS NULL AND t.arrived IS NULL
                    AND (t.sold-t.refunds>{capacity} OR ({changed_layout} AND EXISTS(
                        SELECT 1 FROM tickets k WHERE k.trip_id=t.id AND k.refunded_at IS NULL AND k.seat IS NOT NULL))
                    OR ({state} IN ('idle','archived') AND (t.departed IS NOT NULL OR t.sold>t.refunds))))
                RETURNING id").scalar::<i64>().await?;
            ensure(
                id.is_some(),
                "Проверь год выпуска, уникальность номеров и VIN, незакрытые рейсы и проданные места",
            )?;
            db::query!(
                "INSERT INTO vehicle_cards(depot_id,bus_id,vin,details) VALUES({d},{bus},{vin},{event})
                ON CONFLICT(bus_id) DO UPDATE SET vin=excluded.vin,details=excluded.details"
            )
            .insert()
            .await?;
            event["previous"] = previous;
            id
        }
        Document {
            kind,
            number,
            issued,
            expires,
            mandatory,
            ..
        } => {
            text(number)?;
            catalog::date_ok(issued).await?;
            catalog::date_ok(expires).await?;
            ensure(
                issued <= expires && matches!(kind.as_str(), "Техосмотр" | "Страховка" | "Регистрация" | "Лицензия"),
                "Проверь тип документа и даты",
            )?;
            db::query!(
                "INSERT INTO vehicle_documents(depot_id,bus_id,kind,number,issued,expires,mandatory)
                VALUES({d},{bus},{kind},{number},{issued}::text::date,{expires}::text::date,{mandatory})
                ON CONFLICT DO NOTHING RETURNING id"
            )
            .scalar::<i64>()
            .await?
        }
        CorrectDocument {
            document,
            expires,
            reason,
            ..
        } => {
            text(reason)?;
            catalog::date_ok(expires).await?;
            event["previous"] = db::query!(
                "SELECT to_jsonb(v) FROM vehicle_documents v
                 WHERE id={document} AND bus_id={bus} AND depot_id={d} FOR UPDATE"
            )
            .scalar::<Value>()
            .await?
            .or_abort(422)?;
            db::query!(
                "UPDATE vehicle_documents SET expires={expires}::text::date
                 WHERE id={document} AND bus_id={bus} AND depot_id={d}
                 AND issued<={expires}::text::date AND expires<>{expires}::text::date RETURNING id"
            )
            .scalar::<i64>()
            .await?
        }
        Install {
            title,
            serial,
            warranty,
            ..
        } => {
            text(title)?;
            text(serial)?;
            if let Some(day) = warranty {
                catalog::date_ok(day).await?;
            }
            let serial = serial.trim().to_uppercase();
            db::query!("INSERT INTO vehicle_components(depot_id,bus_id,title,serial,warranty,installed_km)
                SELECT {d},id,{title},{serial},{warranty}::text::date,odometer FROM buses WHERE id={bus} AND state<>'archived'
                ON CONFLICT DO NOTHING RETURNING id").scalar::<i64>().await?
        }
        Remove { component, reason, .. } => {
            text(reason)?;
            db::query!(
                "UPDATE vehicle_components x SET removed_at=now(),removed_km=b.odometer FROM buses b
                WHERE x.bus_id=b.id AND b.id={bus} AND x.id={component} AND x.removed_at IS NULL RETURNING x.id"
            )
            .scalar::<i64>()
            .await?
        }
        Position {
            location,
            fuel_ml,
            source,
            ..
        } => {
            text(source)?;
            ensure(
                fuel_ml.is_none_or(|v| (0..=2_000_000).contains(&v)),
                "Проверь остаток топлива",
            )?;
            event["place"] = db::query!("SELECT to_jsonb(name) FROM stops WHERE id={location} AND depot_id={d}")
                .scalar::<Value>()
                .await?
                .or_abort(422)?;
            Some(bus)
        }
    };
    let id = id.ok_or_else(|| laravel::abort_with(422, "Запись повторяется или недоступна"))?;
    event["record_id"] = json!(id);
    db::query!(
        "INSERT INTO vehicle_events(depot_id,bus_id,actor,odometer,details)
        SELECT {d},id,{uid},odometer,{event} FROM buses WHERE id={bus}"
    )
    .insert()
    .await?;
    Ok(json!({"id":id}))
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    bus: i64,
    number: String,
    plate: String,
    vin: Option<String>,
    maker: String,
    model: String,
    modification: Option<String>,
    year: Option<i64>,
    category: String,
    owner: String,
    state: String,
    seated: i64,
    standing: i64,
    columns: i64,
    accessible: Option<String>,
    special: Option<String>,
    exits: i64,
    ramp: bool,
    ac: bool,
    wifi: bool,
    charging: bool,
    reason: String,
}
