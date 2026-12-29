-- Duty windows are local wall-clock intervals, including shifts crossing midnight.
CREATE TABLE duties (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL,employee_id bigint NOT NULL,
    starts timestamp NOT NULL, ends timestamp NOT NULL,
    pause int NOT NULL CHECK(pause>=0), kind text NOT NULL CHECK(kind IN ('regular','standby','training','repair')),
    created_by bigint NOT NULL REFERENCES users,
    CHECK(ends<=starts+interval '24 hours' AND starts+pause*interval '1 minute'<ends),
    UNIQUE(employee_id,starts),
    FOREIGN KEY(depot_id,employee_id) REFERENCES employees(depot_id,id)
);
CREATE INDEX duty_windows ON duties(employee_id,starts,ends);
ALTER TABLE employees ADD COLUMN scheduled boolean NOT NULL DEFAULT false;
CREATE FUNCTION duty_issue(eid bigint,a timestamp,b timestamp) RETURNS text LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN e.scheduled AND NOT EXISTS (
   SELECT 1 FROM duties r WHERE r.employee_id=eid AND r.starts<=a AND r.ends>=b AND r.kind<>'training'
 ) THEN 'вне рабочего графика' ELSE coalesce(eligibility(eid,a::date),eligibility(eid,(b-interval '1 second')::date)) END
 FROM employees e WHERE e.id=eid;
$$;
ALTER TABLE work_orders ADD COLUMN technician bigint;
ALTER TABLE work_orders ADD FOREIGN KEY(depot_id,technician) REFERENCES employees(depot_id,id);
CREATE INDEX technician_windows ON work_orders(technician,starts,ends);
CREATE FUNCTION technician_issue(eid bigint,a timestamp,b timestamp) RETURNS text LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN eid IS NULL THEN NULL
 WHEN NOT EXISTS(SELECT 1 FROM employment e JOIN positions p ON p.id=e.position_id
    WHERE e.employee_id=eid AND p.specialty='mechanic' AND e.starts<=a::date AND
    (e.ends IS NULL OR e.ends>(b-interval '1 second')::date)) THEN 'нет назначения механиком'
 ELSE duty_issue(eid,a,b) END;
$$;

CREATE TABLE service_plans (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL, bus_id bigint NOT NULL,
    title text NOT NULL, every_km integer NOT NULL CHECK(every_km>0), every_days integer NOT NULL CHECK(every_days>0),
    due_km bigint NOT NULL CHECK(due_km>=0), due_date date NOT NULL,
    UNIQUE(bus_id,title), UNIQUE(depot_id,id),
    FOREIGN KEY(depot_id,bus_id) REFERENCES buses(depot_id,id)
);
ALTER TABLE incidents ADD COLUMN plan_id bigint;
ALTER TABLE incidents ADD FOREIGN KEY(depot_id,plan_id) REFERENCES service_plans(depot_id,id);
ALTER TABLE incidents ADD COLUMN serviced_km bigint;
ALTER TABLE incidents ADD COLUMN serviced_on date;

CREATE OR REPLACE VIEW crew_status AS
    SELECT c.*,b.number,b.capacity,b.model,b.odometer,b.norm_ml_km,d.name AS driver,d.license_until,
      check_result.issue IS NULL AS licensed, i.id AS ban,d.employee_id,check_result.issue AS personnel_issue,
      (SELECT 'требуется ТО · '||p.title FROM service_plans p WHERE p.bus_id=c.bus_id
      AND (p.due_date<=s.service_date+(c.until_min-1)/1440 OR p.due_km<=b.odometer)
      ORDER BY p.due_date,p.id LIMIT 1) AS service_issue
    FROM crews c JOIN buses b ON b.id=c.bus_id JOIN drivers d ON d.id=c.driver_id
    JOIN shifts s ON s.id=c.shift_id LEFT JOIN incidents i ON i.bus_id=b.id AND i.closed_at IS NULL
    CROSS JOIN LATERAL (SELECT coalesce(driver_issue(d.employee_id,s.id,c.available,c.until_min),
       duty_issue(d.employee_id,s.service_date+c.available*interval '1 minute',s.service_date+c.until_min*interval '1 minute')) AS issue) check_result;

-- Keep the original route of each replacement in addition to the current crew.
CREATE TABLE driver_changes (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, shift_id bigint NOT NULL,crew_id bigint NOT NULL,
    previous bigint NOT NULL REFERENCES drivers, replacement bigint NOT NULL REFERENCES drivers,
    reason text NOT NULL, actor bigint NOT NULL REFERENCES users, changed_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY(shift_id,crew_id) REFERENCES crews(shift_id,id)
);
CREATE TABLE staffing_orders (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL, employee_id bigint NOT NULL,
    order_no text NOT NULL, effective date NOT NULL, kind text NOT NULL, basis text NOT NULL, job_title text,
    actor bigint NOT NULL REFERENCES users, created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY(depot_id,employee_id) REFERENCES employees(depot_id,id)
);
CREATE FUNCTION record_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.action IN ('hire','transfer','dismiss') THEN
    INSERT INTO staffing_orders(depot_id,employee_id,order_no,effective,kind,basis,job_title,actor)
    VALUES(NEW.depot_id,NEW.employee_id,NEW.details->>'order',(NEW.details->>'date')::date,NEW.action,NEW.details->>'basis',
      (SELECT title FROM positions WHERE id=(NEW.details->>'position')::bigint AND depot_id=NEW.depot_id),NEW.actor);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER new_staff_order AFTER INSERT ON personnel_events FOR EACH ROW EXECUTE FUNCTION record_order();
INSERT INTO staffing_orders(depot_id,employee_id,order_no,effective,kind,basis,job_title,actor,created_at)
 SELECT h.depot_id,h.employee_id,h.details->>'order',(h.details->>'date')::date,h.action,h.details->>'basis',p.title,h.actor,h.recorded_at
 FROM personnel_events h LEFT JOIN positions p ON p.id=(h.details->>'position')::bigint AND p.depot_id=h.depot_id
 WHERE h.action IN ('hire','transfer','dismiss');
