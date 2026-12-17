use super::*;

#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    Purchase {
        part: i64,
        supplier: String,
        reference: String,
        qty: i64,
        price: i64,
        due: String,
    },
    Receive {
        purchase: i64,
        qty: i64,
        reference: String,
    },
    PaySupplier {
        purchase: i64,
        amount: i64,
        reference: String,
    },
    Prepare {
        employee: i64,
        bonus: i64,
        deduction: i64,
        reason: String,
    },
    Approve {
        sheet: i64,
    },
    Pay {
        sheet: i64,
        reference: String,
    },
}
impl Change {
    pub(super) fn permission(&self) -> &'static str {
        match self {
            Self::Purchase { .. } | Self::Receive { .. } => "stock",
            _ => "finance",
        }
    }
}
pub(super) async fn record(ctx: &Context, change: &Change) -> laravel::Result<Value> {
    use Change::*;
    let Context { depot: d, uid, sid, .. } = *ctx;
    let id=match change {
        Purchase{part,supplier,reference,qty,price,due}=>{
            text(supplier)?;text(reference)?;positive(*qty)?;money(*price)?;ensure(*price>0,"Нужна цена поставки")?;
            catalog::date_ok(due).await?;
            let supplier=supplier.trim();let reference=reference.trim();
            db::query!("INSERT INTO purchases(depot_id,part_id,supplier,reference,qty,price,due,actor)
                SELECT {d},id,{supplier},{reference},{qty},{price},{due}::text::date,{uid}
                FROM parts WHERE id={part} AND depot_id={d} ON CONFLICT DO NOTHING RETURNING id").scalar::<i64>().await?
        }
        Receive{purchase,qty,reference}=>{
            positive(*qty)?;text(reference)?;let reference=reference.trim();
            db::query!("INSERT INTO stock_moves(depot_id,part_id,kind,qty,price,actor,purchase_id,receipt)
                SELECT {d},part_id,'receive',{qty},price,{uid},id,{reference} FROM purchase_balance
                WHERE id={purchase} AND depot_id={d} AND received+{qty}<=qty
                ON CONFLICT DO NOTHING RETURNING id").scalar::<i64>().await?
        }
        PaySupplier{purchase,amount,reference}=>{
            text(reference)?;let reference=reference.trim();
            ensure((1..=1_000_000_000_000_000).contains(amount),"Проверь сумму оплаты")?;
            db::query!("INSERT INTO supplier_payments(depot_id,purchase_id,amount,reference,actor)
                SELECT {d},id,{amount},{reference},{uid} FROM purchase_balance
                WHERE id={purchase} AND depot_id={d} AND debt>={amount}
                ON CONFLICT DO NOTHING RETURNING id").scalar::<i64>().await?
        }
        Prepare{employee,bonus,deduction,reason}=>{
            text(reason)?;money(*bonus)?;money(*deduction)?;
            db::query!("INSERT INTO payroll(depot_id,employee_id,period,items,base,bonus,deduction,reason,author)
                SELECT {d},h.employee_id,h.period,h.items,h.base,{bonus},{deduction},{reason},{uid}
                FROM monthly_hours h JOIN shifts s ON s.id={sid} AND h.period=date_trunc('month',s.service_date::timestamp)::date
                WHERE h.depot_id={d} AND h.employee_id={employee} AND h.pending=0 AND h.items IS NOT NULL AND h.base+{bonus}>={deduction}
                AND NOT EXISTS(SELECT FROM depot_access a WHERE a.depot_id={d} AND a.user_id={uid} AND a.employee_id=h.employee_id)
                ON CONFLICT(depot_id,employee_id,period) DO UPDATE SET items=excluded.items,base=excluded.base,bonus=excluded.bonus,
                    deduction=excluded.deduction,reason=excluded.reason,author=excluded.author,prepared_at=now()
                WHERE payroll.approved_at IS NULL RETURNING id").scalar::<i64>().await?
        }
        Approve{sheet}=>db::query!("UPDATE payroll p SET approver={uid},approved_at=now() FROM monthly_hours h,shifts s
            WHERE p.id={sheet} AND p.depot_id={d} AND p.approved_at IS NULL AND s.id={sid}
            AND p.period=date_trunc('month',s.service_date::timestamp)::date AND h.depot_id=p.depot_id
            AND h.employee_id=p.employee_id AND h.period=p.period AND h.pending=0 AND h.items=p.items
            AND NOT EXISTS(SELECT FROM depot_access a WHERE a.depot_id={d} AND a.user_id={uid} AND a.employee_id=p.employee_id)
            RETURNING p.id").scalar::<i64>().await?,
        Pay{sheet,reference}=>{
            text(reference)?;
            db::query!("UPDATE payroll p SET paid_by={uid},paid_at=now(),reference={reference}
                FROM shifts s WHERE p.id={sheet} AND p.depot_id={d} AND s.id={sid}
                AND p.period=date_trunc('month',s.service_date::timestamp)::date AND p.approved_at IS NOT NULL AND p.paid_at IS NULL
                AND NOT EXISTS(SELECT FROM depot_access a WHERE a.depot_id={d} AND a.user_id={uid} AND a.employee_id=p.employee_id)
                RETURNING p.id").scalar::<i64>().await?
        }
    };
    ensure(
        id.is_some(),
        "Проверь номер документа, остаток, состояние расчёта и согласующего",
    )?;
    Ok(json!({"id":id}))
}
