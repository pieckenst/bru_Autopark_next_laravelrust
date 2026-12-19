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
                WHERE id={id} AND employee_id={employee} AND applicant<>{uid} AND (status='pending' OR (status='approved' AND {status}::text='cancelled'))
                AND ({status}::text<>'approved' OR (
                    EXISTS(SELECT 1 FROM employees e WHERE e.id={employee} AND (e.dismissed IS NULL OR e.dismissed>l.ends))
                    AND NOT EXISTS(SELECT 1 FROM enrollment n JOIN training_sessions t ON t.id=n.course_id
                      WHERE n.employee_id={employee} AND n.status<>'cancelled' AND t.starts<=l.ends AND t.ends>=l.starts)
                    AND NOT EXISTS(SELECT 1 FROM work_time w WHERE w.employee_id={employee}
                      AND w.work_date<=l.ends AND w.work_date+(w.end_min-1)/1440>=l.starts)
                    AND NOT driving_overlaps({employee},l.starts,l.ends+1)
                    AND NOT repair_overlaps({employee},l.starts,l.ends+1)
                    AND (l.kind<>'annual' OR NOT EXISTS(
                        SELECT 1 FROM generate_series(extract(year FROM l.starts)::int,extract(year FROM l.ends)::int) AS y(yr)
                        WHERE NOT EXISTS(SELECT 1 FROM annual_entitlements q WHERE q.employee_id={employee} AND q.year=y.yr)))
                )) RETURNING id").scalar::<i64>().await?
        }
        Schedule{employee,scheduled}=>db::query!("UPDATE employees SET scheduled={scheduled} WHERE id={employee} RETURNING id").scalar::<i64>().await?,
        RemoveDuty{employee,id}=>db::query!("DELETE FROM duties WHERE id={id} AND employee_id={employee} RETURNING id").scalar::<i64>().await?,
        Duty{employee,first,last,pattern,start,end,pause,kind}=>{
            calendar(first,last).await?;
            interval(*start,*end)?;
            ensure(*start<1440 && end-start<=1440 && *pause>=0 && *pause<end-start,"Проверь перерыв и границы рабочего дня")?;
            ensure(matches!(kind.as_str(),"regular"|"training"|"standby"|"repair") && matches!(pattern.as_str(),"daily"|"workdays"|"2on2off"|"alternate"),"Неверный график")?;
            let result=db::query!("WITH params AS (SELECT {first}::text::date AS a,{last}::text::date AS b),
              windows AS (SELECT (a+i)+{start}::bigint*interval '1 minute' AS lo,(a+i)+{end}::bigint*interval '1 minute' AS hi
                FROM params,generate_series(0,CASE WHEN b-a<=365 THEN b-a ELSE -1 END) i
                WHERE CASE {pattern}::text WHEN 'workdays' THEN extract(isodow FROM a+i)<=5 WHEN '2on2off' THEN i%4<2
                WHEN 'alternate' THEN i%2=0 ELSE true END),
              valid AS (SELECT * FROM windows w WHERE EXISTS(SELECT 1 FROM employment j WHERE j.employee_id={employee}
                  AND j.starts<=lo::date AND (j.ends IS NULL OR j.ends>(hi-interval '1 second')::date))
                AND NOT EXISTS(SELECT 1 FROM duties r WHERE r.employee_id={employee} AND r.starts<hi AND r.ends>lo)
                AND NOT EXISTS(SELECT 1 FROM leave_requests l WHERE l.employee_id={employee} AND l.status='approved'
                  AND l.starts<hi AND (l.ends+1)>lo)),
              added AS (INSERT INTO duties(depot_id,employee_id,starts,ends,pause,kind,created_by)
                SELECT {d},{employee},lo,hi,{pause},{kind},{uid} FROM valid WHERE (SELECT count(*) FROM valid)=(SELECT count(*) FROM windows)
                RETURNING id) SELECT min(id) FROM added HAVING count(*)>0").scalar::<i64>().await?;
            ensure(result.is_some(),"Весь график отклонён. Проверь пересечения, отсутствие, период работы и диапазон до 366 дней")?;
            result
        }
        Hours{employee,date,start,end,pause,kind,note}=>{
            catalog::date_ok(date).await?;
            let closed = db::query!("SELECT to_char(period,'MM.YYYY') FROM payroll
                WHERE depot_id={d} AND employee_id={employee} AND approved_at IS NOT NULL
                AND period=date_trunc('month',{date}::text::date::timestamp)::date").scalar::<String>().await?;
            if let Some(period) = closed {
                laravel::abort!(422, "Табель за {} закрыт после утверждения начислений",period);
            }
            interval(*start,*end)?;
            ensure(*start<1440 && end-start<=1440 && *pause>=0 && *pause<end-start,"Проверь время перерыва и границы рабочего дня")?;
            ensure(matches!(kind.as_str(),"regular"|"overtime"|"training"|"standby"|"repair"),"Неизвестный вид времени")?;
            db::query!("WITH times AS (SELECT {date}::text::date AS dt,{start}::bigint AS a,{end}::bigint AS b)
                INSERT INTO work_time(depot_id,employee_id,work_date,start_min,end_min,pause,kind,rate,note,actor)
                SELECT {d},{employee},t.dt,t.a,t.b,{pause},{kind},j.rate,{note},{uid} FROM times t,employment j
                WHERE j.employee_id={employee} AND contracted({employee},t.dt) AND contracted({employee},t.dt+((t.b-1)/1440)::int)
                AND NOT EXISTS(SELECT FROM payroll p WHERE p.employee_id={employee} AND p.depot_id={d} AND p.approved_at IS NOT NULL AND p.period=date_trunc('month',t.dt::timestamp)::date)
                AND j.starts<=t.dt AND (j.ends IS NULL OR j.ends>t.dt+((t.b-1)/1440)::int)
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
