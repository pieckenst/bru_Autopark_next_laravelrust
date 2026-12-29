CREATE TABLE purchases (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL, part_id bigint NOT NULL,
    supplier text NOT NULL, reference text NOT NULL, qty int NOT NULL CHECK(qty>0),
    price bigint NOT NULL CHECK(price>0), due date NOT NULL, actor bigint NOT NULL REFERENCES users,
    created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(depot_id,id), UNIQUE(depot_id,id,part_id),
    UNIQUE(depot_id,supplier,reference,part_id), FOREIGN KEY(depot_id,part_id) REFERENCES parts(depot_id,id)
);
ALTER TABLE stock_moves ADD COLUMN purchase_id bigint, ADD COLUMN receipt text,
    ADD FOREIGN KEY(depot_id,purchase_id,part_id) REFERENCES purchases(depot_id,id,part_id),
    ADD CHECK(purchase_id IS NULL OR (kind='receive' AND receipt IS NOT NULL)), ADD UNIQUE(purchase_id,receipt);
CREATE TABLE supplier_payments (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL, purchase_id bigint NOT NULL,
    reference text NOT NULL, amount bigint NOT NULL CHECK(amount>0), actor bigint NOT NULL REFERENCES users,
    paid_at timestamptz NOT NULL DEFAULT now(), FOREIGN KEY(depot_id,purchase_id) REFERENCES purchases(depot_id,id),
    UNIQUE(purchase_id,reference)
);
CREATE VIEW purchase_balance AS
 SELECT p.*,r.received,f.paid,r.received*p.price-f.paid AS debt
 FROM purchases p CROSS JOIN LATERAL (
    SELECT coalesce(sum(qty),0) AS received FROM stock_moves WHERE purchase_id=p.id
 ) r CROSS JOIN LATERAL (
    SELECT coalesce(sum(amount),0) AS paid FROM supplier_payments WHERE purchase_id=p.id
 ) f;

CREATE TABLE payroll (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL, employee_id bigint NOT NULL,
    period date NOT NULL CHECK(extract(day FROM period)=1), items jsonb NOT NULL,
    base bigint NOT NULL CHECK(base>=0), bonus bigint NOT NULL CHECK(bonus>=0),
    deduction bigint NOT NULL CHECK(deduction>=0 AND deduction<=base+bonus),
    net bigint GENERATED ALWAYS AS (base+bonus-deduction) STORED,
    reason text NOT NULL, author bigint NOT NULL REFERENCES users, prepared_at timestamptz NOT NULL DEFAULT now(),
    approver bigint REFERENCES users, approved_at timestamptz, paid_by bigint REFERENCES users, paid_at timestamptz, reference text,
    CHECK((approved_at IS NULL)=(approver IS NULL)), CHECK((paid_at IS NULL)=(paid_by IS NULL)),
    CHECK(paid_at IS NULL OR (approved_at IS NOT NULL AND reference IS NOT NULL)),
    UNIQUE(depot_id,employee_id,period), FOREIGN KEY(depot_id,employee_id) REFERENCES employees(depot_id,id)
);
-- Round each approved entry separately, using the rate recorded at the time of entry.
CREATE VIEW monthly_hours AS
 SELECT w.depot_id,w.employee_id,date_trunc('month',work_date::timestamp)::date AS period,
    count(*) FILTER(WHERE approved_at IS NULL) AS pending,
    jsonb_agg(jsonb_build_object('id',id,'day',work_date,'kind',kind,'minutes',minutes,'rate',rate,'amount',amount)
        ORDER BY work_date,start_min,id) FILTER(WHERE approved_at IS NOT NULL) AS items,
    coalesce(sum(amount) FILTER(WHERE approved_at IS NOT NULL),0) AS base
 FROM work_time w CROSS JOIN LATERAL (SELECT end_min-start_min-pause AS minutes) t
 CROSS JOIN LATERAL (SELECT round(rate::numeric*minutes/60) AS amount) m
 GROUP BY 1,2,3;
CREATE FUNCTION ledger_register(sid bigint,uid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object(
   'purchases',ARRAY(SELECT to_jsonb(p)||jsonb_build_object(
       'receipts',ARRAY(SELECT jsonb_build_object('reference',receipt,'qty',qty,'date',created_at)
            FROM stock_moves WHERE purchase_id=p.id ORDER BY id),
       'payments',ARRAY(SELECT jsonb_build_object('reference',reference,'amount',amount,'date',paid_at)
            FROM supplier_payments WHERE purchase_id=p.id AND 'finance'=ANY(a.permissions) ORDER BY id))
        FROM purchase_balance p WHERE p.depot_id=s.depot_id AND a.permissions && ARRAY['stock','finance'] ORDER BY p.id DESC),
   'wages',ARRAY(SELECT jsonb_build_object('employee',e.id,'name',e.name,'personnel_no',e.personnel_no,'period',h.period,
       'base',h.base,'pending',h.pending,'items',coalesce(h.items,'[]'),'sheet',to_jsonb(p),'stale',p.items IS DISTINCT FROM h.items)
       FROM monthly_hours h JOIN employee_directory e ON e.id=h.employee_id
       LEFT JOIN payroll p ON p.depot_id=h.depot_id AND p.employee_id=h.employee_id AND p.period=h.period
       WHERE h.depot_id=s.depot_id AND h.period=date_trunc('month',s.service_date::timestamp)::date
       AND 'finance'=ANY(a.permissions) ORDER BY e.name,e.id))
 FROM shifts s JOIN live_access a ON a.depot_id=s.depot_id WHERE s.id=sid AND a.user_id=uid
$$;
