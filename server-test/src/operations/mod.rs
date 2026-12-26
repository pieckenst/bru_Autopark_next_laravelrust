use laravel::{db, prelude::*};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
mod catalog;
mod datasets;
pub(crate) mod depots;
mod dispatch;
mod ledger;
mod mogilev;
mod network;
pub(crate) mod office;
mod resources;
pub(crate) mod timetable;
mod vehicle;
mod workshop;

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    PopulateMogilev {},
    Dataset {
        change: datasets::Change,
    },
    Vehicle {
        change: vehicle::Change,
    },
    Network {
        change: network::Change,
    },
    Ledger {
        change: ledger::Change,
    },
    Office {
        change: office::Change,
    },
    Substitute {
        crew: i64,
        driver: i64,
        reason: String,
    },
    ServicePlan {
        bus: i64,
        title: String,
        every_km: i64,
        every_days: i64,
        due_km: i64,
        due_date: String,
    },
    ServiceStart {
        plan: i64,
    },
    Technician {
        order: i64,
        employee: i64,
    },
    Reorder {
        part: i64,
        unit: String,
        minimum: i64,
        supplier: Option<String>,
    },
    Tariff {
        title: String,
        line: Option<i64>,
        start: String,
        end: String,
        price: i64,
    },
    TariffActive {
        tariff: i64,
        active: bool,
    },
    Calculate {
        reserve: bool,
        requested: Option<crate::planning::RequestCrew>,
    },
    Approve {
        calculation: i64,
        method: String,
        reason: String,
    },
    Pin {
        trip: i64,
        pinned: bool,
    },
    Event {
        trip: i64,
        kind: String,
        minute: i64,
        note: Option<String>,
    },
    Availability {
        crew: i64,
        available: i64,
        absent: bool,
        break_start: Option<i64>,
        break_end: Option<i64>,
    },
    Defect {
        bus: i64,
        note: String,
    },
    Order {
        incident: i64,
        bay: i64,
        start: i64,
        end: i64,
    },
    Finish {
        order: i64,
        work: String,
        labor: i64,
    },
    Inspect {
        incident: i64,
        note: String,
    },
    Movement {
        part: i64,
        order: Option<i64>,
        kind: String,
        qty: i64,
    },
    Part {
        sku: String,
        name: String,
        price: i64,
    },
    Bay {
        name: String,
    },
    Meter {
        crew: i64,
        initial: i64,
        final_km: i64,
        before: i64,
        after: i64,
    },
    ReopenFuel {
        crew: i64,
        reason: String,
    },
    Fuel {
        crew: i64,
        odometer: i64,
        ml: i64,
        cost: i64,
    },
    Sell {
        trip: i64,
        channel: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        seat: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        tariff: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        method: Option<String>,
    },
    Refund {
        ticket: i64,
        note: String,
    },
    Bus {
        number: String,
        model: String,
        capacity: i64,
        odometer: i64,
        norm: i64,
    },
    Driver {
        name: String,
        license_until: String,
    },
    Stop {
        name: String,
    },
    Transfer {
        origin: i64,
        destination: i64,
        minutes: i64,
        meters: i64,
        #[serde(skip_serializing_if = "Option::is_none")]
        provenance: Option<crate::planning::Provenance>,
    },
    DepotRun {
        yard: Option<i64>,
        verified_only: bool,
    },
    Line {
        code: String,
        path: Vec<i64>,
        meters: i64,
    },
    Crew {
        bus: i64,
        driver: i64,
        location: i64,
        available: i64,
        until: i64,
        reserve: bool,
    },
    Trip {
        label: String,
        line: i64,
        start: i64,
        end: i64,
        demand: i64,
        fare: i64,
    },
    TimetableTemplate {
        template: Option<i64>,
        line: i64,
        label: String,
        start: i64,
        end: i64,
        demand: i64,
        fare: i64,
        first: String,
        last: Option<String>,
        weekdays: i64,
    },
    TimetableSeries {
        line: i64,
        label: String,
        start: i64,
        last_start: i64,
        duration: i64,
        headway: i64,
        demand: i64,
        fare: i64,
        first: String,
        last: Option<String>,
        weekdays: i64,
    },
    TimetableActive {
        template: i64,
        active: bool,
    },
    TimetableException {
        template: i64,
        date: String,
        mode: String,
    },
    TimetableGenerate {
        first: String,
        last: String,
        line: Option<i64>,
    },
    Shift {
        date: String,
        copy: bool,
    },
}

impl Command {
    fn role(&self) -> &'static str {
        use Command::*;
        match self {
            Vehicle { change } => change.permission(),
            PopulateMogilev {} => "admin",
            Network { .. } => "catalog",
            Dataset { change } => change.permission(),
            Ledger { change } => change.permission(),
            Office { change } => change.permission(),
            ServicePlan { .. }
            | ServiceStart { .. }
            | Technician { .. }
            | Defect { .. }
            | Order { .. }
            | Finish { .. }
            | Inspect { .. }
            | Bay { .. } => "mechanic",
            Reorder { .. } | Movement { .. } | Part { .. } => "stock",
            Tariff { .. } | TariffActive { .. } => "finance",
            Sell { .. } | Refund { .. } => "cashier",
            Bus { .. } | Stop { .. } | Transfer { .. } | Line { .. } => "catalog",
            Driver { .. } => "hr",
            _ => "dispatcher",
        }
    }
}
struct Context {
    uid: i64,
    sid: i64,
    depot: i64,
    revision: i64,
}

fn ensure(ok: bool, message: &str) -> laravel::Result<()> {
    if !ok {
        laravel::abort!(422, "{}", message)
    }
    Ok(())
}
fn text(s: &str) -> laravel::Result<()> {
    ensure(
        !s.trim().is_empty() && s.len() <= 500 && !s.contains('\0'),
        "Заполни текстовое поле, максимум 500 байт",
    )
}
fn interval(start: i64, end: i64) -> laravel::Result<()> {
    ensure(
        0 <= start && start < end && end <= 2880,
        "Проверь интервал в пределах двух суток",
    )
}
fn money(value: i64) -> laravel::Result<()> {
    ensure((0..=1_000_000_000).contains(&value), "Проверь сумму в копейках")
}
fn positive(value: i64) -> laravel::Result<()> {
    ensure((1..=1_000_000).contains(&value), "Допустимо от 1 до 1 000 000")
}

pub async fn apply(uid: i64, sid: i64, revision: i64, key: &str, command: Command) -> laravel::Result<Value> {
    db::transaction(async |_| {
        // All changes to one fleet serialize on its row, including those from other operating dates.
        let depot = db::query!(
            "SELECT d.id FROM depots d JOIN shifts s ON s.depot_id=d.id
            JOIN depot_access a ON a.depot_id=d.id WHERE s.id={sid} AND a.user_id={uid} FOR UPDATE OF d,a"
        )
        .scalar::<i64>()
        .await?
        .or_abort(404)?;
        let required = command.role();
        let allowed = db::query!(
            "SELECT role='admin' OR {required}::text=ANY(permissions)
           OR ({required}::text='request' AND ('hr'=ANY(permissions) OR employee_id IS NOT NULL))
           FROM live_access WHERE depot_id={depot} AND user_id={uid}"
        )
        .scalar::<bool>()
        .await?
        .or_abort(403)?;
        if !allowed {
            laravel::abort!(403, "Нет прав на операцию")
        }
        let mut payload = serde_json::to_value(&command)?;
        if matches!(command, Command::Dataset { .. }) {
            payload = datasets::audit(&payload).await?;
        }
        let action = payload["type"].as_str().or_abort(422)?;
        let ctx = Context {
            uid,
            sid,
            depot,
            revision,
        };
        if let Some(old) = db::query!(
            "SELECT jsonb_build_array(payload,result) FROM operations WHERE actor={uid}
            AND shift_id={sid} AND operation_key={key}"
        )
        .scalar::<Value>()
        .await?
        {
            if old[0] != payload {
                laravel::abort!(409, "Ключ уже использован для другой команды")
            }
            // The durable acknowledgement may outlive temporary staging.
            if let Command::Dataset {
                change: change @ datasets::Change::Upload { .. },
            } = &command
            {
                return datasets::record(&ctx, change).await;
            }
            return Ok(old[1].clone());
        }
        let current = db::query!("SELECT revision FROM depots WHERE id={depot}")
            .scalar::<i64>()
            .await?
            .or_abort(404)?;
        if revision != current {
            laravel::abort!(409, "Данные изменились. Обнови смену и повтори операцию")
        }
        use Command::*;
        let result = match &command {
            Vehicle { change } => vehicle::record(&ctx, change).await?,
            PopulateMogilev {} => mogilev::populate(&ctx).await?,
            Network { change } => network::record(&ctx, change).await?,
            Dataset { change } => datasets::record(&ctx, change).await?,
            Ledger { change } => ledger::record(&ctx, change).await?,
            Office { change } => {
                let result = office::record(&ctx, change).await?;
                if change.permission() == "admin" {
                    db::query!("UPDATE depots SET security_revision=security_revision+1 WHERE id={depot}")
                        .update()
                        .await?;
                }
                result
            }
            Meter { .. }
            | ReopenFuel { .. }
            | Substitute { .. }
            | ServicePlan { .. }
            | ServiceStart { .. }
            | Technician { .. }
            | Reorder { .. }
            | Tariff { .. }
            | TariffActive { .. } => resources::record(&ctx, &command).await?,
            Calculate { reserve, requested } => dispatch::calculate(&ctx, *reserve, *requested).await?,
            Approve {
                calculation,
                method,
                reason,
            } => dispatch::approve(&ctx, *calculation, method, reason).await?,
            Pin { .. } | Event { .. } | Availability { .. } | Fuel { .. } | Sell { .. } | Refund { .. } => {
                dispatch::record(&ctx, &command).await?
            }
            Defect { .. }
            | Order { .. }
            | Finish { .. }
            | Inspect { .. }
            | Movement { .. }
            | Part { .. }
            | Bay { .. } => workshop::record(&ctx, &command).await?,
            TimetableTemplate { .. }
            | TimetableSeries { .. }
            | TimetableActive { .. }
            | TimetableException { .. }
            | TimetableGenerate { .. } => timetable::record(&ctx, &command).await?,
            _ => catalog::record(&ctx, &command).await?,
        };
        let changes_revision = match command {
            Calculate { .. } => false,
            Dataset { change } => change.changes_planning(),
            TimetableGenerate { .. } => result["created"].as_u64() != Some(0),
            _ => true,
        };
        if changes_revision {
            db::query!("UPDATE depots SET revision=revision+1 WHERE id={depot}")
                .update()
                .await?;
        }
        db::query!(
            "INSERT INTO operations(shift_id,actor,operation_key,action,payload,result)
            VALUES({sid},{uid},{key},{action},{payload},{result})"
        )
        .insert()
        .await?;
        Ok(result)
    })
    .await
}
