use super::*;

pub(crate) async fn validate_membership(
    d: i64,
    employee: Option<i64>,
    role: &str,
    except: Option<i64>,
) -> laravel::Result<()> {
    ensure(
        matches!(
            role,
            "admin"
                | "dispatcher"
                | "mechanic"
                | "cashier"
                | "stock"
                | "hr"
                | "finance"
                | "supervisor"
                | "employee"
                | "viewer"
        ),
        "Неизвестная роль",
    )?;
    if let Some(e) = employee {
        db::query!(
            "SELECT id FROM employees WHERE depot_id={d} AND id={e} AND (
                (dismissed IS NULL AND (hired<=current_date OR {role}::text<>'admin'))
                OR ({role}::text<>'admin' AND (dismissed>current_date OR EXISTS(
                  SELECT 1 FROM depot_access a WHERE a.depot_id={d} AND a.user_id={except} AND a.employee_id={e}))))"
        )
        .scalar::<i64>()
        .await?
        .or_abort(422)?;
        let busy = db::query!(
            "SELECT EXISTS(SELECT 1 FROM depot_access WHERE depot_id={d} AND employee_id={e}
            AND user_id IS DISTINCT FROM {except})"
        )
        .scalar::<bool>()
        .await?
        .unwrap_or(true);
        ensure(!busy, "У сотрудника уже есть учётная запись")?;
    }
    Ok(())
}
pub(crate) async fn local_account(d: i64, target: i64) -> laravel::Result<()> {
    db::query!(
        "SELECT user_id FROM depot_access WHERE user_id={target} AND depot_id={d}
      AND NOT EXISTS(SELECT 1 FROM depot_access WHERE user_id={target} AND depot_id<>{d})"
    )
    .scalar::<i64>()
    .await?
    .or_abort(403)?;
    Ok(())
}
pub(super) async fn record(ctx: &Context, change: &Change, action: &str, payload: &Value) -> laravel::Result<Value> {
    use Change::*;
    let Context { depot: d, uid, .. } = *ctx;
    let subject = payload["target"].as_i64();
    let mut details = payload.clone();
    if let Some(target) = subject {
        ensure(
            target != uid,
            "Нельзя менять собственные полномочия или блокировать текущую запись",
        )?;
        db::query!("SELECT user_id FROM depot_access WHERE depot_id={d} AND user_id={target}")
            .scalar::<i64>()
            .await?
            .or_abort(404)?;
    }
    match change {
        Secondary { target, role, grant } => {
            validate_membership(d, None, role, None).await?;
            ensure(
                !matches!(role.as_str(), "admin" | "viewer" | "employee"),
                "Эту роль нельзя совмещать",
            )?;
            if *grant {
                db::query!(
                    "INSERT INTO secondary_roles(depot_id,user_id,role)
                    SELECT {d},{target},{role} FROM depot_access a WHERE a.depot_id={d} AND a.user_id={target}
                    AND a.enabled AND a.role NOT IN ('admin',{role}) ON CONFLICT DO NOTHING RETURNING user_id"
                )
                .scalar::<i64>()
                .await?
                .or_abort(422)?;
            } else {
                db::query!("DELETE FROM secondary_roles WHERE depot_id={d} AND user_id={target} AND role={role} RETURNING user_id")
                    .scalar::<i64>().await?.or_abort(422)?;
            }
        }
        Membership {
            target,
            employee,
            role,
            enabled,
            unlink,
        } => {
            if employee.is_none() && !unlink {
                db::query!(
                    "SELECT user_id FROM depot_access WHERE depot_id={d} AND user_id={target} AND employee_id IS NULL"
                )
                .scalar::<i64>()
                .await?
                .or_abort(422)?;
            }
            ensure(
                !unlink || (employee.is_none() && !enabled),
                "Проверь отвязку личного дела",
            )?;
            if *unlink {
                let previous = db::query!(
                    "SELECT employee_id FROM depot_access WHERE depot_id={d} AND user_id={target} AND employee_id IS NOT NULL"
                )
                .scalar::<i64>()
                .await?
                .or_abort(422)?;
                details["previous_employee_id"] = json!(previous);
            }
            validate_membership(d, *employee, role, subject).await?;
            db::query!(
                "UPDATE depot_access SET role={role},enabled={enabled},employee_id={employee}
                WHERE depot_id={d} AND user_id={target}"
            )
            .update()
            .await?;
            db::query!(
                "DELETE FROM secondary_roles WHERE depot_id={d} AND user_id={target}
                AND (role={role} OR {role}::text='admin' OR NOT {enabled})"
            )
            .delete()
            .await?;
            if !enabled {
                db::query!("UPDATE delegated_access SET revoked_at=now(),revoked_by={uid} WHERE user_id={target} AND depot_id={d} AND revoked_at IS NULL").update().await?;
            }
            db::query!(
                "DELETE FROM sessions WHERE user_id={target} AND NOT EXISTS
                (SELECT 1 FROM depot_access WHERE user_id={target} AND depot_id<>{d})"
            )
            .delete()
            .await?;
        }
        Identity { target, name, email } => {
            local_account(d, *target).await?;
            let email = email.trim().to_lowercase();
            ensure(
                name.len() <= 200 && crate::models::valid_address(&email),
                "Проверь имя и адрес почты",
            )?;
            db::query!("SELECT pg_advisory_xact_lock(hashtextextended({email},0))")
                .select()
                .await?;
            let n = db::query!(
                "UPDATE users SET name={name},email={email},email_verified_at=CASE WHEN lower(email)={email} THEN email_verified_at END,updated_at=now()
                WHERE id={target} AND NOT EXISTS(SELECT 1 FROM users WHERE lower(email)={email} AND id<>{target})"
            )
            .update()
            .await?;
            ensure(n == 1, "Эта почта уже занята")?;
        }
        Sessions { target } => {
            local_account(d, *target).await?;
            db::query!("DELETE FROM sessions WHERE user_id={target}")
                .delete()
                .await?;
        }
        Policy { require_check } => {
            db::query!("UPDATE depots SET require_check={require_check} WHERE id={d}")
                .update()
                .await?;
        }
        RolePermission {
            role,
            capability,
            grant,
        } => {
            validate_membership(d, None, role, None).await?;
            ensure(role != "admin", "Права администратора фиксированы")?;
            let n = if *grant {
                db::query!("INSERT INTO role_capabilities SELECT {d},{role},code FROM capability_catalog WHERE code={capability}
                    ON CONFLICT DO NOTHING").insert().await?;
                db::query!("SELECT count(*) FROM role_capabilities WHERE depot_id={d} AND role={role} AND capability={capability}")
                    .scalar::<i64>().await?.unwrap_or(0) as u64
            } else {
                db::query!(
                    "DELETE FROM role_capabilities WHERE depot_id={d} AND role={role} AND capability={capability}"
                )
                .delete()
                .await?
            };
            ensure(n == 1, "Неизвестное полномочие или оно уже снято")?;
        }
        Delegate {
            target,
            capability,
            start,
            end,
            reason,
        } => {
            calendar(start, end).await?;
            db::query!("INSERT INTO delegated_access(depot_id,user_id,capability,starts,ends,reason,grantor)
                SELECT {d},{target},code,{start}::text::date,{end}::text::date,{reason},{uid} FROM capability_catalog
                WHERE code={capability} AND EXISTS(SELECT 1 FROM depot_access WHERE depot_id={d} AND user_id={target} AND enabled) AND NOT EXISTS(SELECT 1 FROM delegated_access WHERE user_id={target} AND depot_id={d}
                AND capability={capability} AND revoked_at IS NULL AND starts<={end}::text::date AND ends>={start}::text::date)
                RETURNING id").scalar::<i64>().await?.or_abort(422)?;
        }
        Withdraw { id, target } => {
            let n = db::query!(
                "UPDATE delegated_access SET revoked_at=now(),revoked_by={uid}
                WHERE depot_id={d} AND user_id={target} AND id={id} AND revoked_at IS NULL"
            )
            .update()
            .await?;
            ensure(n == 1, "Делегирование уже прекращено")?;
        }
        _ => unreachable!(),
    }
    let id = db::query!(
        "INSERT INTO security_events(depot_id,actor,target,action,details)
        VALUES({d},{uid},{subject},{action},{details}) RETURNING id"
    )
    .scalar::<i64>()
    .await?
    .or_abort(409)?;
    Ok(json!({"id":id}))
}
