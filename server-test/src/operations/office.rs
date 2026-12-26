use super::*;
mod attendance;
mod employment;
mod lifecycle;
mod permissions;
pub(crate) use permissions::{local_account, validate_membership};

#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    Secondary {
        target: i64,
        role: String,
        grant: bool,
    },
    Agreement {
        employee: i64,
        number: String,
        start: String,
        end: Option<String>,
        probation: Option<String>,
        terms: String,
    },
    EndAgreement {
        employee: i64,
        id: i64,
        date: String,
        reason: String,
    },
    Entitlement {
        employee: i64,
        year: i64,
        allotted: i64,
        carry: i64,
        basis: String,
    },
    Course {
        title: String,
        kind: String,
        provider: String,
        start: String,
        end: String,
        capacity: i64,
    },
    Enroll {
        employee: i64,
        course: i64,
    },
    Result {
        employee: i64,
        id: i64,
        status: String,
        note: String,
        serial: Option<String>,
        expires: Option<String>,
    },

    Department {
        id: Option<i64>,
        parent: Option<i64>,
        code: String,
        name: String,
        active: bool,
    },
    Position {
        id: Option<i64>,
        department: i64,
        title: String,
        specialty: String,
        slots: i64,
        hourly: i64,
        requirements: Option<String>,
        active: bool,
    },
    Rule {
        position: i64,
        kind: String,
        title: String,
    },
    RemoveRule {
        id: i64,
    },
    Hire {
        number: String,
        surname: String,
        given: String,
        patronymic: Option<String>,
        phone: Option<String>,
        email: Option<String>,
        position: i64,
        date: String,
        order: String,
        basis: String,
    },
    Profile {
        employee: i64,
        number: String,
        surname: String,
        given: String,
        patronymic: Option<String>,
        phone: Option<String>,
        email: Option<String>,
        birth: Option<String>,
        address: Option<String>,
    },
    Transfer {
        employee: i64,
        position: i64,
        date: String,
        order: String,
        basis: String,
    },
    Dismiss {
        employee: i64,
        date: String,
        order: String,
        basis: String,
    },
    Contact {
        employee: i64,
        name: String,
        relation: String,
        phone: String,
        priority: bool,
    },
    DeleteContact {
        id: i64,
        employee: i64,
    },
    Credential {
        employee: i64,
        kind: String,
        title: String,
        serial: String,
        issuer: String,
        issued: String,
        expires: Option<String>,
        mandatory: bool,
    },
    Revoke {
        employee: i64,
        id: i64,
        date: String,
        reason: String,
    },
    Leave {
        employee: i64,
        kind: String,
        start: String,
        end: String,
        reason: String,
    },
    Decide {
        employee: i64,
        id: i64,
        status: String,
        note: String,
    },
    Schedule {
        employee: i64,
        scheduled: bool,
    },
    Duty {
        employee: i64,
        first: String,
        last: String,
        pattern: String,
        start: i64,
        end: i64,
        pause: i64,
        kind: String,
    },
    RemoveDuty {
        employee: i64,
        id: i64,
    },
    Hours {
        employee: i64,
        date: String,
        start: i64,
        end: i64,
        pause: i64,
        kind: String,
        note: Option<String>,
    },
    ApproveHours {
        employee: i64,
        id: i64,
    },
    DeleteHours {
        employee: i64,
        id: i64,
    },
    Check {
        employee: i64,
        passed: bool,
        note: String,
    },
    Policy {
        require_check: bool,
    },
    Membership {
        target: i64,
        employee: Option<i64>,
        role: String,
        enabled: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        unlink: bool,
    },
    Identity {
        target: i64,
        name: String,
        email: String,
    },
    Sessions {
        target: i64,
    },
    RolePermission {
        role: String,
        capability: String,
        grant: bool,
    },
    Delegate {
        target: i64,
        capability: String,
        start: String,
        end: String,
        reason: String,
    },
    Withdraw {
        id: i64,
        target: i64,
    },
}
impl Change {
    pub(super) fn permission(&self) -> &'static str {
        use Change::*;
        match self {
            Secondary { .. }
            | Membership { .. }
            | Identity { .. }
            | RolePermission { .. }
            | Delegate { .. }
            | Withdraw { .. }
            | Sessions { .. }
            | Policy { .. } => "admin",
            Leave { .. } => "request",
            Decide { .. } => "approve_leave",
            Duty { .. } | RemoveDuty { .. } | Hours { .. } | DeleteHours { .. } => "time",
            ApproveHours { .. } => "approve_time",
            Check { .. } => "control",
            _ => "hr",
        }
    }
}

async fn calendar(a: &str, b: &str) -> laravel::Result<()> {
    super::catalog::date_ok(a).await?;
    super::catalog::date_ok(b).await?;
    ensure(a <= b, "Конец периода раньше начала")
}

pub(super) async fn record(ctx: &Context, change: &Change) -> laravel::Result<Value> {
    use Change::*;
    let Context { depot: d, uid, .. } = *ctx;
    let payload = serde_json::to_value(change)?;
    let action = payload["action"].as_str().or_abort(422)?;
    for v in payload.as_object().or_abort(422)?.values() {
        if let Some(s) = v.as_str() {
            text(s)?
        }
    }
    if change.permission() == "admin" {
        return permissions::record(ctx, change, action, &payload).await;
    }
    let mut emp = payload["employee"].as_i64();
    if let Some(e) = emp {
        db::query!("SELECT id FROM employees WHERE id={e} AND depot_id={d}")
            .scalar::<i64>()
            .await?
            .or_abort(404)?;
    }
    let id = match change {
        Agreement { .. } | EndAgreement { .. } | Entitlement { .. } | Course { .. } | Enroll { .. } | Result { .. } => {
            lifecycle::record(ctx, change).await?
        }
        Duty { .. }
        | RemoveDuty { .. }
        | Schedule { .. }
        | Leave { .. }
        | Decide { .. }
        | Hours { .. }
        | DeleteHours { .. }
        | ApproveHours { .. }
        | Check { .. } => attendance::record(ctx, change).await?,
        _ => employment::record(ctx, change).await?,
    };
    if let Entitlement { employee, .. } | Decide { employee, .. } = change {
        lifecycle::balance(*employee).await?;
    }
    if matches!(change, Hire { .. }) {
        emp = Some(id)
    }
    db::query!(
        "INSERT INTO personnel_events(depot_id,employee_id,actor,action,details)
        VALUES({d},{emp},{uid},{action},{payload})"
    )
    .insert()
    .await?;
    Ok(json!({"id":id}))
}
