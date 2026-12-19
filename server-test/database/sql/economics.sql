-- A completed reading captures measured quantities, not an estimate from purchases.
CREATE TABLE fuel_statements (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    shift_id bigint NOT NULL, crew_id bigint NOT NULL, before_ml bigint NOT NULL, after_ml bigint NOT NULL,
    initial_km bigint NOT NULL, final_km bigint NOT NULL, bought_ml bigint NOT NULL, norm_ml_km int NOT NULL,
    actor bigint NOT NULL REFERENCES users, recorded_at timestamptz NOT NULL DEFAULT now(),
    reopened_by bigint REFERENCES users, correction text,
    CHECK(before_ml>=0 AND after_ml>=0 AND before_ml+bought_ml>=after_ml),
    CHECK(final_km>=initial_km AND initial_km>=0),
    FOREIGN KEY(shift_id,crew_id) REFERENCES crews(shift_id,id)
);
CREATE UNIQUE INDEX fuel_closed ON fuel_statements(crew_id) WHERE reopened_by IS NULL;
CREATE VIEW fuel_usage AS
 SELECT f.*,final_km-initial_km AS distance, before_ml+bought_ml-after_ml AS used_ml,
   (final_km-initial_km)*norm_ml_km AS expected_ml,
   (before_ml+bought_ml-after_ml)-(final_km-initial_km)*norm_ml_km AS variance
 FROM fuel_statements f WHERE reopened_by IS NULL;

-- Each fact table is aggregated before joining, so quantities never multiply by the number of tickets.
CREATE FUNCTION operating_month(did bigint,day date) RETURNS SETOF jsonb LANGUAGE sql STABLE AS $$
 WITH days AS (
    SELECT generate_series(date_trunc('month',day::timestamp),date_trunc('month',day::timestamp)+interval '1 month'-interval '1 day',interval '1 day')::date AS dt
 ), calendar AS (
    SELECT s.service_date AS dt,s.id FROM shifts s JOIN days d ON d.dt=s.service_date WHERE s.depot_id=did
 ), routes AS (
    SELECT s.dt,count(*) AS planned,count(t.arrived) AS completed,count(t.cancelled) AS cancelled,
           sum(t.revenue) AS revenue,sum(t.sold-t.refunds) AS passengers,
           coalesce(sum(t.meters) FILTER(WHERE t.arrived IS NOT NULL),0) AS meters
    FROM calendar s JOIN trip_status t ON t.shift_id=s.id GROUP BY s.dt
 ), fuel AS (
    SELECT s.dt,sum(f.cost) AS purchases FROM calendar s JOIN fuel_entries f ON f.shift_id=s.id GROUP BY s.dt
 ), wages AS (
    SELECT w.work_date AS dt,sum(round(w.rate*(w.end_min-w.start_min-w.pause)/60.0)) AS payroll
    FROM work_time w JOIN days d ON w.work_date=d.dt WHERE w.depot_id=did AND w.approved_at IS NOT NULL GROUP BY w.work_date
 ), repairs AS (
    SELECT d.dt,sum(coalesce(w.labor_cost,0)) AS labor,sum(coalesce(p.cost,0)) AS materials
    FROM days d JOIN work_orders w ON w.starts::date=d.dt LEFT JOIN LATERAL
      (SELECT sum(b.cost) AS cost FROM part_balances b WHERE b.order_id=w.id) p ON true
    WHERE w.depot_id=did GROUP BY d.dt
 )
 SELECT jsonb_build_object('day',d.dt,'planned',coalesce(r.planned,0),'completed',coalesce(r.completed,0),
    'cancelled',coalesce(r.cancelled,0),'revenue',coalesce(r.revenue,0),'tickets',coalesce(r.passengers,0),'meters',coalesce(r.meters,0),
    'fuel',coalesce(f.purchases,0),'labor',coalesce(o.labor,0),'materials',coalesce(o.materials,0),
    'payroll',coalesce(w.payroll,0))
 FROM days d LEFT JOIN calendar c USING(dt) LEFT JOIN routes r USING(dt) LEFT JOIN fuel f USING(dt)
 LEFT JOIN repairs o USING(dt) LEFT JOIN wages w USING(dt)
 WHERE c.id IS NOT NULL OR o.dt IS NOT NULL OR w.dt IS NOT NULL ORDER BY d.dt;
$$;

CREATE FUNCTION economics(sid bigint,uid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object(
   'consumption',ARRAY(SELECT to_jsonb(f) FROM fuel_usage f WHERE f.shift_id=sid
       AND a.permissions && ARRAY['dispatcher','finance'] ORDER BY f.crew_id),
   'month',CASE WHEN 'finance'=ANY(a.permissions) THEN ARRAY(SELECT * FROM operating_month(s.depot_id,s.service_date))
         ELSE ARRAY[]::jsonb[] END)
 FROM shifts s JOIN live_access a ON s.depot_id=a.depot_id WHERE s.id=sid AND a.user_id=uid;
$$;
