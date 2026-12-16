use super::*;

pub(super) async fn record(ctx: &Context, change: &Change) -> laravel::Result<i64> {
    use Change::*;
    let Context { depot: d, sid, uid, .. } = *ctx;
    let id=match change {
        Leave{employee,kind,start,end,reason}=>{
            ensure(matches!(kind.as_str(),"annual"|"unpaid"|"sick"|"business"|"study"|"absence"),"Неизвестный вид отсутствия")?;
            calendar(start,end).await?;
            let allowed=db::query!("SELECT coalesce(employee_id={employee},false) OR 'hr'=ANY(permissions)
                FROM live_access WHERE user_id={uid} AND depot_id={d}").scalar::<bool>().await?;
            if allowed!=Some(true){laravel::abort!(403,"Можно подать только своё заявление")}
            db::query!("INSERT INTO leave_requests(depot_id,employee_id,kind,starts,ends,reason,applicant)
                SELECT {d},id,{kind},{start}::text::date,{end}::text::date,{reason},{uid} FROM employees
                WHERE id={employee} AND hired<={start}::text::date AND (dismissed IS NULL OR dismissed>{end}::text::date)
                AND NOT EXISTS(SELECT 1 FROM leave_requests WHERE employee_id={employee} AND status IN ('pending','approved')
                  AND starts<={end}::text::date AND ends>={start}::text::date)
                RETURNING id").scalar::<i64>().await?
        }
        Decide{employee,id,status,note}=>{
            ensure(matches!(status.as_str(),"approved"|"rejected"|"cancelled"),"Неверное решение")?;
            let own=db::query!("SELECT coalesce(employee_id={employee},false) FROM live_access WHERE depot_id={d} AND user_id={uid}").scalar::<bool>().await?;
            ensure(own==Some(false),"Собственное заявление должен рассмотреть другой сотрудник")?;
            db::query!("UPDATE leave_requests l SET status={status},decision={note},decided_at=now(),approver={uid}
                WHERE id={id} AND employee_id={employee} AND (status='pending' OR (status='approved' AND {status}::text='cancelled'))
                AND ({status}::text<>'approved' OR (
                    EXISTS(SELECT 1 FROM employees e WHERE e.id={employee} AND (e.dismissed IS NULL OR e.dismissed>l.ends))
                    AND NOT EXISTS(SELECT 1 FROM work_time w WHERE w.employee_id={employee}
                      AND w.work_date<=l.ends AND w.work_date+(w.end_min-1)/1440>=l.starts)
                    AND NOT EXISTS(SELECT 1 FROM trip_events te JOIN crews c ON c.id=te.crew_id JOIN drivers r ON r.id=c.driver_id
                       JOIN shifts s ON s.id=te.shift_id WHERE r.employee_id={employee} AND te.kind='depart'
                       AND s.service_date+te.minute/1440 BETWEEN l.starts AND l.ends)
                )) RETURNING id").scalar::<i64>().await?
        }
        Hours{employee,date,start,end,pause,kind,note}=>{
            catalog::date_ok(date).await?;
            interval(*start,*end)?;
            ensure(*start<1440 && end-start<=1440 && *pause>=0 && *pause<end-start,"Проверь время перерыва и границы рабочего дня")?;
            ensure(matches!(kind.as_str(),"regular"|"overtime"|"training"|"standby"|"repair"),"Неизвестный вид времени")?;
            db::query!("WITH times AS (SELECT {date}::text::date AS dt,{start}::bigint AS a,{end}::bigint AS b)
                INSERT INTO work_time(depot_id,employee_id,work_date,start_min,end_min,pause,kind,rate,note,actor)
                SELECT {d},{employee},t.dt,t.a,t.b,{pause},{kind},j.rate,{note},{uid} FROM times t,employment j
                WHERE j.employee_id={employee} AND j.starts<=t.dt AND (j.ends IS NULL OR j.ends>t.dt+((t.b-1)/1440)::int)
                AND NOT EXISTS(SELECT 1 FROM leave_requests l WHERE l.employee_id={employee} AND l.status='approved'
                  AND l.starts<=t.dt+((t.b-1)/1440)::int AND l.ends>=t.dt)
                AND NOT EXISTS(SELECT 1 FROM work_time w WHERE w.employee_id={employee}
                  AND tsrange(w.work_date+w.start_min*interval '1 minute',w.work_date+w.end_min*interval '1 minute')
                  && tsrange(t.dt+t.a*interval '1 minute',t.dt+t.b*interval '1 minute')) RETURNING id").scalar::<i64>().await?
        }
        ApproveHours{employee,id}=>db::query!("UPDATE work_time SET approved_at=now(),approved_by={uid} WHERE id={id} AND employee_id={employee}
             AND approved_at IS NULL AND NOT EXISTS(SELECT 1 FROM depot_access a WHERE a.depot_id={d} AND a.user_id={uid} AND a.employee_id={employee})
             RETURNING id").scalar::<i64>().await?,
        DeleteHours{employee,id}=>db::query!("DELETE FROM work_time WHERE id={id} AND employee_id={employee} AND approved_at IS NULL RETURNING id").scalar::<i64>().await?,
        Check{employee,passed,note}=>db::query!("INSERT INTO duty_checks(depot_id,shift_id,employee_id,passed,note,actor)
               SELECT {d},{sid},{employee},{passed},{note},{uid} FROM drivers WHERE employee_id={employee}
               AND NOT EXISTS(SELECT 1 FROM depot_access WHERE depot_id={d} AND employee_id={employee} AND user_id={uid})
               RETURNING id").scalar::<i64>().await?,
        _=>unreachable!()
    };
    ensure(
        id.is_some(),
        "Проверь период работы, пересечения с табелем и отсутствиями, состояние записи и согласующего",
    )?;
    id.or_abort(422)
}
