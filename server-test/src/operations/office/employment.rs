use super::*;

async fn assign(
    ctx: &Context,
    employee: i64,
    position: i64,
    date: &str,
    order: &str,
    basis: &str,
) -> laravel::Result<()> {
    let Context { depot: d, uid, .. } = *ctx;
    let role=db::query!("INSERT INTO employment(depot_id,employee_id,position_id,starts,order_no,basis,rate,actor)
        SELECT {d},{employee},p.id,{date}::text::date,{order},{basis},p.hourly,{uid}
        FROM positions p JOIN departments a ON a.id=p.department_id
        WHERE p.id={position} AND p.depot_id={d} AND p.active AND a.active
        AND NOT EXISTS(SELECT 1 FROM (
            SELECT {date}::text::date AS dt UNION SELECT starts FROM employment WHERE position_id={position} AND starts>{date}::text::date
        ) days WHERE (SELECT count(*) FROM employment j WHERE j.position_id={position} AND j.starts<=days.dt
        AND (j.ends IS NULL OR j.ends>days.dt))>=p.slots)
        RETURNING (SELECT specialty FROM positions WHERE id={position})")
        .scalar::<String>().await?;
    ensure(role.is_some(), "Нет свободной ставки или должность закрыта")?;
    if role.as_deref() == Some("driver") {
        db::query!("INSERT INTO drivers(depot_id,name,license_until,employee_id)
            SELECT {d},e.name,coalesce((SELECT max(expires) FROM credentials WHERE employee_id={employee} AND kind='license'
            AND revoked_at IS NULL),date '1900-01-01'),e.id FROM employee_directory e WHERE e.id={employee}
            ON CONFLICT(employee_id) DO NOTHING").insert().await?;
    }
    Ok(())
}
fn credential_kind(kind: &str) -> laravel::Result<()> {
    ensure(
        matches!(
            kind,
            "document" | "license" | "medical" | "training" | "assessment" | "safety"
        ),
        "Проверь вид документа",
    )
}

async fn sync_license(employee: i64) -> laravel::Result<()> {
    db::query!(
        "UPDATE drivers SET license_until=coalesce((SELECT max(expires) FROM credentials WHERE employee_id={employee}
      AND kind='license' AND lower(title)=lower('Категория D') AND revoked_at IS NULL),date '1900-01-01')
      WHERE employee_id={employee}"
    )
    .update()
    .await?;
    Ok(())
}
async fn unique_no(d: i64, number: &str, except: Option<i64>) -> laravel::Result<()> {
    let busy = db::query!(
        "SELECT EXISTS(SELECT 1 FROM employees WHERE depot_id={d} AND lower(personnel_no)=lower({number})
        AND id IS DISTINCT FROM {except})"
    )
    .scalar::<bool>()
    .await?
    .unwrap_or(true);
    ensure(
        !busy && (!number.to_uppercase().starts_with("DRV-") || except.is_some()),
        "Табельный номер занят или зарезервирован",
    )
}
pub(super) async fn record(ctx: &Context, change: &Change) -> laravel::Result<i64> {
    use Change::*;
    let Context { depot: d, uid, .. } = *ctx;
    let id = match change {
        Department {
            id,
            parent,
            code,
            name,
            active,
        } => {
            if let Some(p) = parent {
                let ok = db::query!(
                    "WITH RECURSIVE tree AS (
                    SELECT id,parent_id FROM departments WHERE id={p} AND depot_id={d} AND active
                    UNION SELECT x.id,x.parent_id FROM departments x JOIN tree t ON t.parent_id=x.id)
                    SELECT count(*)>0 AND NOT EXISTS(SELECT 1 FROM tree WHERE id={id}) FROM tree"
                )
                .scalar::<bool>()
                .await?;
                ensure(ok == Some(true), "Проверь подчинение подразделений")?;
            }
            if let Some(i) = id {
                db::query!("UPDATE departments SET name={name},code={code},parent_id={parent},active={active}
                    WHERE depot_id={d} AND id={i} AND NOT EXISTS(SELECT 1 FROM departments WHERE depot_id={d} AND code={code} AND id<>{i})
                    AND ({active} OR (NOT EXISTS(SELECT 1 FROM departments WHERE parent_id={i} AND active)
                    AND NOT EXISTS(SELECT 1 FROM positions WHERE department_id={i} AND active))) RETURNING id").scalar::<i64>().await?
            } else {
                db::query!("INSERT INTO departments(depot_id,parent_id,code,name,active) VALUES({d},{parent},{code},{name},{active})
                  ON CONFLICT DO NOTHING RETURNING id").scalar::<i64>().await?
            }
        }
        Position {
            id,
            department,
            title,
            specialty,
            slots,
            hourly,
            requirements,
            active,
        } => {
            positive(*slots)?;
            money(*hourly)?;
            ensure(
                matches!(
                    specialty.as_str(),
                    "driver" | "mechanic" | "dispatcher" | "cashier" | "stock" | "office"
                ),
                "Проверь направление",
            )?;
            db::query!("SELECT id FROM departments WHERE depot_id={d} AND id={department} AND active")
                .scalar::<i64>()
                .await?
                .or_abort(422)?;
            if let Some(i) = id {
                db::query!("UPDATE positions SET title={title},slots={slots},hourly={hourly},requirements={requirements},active={active}
                    WHERE id={i} AND depot_id={d} AND department_id={department} AND specialty={specialty}
                    AND NOT EXISTS(SELECT 1 FROM positions WHERE title={title} AND department_id={department} AND id<>{i})
                    AND NOT EXISTS(SELECT 1 FROM (
                        SELECT current_date dt UNION SELECT starts FROM employment WHERE position_id={i} AND starts>current_date
                    ) dates WHERE (SELECT count(*) FROM employment j WHERE j.position_id={i} AND j.starts<=dates.dt
                        AND (j.ends IS NULL OR j.ends>dates.dt))>CASE WHEN {active} THEN {slots}::bigint ELSE 0 END)
                    RETURNING id").scalar::<i64>().await?
            } else {
                db::query!("INSERT INTO positions(depot_id,department_id,title,specialty,slots,hourly,requirements,active)
                    VALUES({d},{department},{title},{specialty},{slots},{hourly},{requirements},{active}) ON CONFLICT DO NOTHING RETURNING id")
                    .scalar::<i64>().await?
            }
        }
        Rule { position, kind, title } => {
            credential_kind(kind)?;
            db::query!("INSERT INTO qualification_rules(depot_id,position_id,kind,title)
                SELECT {d},id,{kind},{title} FROM positions WHERE id={position} AND depot_id={d} ON CONFLICT DO NOTHING RETURNING id")
                .scalar::<i64>().await?
        }
        RemoveRule { id } => {
            db::query!("DELETE FROM qualification_rules WHERE id={id} AND depot_id={d} RETURNING id")
                .scalar::<i64>()
                .await?
        }
        Hire {
            number,
            surname,
            given,
            patronymic,
            phone,
            email,
            position,
            date,
            order,
            basis,
        } => {
            catalog::date_ok(date).await?;
            unique_no(d, number, None).await?;
            let e = db::query!(
                "INSERT INTO employees(depot_id,personnel_no,surname,given_name,patronymic,phone,email,hired)
              VALUES({d},{number},{surname},{given},{patronymic},{phone},{email},{date}::text::date) RETURNING id"
            )
            .scalar::<i64>()
            .await?
            .or_abort(409)?;
            assign(ctx, e, *position, date, order, basis).await?;
            Some(e)
        }
        Profile {
            employee,
            number,
            surname,
            given,
            patronymic,
            phone,
            email,
            birth,
            address,
        } => {
            if let Some(b) = birth {
                catalog::date_ok(b).await?
            }
            unique_no(d, number, Some(*employee)).await?;
            let result=db::query!("UPDATE employees SET personnel_no={number},surname={surname},given_name={given},patronymic={patronymic},
              phone={phone},email={email},birth_date={birth}::text::date,address={address}
              WHERE id={employee} AND ({birth}::text IS NULL OR hired>{birth}::text::date) RETURNING id").scalar::<i64>().await?;
            db::query!("UPDATE drivers SET name=(SELECT name FROM employee_directory WHERE id={employee}) WHERE employee_id={employee}").update().await?;
            result
        }
        Transfer {
            employee,
            position,
            date,
            order,
            basis,
        } => {
            catalog::date_ok(date).await?;
            let n=db::query!("UPDATE employment SET ends={date}::text::date WHERE employee_id={employee} AND starts<{date}::text::date AND ends IS NULL
              AND NOT EXISTS(SELECT 1 FROM work_time WHERE employee_id={employee} AND work_date+(end_min-1)/1440>={date}::text::date)
              AND NOT EXISTS(SELECT 1 FROM trip_events te JOIN crews c ON c.id=te.crew_id JOIN drivers r ON r.id=c.driver_id
                JOIN shifts s ON s.id=te.shift_id WHERE r.employee_id={employee} AND te.kind='depart'
                AND s.service_date+te.minute/1440>={date}::text::date)").update().await?;
            ensure(
                n == 1,
                "Дата перевода должна быть позже последнего назначения, выезда и записей табеля",
            )?;
            assign(ctx, *employee, *position, date, order, basis).await?;
            Some(*employee)
        }
        Dismiss { employee, date, .. } => {
            catalog::date_ok(date).await?;
            let can_dismiss = db::query!(
                "SELECT NOT EXISTS(SELECT 1 FROM depot_access WHERE depot_id={d}
                AND employee_id={employee} AND enabled AND (role='admin' OR user_id={uid}))
                AND NOT EXISTS(SELECT 1 FROM agreements WHERE employee_id={employee} AND starts>={date}::text::date)
                AND NOT EXISTS(SELECT 1 FROM work_time WHERE employee_id={employee} AND work_date+(end_min-1)/1440>={date}::text::date)"
            )
            .scalar::<bool>()
            .await?;
            ensure(
                can_dismiss == Some(true),
                "Закрой табельные конфликты и передай полномочия администратора",
            )?;
            let n=db::query!("UPDATE employment SET ends={date}::text::date WHERE employee_id={employee} AND starts<{date}::text::date AND ends IS NULL
              AND NOT EXISTS(SELECT 1 FROM work_time WHERE employee_id={employee} AND work_date+(end_min-1)/1440>={date}::text::date)
              AND NOT EXISTS(SELECT 1 FROM trip_events te JOIN crews c ON c.id=te.crew_id JOIN drivers r ON r.id=c.driver_id
                JOIN shifts s ON s.id=te.shift_id WHERE r.employee_id={employee} AND te.kind='depart'
                AND s.service_date+te.minute/1440>={date}::text::date)").update().await?;
            ensure(n == 1, "Проверь дату прекращения работы и последнее назначение")?;
            db::query!(
                "UPDATE agreements SET ends={date}::text::date-1,end_reason='Увольнение' WHERE employee_id={employee}
                 AND starts<{date}::text::date AND (ends IS NULL OR ends>={date}::text::date)"
            )
            .update()
            .await?;
            db::query!("UPDATE employees SET dismissed={date}::text::date WHERE id={employee}")
                .update()
                .await?;
            db::query!(
                "DELETE FROM sessions WHERE user_id IN (SELECT user_id FROM depot_access WHERE employee_id={employee})
              AND current_date>={date}::text::date"
            )
            .delete()
            .await?;
            Some(*employee)
        }
        Contact {
            employee,
            name,
            relation,
            phone,
            priority,
        } => {
            if *priority {
                db::query!("UPDATE emergency_contacts SET priority=false WHERE employee_id={employee}")
                    .update()
                    .await?;
            }
            db::query!(
                "INSERT INTO emergency_contacts(depot_id,employee_id,name,relation,phone,priority)
                VALUES({d},{employee},{name},{relation},{phone},{priority}) RETURNING id"
            )
            .scalar::<i64>()
            .await?
        }
        DeleteContact { id, employee } => {
            db::query!("DELETE FROM emergency_contacts WHERE employee_id={employee} AND id={id} RETURNING id")
                .scalar::<i64>()
                .await?
        }
        Credential {
            employee,
            kind,
            title,
            serial,
            issuer,
            issued,
            expires,
            mandatory,
        } => {
            credential_kind(kind)?;
            catalog::date_ok(issued).await?;
            if let Some(e) = expires {
                calendar(issued, e).await?
            }
            ensure(kind != "license" || expires.is_some(), "Укажи срок удостоверения")?;
            let id=db::query!("INSERT INTO credentials(depot_id,employee_id,kind,title,serial,issuer,issued,expires,mandatory)
                VALUES({d},{employee},{kind},{title},{serial},{issuer},{issued}::text::date,{expires}::text::date,{mandatory})
                ON CONFLICT DO NOTHING RETURNING id").scalar::<i64>().await?;
            if kind == "license" {
                sync_license(*employee).await?
            }
            id
        }
        Revoke {
            employee,
            id,
            date,
            reason,
        } => {
            catalog::date_ok(date).await?;
            let key=db::query!("UPDATE credentials SET revoked_at={date}::text::date,revoked_by={uid},reason={reason}
                WHERE id={id} AND employee_id={employee} AND revoked_at IS NULL AND issued<={date}::text::date RETURNING id").scalar::<i64>().await?;
            sync_license(*employee).await?;
            key
        }
        _ => unreachable!(),
    };
    ensure(
        id.is_some(),
        "Проверь уникальность реквизитов, даты, занятые ставки и активные подчинённые записи",
    )?;
    id.or_abort(422)
}
