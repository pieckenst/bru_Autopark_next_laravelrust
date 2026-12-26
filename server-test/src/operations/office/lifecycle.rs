use super::*;

pub(super) async fn record(ctx: &Context, change: &Change) -> laravel::Result<i64> {
    use Change::*;
    let Context { depot: d, uid, .. } = *ctx;
    let key=match change {
        Agreement{employee,number,start,end,probation,terms}=>{
            catalog::date_ok(start).await?;
            if let Some(last)=end{calendar(start,last).await?}
            if let Some(trial)=probation{
                calendar(start,trial).await?;
                if let Some(last)=end{calendar(trial,last).await?}
            }
            db::query!("INSERT INTO agreements(depot_id,employee_id,number,starts,ends,probation_until,terms,actor)
                SELECT {d},id,{number},{start}::text::date,{end}::text::date,{probation}::text::date,{terms},{uid}
                FROM employees WHERE id={employee} AND hired<={start}::text::date AND (dismissed IS NULL OR {end}::text::date<dismissed)
                AND NOT EXISTS(SELECT 1 FROM agreements WHERE employee_id={employee}
                    AND daterange(starts,ends,'[]') && daterange({start}::text::date,{end}::text::date,'[]'))
                ON CONFLICT DO NOTHING RETURNING id").scalar::<i64>().await?
        }
        EndAgreement{employee,id,date,reason}=>{
            catalog::date_ok(date).await?;
            db::query!("UPDATE agreements SET ends={date}::text::date,probation_until=CASE WHEN probation_until>{date}::text::date THEN {date}::text::date ELSE probation_until END,end_reason={reason}
                WHERE id={id} AND employee_id={employee} AND starts<={date}::text::date
                AND (ends IS NULL OR ends>{date}::text::date) AND end_reason IS NULL RETURNING id").scalar::<i64>().await?
        }
        Entitlement{employee,year,allotted,carry,basis}=>{
            ensure((1900..=9999).contains(year)&&(0..=366).contains(allotted)&&(0..=366).contains(carry),"Проверь год и количество дней")?;
            db::query!("INSERT INTO annual_entitlements(depot_id,employee_id,year,allotted,carry,basis)
                VALUES({d},{employee},{year},{allotted},{carry},{basis})
                ON CONFLICT(employee_id,year) DO UPDATE SET allotted=excluded.allotted,carry=excluded.carry,basis=excluded.basis
                RETURNING id").scalar::<i64>().await?
        }
        Course{kind,title,provider,start,end,capacity}=>{
            calendar(start,end).await?;positive(*capacity)?;
            ensure(matches!(kind.as_str(),"training"|"assessment"|"safety"),"Проверь вид обучения")?;
            db::query!("INSERT INTO training_sessions(depot_id,title,kind,provider,starts,ends,capacity)
                VALUES({d},{title},{kind},{provider},{start}::text::date,{end}::text::date,{capacity})
                ON CONFLICT DO NOTHING RETURNING id").scalar::<i64>().await?
        }
        Enroll{employee,course}=>{
            db::query!("INSERT INTO enrollment(depot_id,employee_id,course_id)
                SELECT {d},{employee},c.id FROM training_sessions c JOIN employees e ON e.id={employee}
                WHERE c.id={course} AND c.depot_id={d} AND e.hired<=c.starts AND (e.dismissed IS NULL OR e.dismissed>c.ends)
                AND c.capacity>(SELECT count(*) FROM enrollment n WHERE n.course_id=c.id AND n.status<>'cancelled')
                AND NOT EXISTS(SELECT 1 FROM enrollment n JOIN training_sessions t ON t.id=n.course_id WHERE n.employee_id={employee}
                    AND n.status<>'cancelled' AND c.starts<=t.ends AND c.ends>=t.starts)
                AND NOT EXISTS(SELECT 1 FROM leave_requests l WHERE l.employee_id={employee} AND l.status='approved' AND l.starts<=c.ends AND l.ends>=c.starts)
                AND NOT driving_overlaps({employee},c.starts,c.ends+1)
                AND NOT repair_overlaps({employee},c.starts,c.ends+1)
                ON CONFLICT(employee_id,course_id) DO UPDATE SET status='planned',note=NULL,credential_id=NULL,recorded_by=NULL
                WHERE enrollment.status='cancelled'  RETURNING id").scalar::<i64>().await?
        }
        Result{employee,id,status,note,serial,expires}=>{
            ensure(matches!(status.as_str(),"passed"|"failed"|"cancelled"),"Проверь результат")?;
            let document=if status=="passed"{
                let serial=serial.as_deref().or_abort(422)?;
                if let Some(date)=expires{catalog::date_ok(date).await?}
                let c=db::query!("INSERT INTO credentials(depot_id,employee_id,kind,title,serial,issuer,issued,expires,mandatory)
                    SELECT {d},{employee},t.kind,t.title,{serial},t.provider,t.ends,{expires}::text::date,false
                    FROM enrollment n JOIN training_sessions t ON t.id=n.course_id
                    WHERE n.id={id} AND n.employee_id={employee} AND n.status='planned' AND t.ends<=current_date
                    AND ({expires}::text IS NULL OR {expires}::text::date>=t.ends)
                    ON CONFLICT DO NOTHING RETURNING id").scalar::<i64>().await?;
                ensure(c.is_some(),"Курс ещё не окончен или реквизиты свидетельства недействительны")?;
                c
            }else{None};
            db::query!("UPDATE enrollment n SET status={status},note={note},credential_id={document},recorded_by={uid}
                FROM training_sessions t WHERE n.id={id} AND n.employee_id={employee} AND n.status='planned'
                AND t.id=n.course_id AND ({status}::text='cancelled' OR t.ends<=current_date) RETURNING n.id").scalar::<i64>().await?
        }
        _=>unreachable!()
    };
    ensure(
        key.is_some(),
        "Проверь сроки договора, пересечения, свободные места, статус и уникальность записи",
    )?;
    key.or_abort(422)
}

pub(super) async fn balance(employee: i64) -> laravel::Result<()> {
    let valid =
        db::query!("SELECT NOT EXISTS(SELECT 1 FROM leave_balance WHERE employee_id={employee} AND remaining<0)")
            .scalar::<bool>()
            .await?;
    ensure(
        valid == Some(true),
        "Недостаточно дней трудового отпуска в одном из календарных лет",
    )
}
