use super::*;
use crate::planning::{Alternatives, Input, RequestCrew};

static SOLVER_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
const CALCULATION_BUSY: &str = "Расчёт не сохранён. Повтори попытку позже.";

async fn snapshot(sid: i64) -> laravel::Result<Value> {
    db::query!("SELECT planning_input({sid})")
        .scalar::<Value>()
        .await?
        .or_abort(404)
}

pub(super) async fn calculate(ctx: &Context, allow: bool, requested: Option<RequestCrew>) -> laravel::Result<Value> {
    let Context { sid, uid, revision, .. } = *ctx;
    let data = snapshot(sid).await?;
    let mut input: Input = serde_json::from_value(data.clone())?;
    if let Some(r) = requested {
        let t = input.trips.iter().find(|t| t.id == r.trip).or_abort(404)?;
        ensure(
            !t.pinned && t.departed.is_none() && t.cancelled.is_none(),
            "Проверь фиксацию и состояние рейса",
        )?;
        ensure(input.crews.iter().any(|c| c.id == r.crew), "Экипаж недоступен")?;
        input.requested = Some(r);
    }
    ensure(!input.trips.is_empty(), "В смене пока нет рейсов")?;
    ensure(
        input.trips.len() <= 180 && input.crews.len() <= 150,
        "Превышен размер задачи для интерактивного расчёта",
    )?;
    // A timed-out job keeps its permit until it actually stops, even if its HTTP request disappears.
    let slot = SOLVER_SLOTS
        .try_acquire()
        .map_err(|_| laravel::abort_with(503, CALCULATION_BUSY))?;
    let deadline = Input::deadline();
    let solution = tokio::time::timeout(
        std::time::Duration::from_millis(800),
        tokio::task::spawn_blocking(move || {
            let _slot = slot;
            input.solve_until(allow, 120_000, deadline)
        }),
    )
    .await
    .map_err(|_| laravel::abort_with(503, CALCULATION_BUSY))??;
    let output = serde_json::to_value(solution)?;
    let id = db::query!(
        "INSERT INTO calculations(shift_id,actor,revision,snapshot,alternatives)
        VALUES({sid},{uid},{revision},{data},{output}) RETURNING id"
    )
    .scalar::<i64>()
    .await?
    .or_abort(409)?;
    Ok(json!({"calculation":id}))
}
pub(super) async fn approve(ctx: &Context, calculation: i64, method: &str, reason: &str) -> laravel::Result<Value> {
    text(reason)?;
    let Context { sid, uid, revision, .. } = *ctx;
    let saved = db::query!(
        "SELECT jsonb_build_array(snapshot,alternatives) FROM calculations
        WHERE id={calculation} AND shift_id={sid} AND revision={revision}"
    )
    .scalar::<Value>()
    .await?
    .or_abort(409)?;
    let data = snapshot(sid).await?;
    if saved[0] != data {
        laravel::abort!(409, "Исходные данные изменились")
    }
    let mut input: Input = serde_json::from_value(data)?;
    let choices: Alternatives = serde_json::from_value(saved[1].clone())?;
    input.requested = choices.requested;
    let Some(plan) = (match method {
        "greedy" => choices.greedy,
        "best" => choices.best,
        _ => None,
    }) else {
        laravel::abort!(422, "Нет допустимого варианта")
    };
    if input.validate(&plan.rows, choices.allow_reserve).as_ref() != Some(&plan) {
        laravel::abort!(409, "Валидация плана не пройдена")
    }
    let id=db::query!("INSERT INTO plans(shift_id,version,actor,method,reason,calculation_id)
        SELECT {sid},coalesce(max(version),0)+1,{uid},{method},{reason},{calculation} FROM plans WHERE shift_id={sid} RETURNING id")
        .scalar::<i64>().await?.or_abort(409)?;
    let rows = serde_json::to_value(&plan.rows)?;
    db::query!(
        "INSERT INTO assignments(shift_id,plan_id,trip_id,crew_id,deadhead,inbound,homebound)
        SELECT {sid},{id},r.trip_id,r.crew_id,r.deadhead,r.inbound,r.homebound FROM jsonb_to_recordset({rows})
        AS r(trip_id bigint,crew_id bigint,deadhead integer,inbound jsonb,homebound jsonb)"
    )
    .insert()
    .await?;
    Ok(json!({"plan":id,"score":plan.score}))
}

// A numbered ticket pins the current crew. Replay its duty before making that assignment mandatory.
async fn check_numbered_sale(sid: i64, trip: i64) -> laravel::Result<()> {
    let input: Input = serde_json::from_value(snapshot(sid).await?)?;
    let index = input.trips.iter().position(|t| t.id == trip).or_abort(404)?;
    let t = &input.trips[index];
    ensure(
        t.crew_id.is_some()
            && input
                .trips
                .iter()
                .zip(input.conflicts())
                .all(|(other, issue)| other.crew_id != t.crew_id || issue.is_none()),
        "Нельзя закрепить место. Проверь назначение экипажа",
    )
}

pub(super) async fn record(ctx: &Context, command: &Command) -> laravel::Result<Value> {
    use Command::*;
    let Context { sid, uid, .. } = *ctx;
    let id=match command {
        Pin{trip,pinned}=>{
            db::query!("UPDATE trips SET pinned={pinned} FROM trip_status t WHERE trips.id=t.id AND t.id={trip} AND t.shift_id={sid}
                AND t.crew_id IS NOT NULL AND t.departed IS NULL AND t.cancelled IS NULL
                AND ({pinned} OR NOT EXISTS(SELECT FROM tickets k WHERE k.trip_id=t.id AND k.refunded_at IS NULL AND k.seat IS NOT NULL)) RETURNING t.id")
                .scalar::<i64>().await?
        }
        Availability{crew,available,absent,break_start,break_end}=>{
            ensure((0..2880).contains(available),"Проверь время готовности")?;
            if let (Some(a),Some(b))=(break_start,break_end){
                interval(*a,*b)?;
                ensure(a>=available,"Перерыв раньше начала смены")?;
            }else{ensure(break_start.is_none() && break_end.is_none(),"Укажи обе границы перерыва")?}
            let max=break_end.unwrap_or(0);
            let until=db::query!("SELECT until_min::bigint FROM crews WHERE id={crew} AND shift_id={sid}").scalar::<i64>().await?.or_abort(404)?;
            super::catalog::check_window(sid,*crew,*available,until).await?;
            db::query!("UPDATE crews SET available={available},absent={absent},break_start={break_start},break_end={break_end}
                WHERE shift_id={sid} AND id={crew} AND until_min>{available} AND until_min>={max}
                AND NOT EXISTS(SELECT 1 FROM trip_events e WHERE e.crew_id={crew} AND e.kind='depart') RETURNING id")
                .scalar::<i64>().await?
        }
        Event{trip,kind,minute,note}=>{
            let note=note.as_deref().unwrap_or_default();
            ensure((0..=2880).contains(minute) && note.len()<=500 && !note.contains('\0'),"Проверь время и примечание")?;
            let input:Input=serde_json::from_value(snapshot(sid).await?)?;
            let t=input.trips.iter().find(|t|t.id==*trip).or_abort(404)?;
            ensure(t.arrived.is_none() && t.cancelled.is_none(),"Рейс уже закрыт")?;
            let crew=t.crew_id;
            match kind.as_str(){
                "cancel"=>{text(note)?;ensure(t.departed.is_none(),"Рейс уже отправлен")?;}
                "depart"=>{
                    ensure(t.departed.is_none(),"Отправление уже отмечено")?;
                    ensure(db::query!("SELECT NOT EXISTS(SELECT 1 FROM fuel_usage WHERE crew_id={crew})")
                        .scalar::<bool>().await?==Some(true),"Ведомость ГСМ уже закрыта. Сначала открой её для исправления")?;
                    ensure(input.can_depart(t,*minute),"Недопустимый выпуск. Проверь допуск, подачу, рейсы и возврат в депо")?;
                }
                "arrive"=>ensure(t.departed.is_some_and(|start|start<*minute),"Необходимо более раннее отправление")?,
                _=>laravel::abort!(422,"Неизвестный тип события")
            }
            db::query!("INSERT INTO trip_events(shift_id,trip_id,kind,minute,crew_id,actor,note)
                VALUES({sid},{trip},{kind},{minute},{crew},{uid},{note}) RETURNING id").scalar::<i64>().await?
        }
        Fuel{crew,odometer,ml,cost}=>{
            positive(*ml)?;money(*cost)?;
            ensure((0..=10_000_000).contains(odometer),"Проверь показания одометра")?;
            let result=db::query!("INSERT INTO fuel_entries(shift_id,crew_id,odometer,km,ml,cost,actor)
                SELECT {sid},{crew},{odometer},{odometer}::bigint-c.odometer,{ml},{cost},{uid} FROM crew_status c
                WHERE c.id={crew} AND shift_id={sid} AND c.odometer<={odometer}
                AND NOT EXISTS(SELECT 1 FROM fuel_usage WHERE crew_id={crew})
                AND NOT EXISTS(SELECT 1 FROM fuel_corrections WHERE bus_id=c.bus_id AND crew_id<>c.id)
                AND NOT EXISTS(SELECT 1 FROM crews x JOIN shifts y ON x.shift_id=y.id
                    WHERE x.bus_id=c.bus_id AND y.service_date>(SELECT service_date FROM shifts WHERE id={sid})
                    AND (EXISTS(SELECT 1 FROM fuel_entries WHERE crew_id=x.id) OR EXISTS(SELECT 1 FROM fuel_usage WHERE crew_id=x.id)))
                RETURNING id").scalar::<i64>().await?;
            if result.is_some(){
                db::query!("UPDATE buses SET odometer={odometer} WHERE id=(SELECT bus_id FROM crews WHERE id={crew} AND shift_id={sid})").update().await?;
            }
            result
        }
        Sell{trip,channel,method,tariff,seat}=>{
            let method=method.as_deref().unwrap_or("unknown");
            ensure(matches!(method,"cash"|"bank"|"mobile"|"card"|"pass"|"unknown"),"Проверь вид оплаты")?;
            ensure(matches!(channel.as_str(),"cashdesk"|"conductor"|"validator"|"qr"|"online"),"Неизвестный канал")?;
            if seat.is_some() {
                check_numbered_sale(sid, *trip).await?;
            }
            let sale=db::query!("INSERT INTO tickets(trip_id,channel,fare,actor,tariff_id,payment_method,seat)
                SELECT t.id,{channel},coalesce(r.price,t.fare),{uid},r.id,{method},{seat}
                FROM trip_status t JOIN crew_status c ON c.id=t.crew_id JOIN shifts s ON t.shift_id=s.id
                LEFT JOIN tariffs r ON r.id={tariff} AND r.active AND r.depot_id=s.depot_id AND (r.line_id IS NULL OR r.line_id=t.line_id)
                    AND s.service_date BETWEEN r.starts AND r.ends
                WHERE ({tariff}::bigint IS NULL OR r.id IS NOT NULL) AND t.shift_id={sid} AND t.id={trip} AND t.cancelled IS NULL AND t.arrived IS NULL
                AND t.sold-t.refunds<c.capacity AND c.ban IS NULL AND NOT c.absent AND c.licensed AND c.service_issue IS NULL
                AND ({seat}::bigint IS NULL OR t.departed IS NOT NULL OR c.capacity>=t.required)
                AND ({seat}::bigint IS NULL OR {seat} BETWEEN 1 AND (SELECT seated FROM buses WHERE id=c.bus_id))
                ON CONFLICT DO NOTHING RETURNING id")
                .scalar::<i64>().await?;
            if seat.is_some() && sale.is_some(){
                db::query!("UPDATE trips SET pinned=true WHERE id={trip} AND shift_id={sid}").update().await?;
            }
            sale
        }
        Refund{ticket,note}=>{
            text(note)?;
            db::query!("UPDATE tickets k SET refunded_at=now(),refunded_by={uid},refund_reason={note} FROM trips t
                WHERE k.trip_id=t.id AND t.shift_id={sid} AND k.id={ticket} AND k.refunded_at IS NULL RETURNING k.id")
                .scalar::<i64>().await?
        }
        _=>unreachable!()
    };
    ensure(
        id.is_some(),
        "Операция недоступна для выбранной записи. Проверь состояние рейса или экипажа",
    )?;
    Ok(json!({"id":id}))
}
