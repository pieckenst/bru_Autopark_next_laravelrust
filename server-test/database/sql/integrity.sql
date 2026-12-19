-- Forward upgrade of existing parks. All intervals except leave and agreements are half-open.
ALTER TABLE depots ADD COLUMN security_revision bigint NOT NULL DEFAULT 1;
DROP INDEX IF EXISTS session_owner;
ALTER TABLE work_time ADD CHECK(rate>=0);
ALTER TABLE fuel_statements ADD CHECK(bought_ml>=0);
ALTER TABLE tariffs ADD FOREIGN KEY(depot_id) REFERENCES depots;
ALTER TABLE incidents ADD CHECK(closed_at IS NULL OR (inspector IS NOT NULL AND nullif(trim(inspection),'') IS NOT NULL));
ALTER TABLE trips ADD UNIQUE(depot_id,id);
ALTER TABLE affected_trips ADD COLUMN depot_id bigint;
UPDATE affected_trips a SET depot_id=i.depot_id FROM incidents i WHERE i.id=a.incident_id;
ALTER TABLE affected_trips ALTER COLUMN depot_id SET NOT NULL,
    ADD FOREIGN KEY(depot_id,incident_id) REFERENCES incidents(depot_id,id),
    ADD FOREIGN KEY(depot_id,trip_id) REFERENCES trips(depot_id,id);
ALTER TABLE driver_changes ADD COLUMN depot_id bigint;
UPDATE driver_changes c SET depot_id=s.depot_id FROM shifts s WHERE s.id=c.shift_id;
ALTER TABLE driver_changes ALTER COLUMN depot_id SET NOT NULL,
    ADD FOREIGN KEY(depot_id,shift_id) REFERENCES shifts(depot_id,id),
    ADD FOREIGN KEY(depot_id,previous) REFERENCES drivers(depot_id,id),
    ADD FOREIGN KEY(depot_id,replacement) REFERENCES drivers(depot_id,id);

-- A single-point int8 range keeps this constraint independent of optional Postgres extensions.
ALTER TABLE employment ADD CONSTRAINT employment_no_overlap EXCLUDE USING gist
    (int8range(employee_id,employee_id,'[]') WITH &&, daterange(starts,ends,'[)') WITH &&);
UPDATE agreements SET probation_until=ends WHERE probation_until>ends;
ALTER TABLE agreements ADD CHECK(probation_until<=ends);
CREATE OR REPLACE FUNCTION contracted(eid bigint,day date) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT NOT EXISTS(SELECT 1 FROM agreements WHERE employee_id=eid)
    OR EXISTS(SELECT 1 FROM agreements WHERE employee_id=eid AND starts<=day AND (ends IS NULL OR ends>=day));
$$;

-- An open trip can occupy any minute up to the last recordable arrival (48:00).
CREATE FUNCTION driving_overlaps(eid bigint, first_day date, end_exclusive date) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(
    SELECT 1 FROM trip_events dep
    JOIN crews c ON c.id=dep.crew_id JOIN drivers r ON r.id=c.driver_id
    JOIN shifts s ON s.id=dep.shift_id
    LEFT JOIN trip_events arr ON arr.trip_id=dep.trip_id AND arr.kind='arrive'
    WHERE dep.kind='depart' AND r.employee_id=eid
      AND tsrange(s.service_date+dep.minute*interval '1 minute',
                  s.service_date+coalesce(arr.minute,2880)*interval '1 minute','[)')
          && tsrange(first_day::timestamp,end_exclusive::timestamp,'[)')
 );
$$;
CREATE FUNCTION repair_overlaps(eid bigint, first_day date, end_exclusive date) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM work_orders w WHERE w.technician=eid AND w.finished_at IS NULL
    AND tsrange(w.starts,w.ends) && tsrange(first_day::timestamp,end_exclusive::timestamp));
$$;
CREATE FUNCTION category_d_until(eid bigint,day date) RETURNS date LANGUAGE sql STABLE AS $$
 SELECT coalesce(max(expires),date '1900-01-01') FROM credentials
 WHERE employee_id=eid AND kind='license' AND lower(title)=lower('Категория D')
   AND issued<=day AND (revoked_at IS NULL OR revoked_at>day);
$$;
CREATE FUNCTION open_driver_position(did bigint, hire_date date) RETURNS bigint LANGUAGE sql STABLE AS $$
 SELECT p.id FROM positions p JOIN departments a ON a.id=p.department_id
 WHERE p.depot_id=did AND p.specialty='driver' AND p.active AND a.active
   AND NOT EXISTS(SELECT 1 FROM (
       SELECT hire_date AS dt UNION SELECT starts FROM employment WHERE position_id=p.id AND starts>hire_date
   ) days WHERE (SELECT count(*) FROM employment j WHERE j.position_id=p.id AND j.starts<=days.dt
        AND (j.ends IS NULL OR j.ends>days.dt))>=p.slots)
 ORDER BY p.id LIMIT 1;
$$;
DROP TRIGGER init_driver ON drivers;
CREATE OR REPLACE FUNCTION build_driver_record() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE post bigint;
BEGIN
    IF NEW.employee_id IS NULL THEN
        post:=open_driver_position(NEW.depot_id,current_date);
        IF post IS NULL OR NEW.license_until<current_date THEN RETURN NULL; END IF;
        INSERT INTO employees(depot_id,personnel_no,surname,hired)
            VALUES(NEW.depot_id,'DRV-'||NEW.id,NEW.name,current_date) RETURNING id INTO NEW.employee_id;
        INSERT INTO employment(depot_id,employee_id,position_id,starts,order_no,basis,rate)
            SELECT NEW.depot_id,NEW.employee_id,post,current_date,'DRV-'||NEW.id,'Реестр водителей',hourly FROM positions WHERE id=post;
        INSERT INTO credentials(depot_id,employee_id,kind,title,serial,issuer,issued,expires,mandatory)
            VALUES(NEW.depot_id,NEW.employee_id,'license','Категория D','DRV-'||NEW.id,'Реестр водителей',current_date,NEW.license_until,true);
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER init_driver BEFORE INSERT ON drivers FOR EACH ROW EXECUTE FUNCTION build_driver_record();

ALTER TABLE stock_moves DROP CONSTRAINT stock_moves_kind_check,
    ADD CONSTRAINT stock_moves_kind_check CHECK(kind IN ('receive','reserve','release','consume','return','request','fulfill','withdraw'));
-- A correction reserves the bus until the replacement statement commits.
CREATE TABLE fuel_corrections (
    bus_id bigint PRIMARY KEY REFERENCES buses, crew_id bigint NOT NULL UNIQUE REFERENCES crews,
    statement_id bigint NOT NULL UNIQUE REFERENCES fuel_statements, initial_km bigint NOT NULL CHECK(initial_km>=0)
);
-- Recover an interrupted correction of the latest statement on an existing installation.
INSERT INTO fuel_corrections(bus_id,crew_id,statement_id,initial_km)
 SELECT bus_id,crew_id,id,initial_km FROM (
    SELECT DISTINCT ON(c.bus_id) c.bus_id,f.crew_id,f.id,f.initial_km,f.reopened_by,s.service_date
    FROM fuel_statements f JOIN crews c ON c.id=f.crew_id JOIN shifts s ON s.id=f.shift_id
    ORDER BY c.bus_id,s.service_date DESC,f.id DESC
 ) last_reading
 WHERE reopened_by IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM fuel_entries e JOIN crews c ON c.id=e.crew_id JOIN shifts s ON s.id=e.shift_id
    WHERE c.bus_id=last_reading.bus_id AND s.service_date>last_reading.service_date);
UPDATE buses b SET odometer=greatest(r.initial_km,
    (SELECT max(odometer) FROM fuel_entries WHERE crew_id=r.crew_id),
    (SELECT max(i.serviced_km) FROM incidents i WHERE i.bus_id=b.id),
    (SELECT max(z.final_km) FROM fuel_usage z JOIN crews k ON k.id=z.crew_id WHERE k.bus_id=b.id))
FROM fuel_corrections r WHERE b.id=r.bus_id;
CREATE INDEX personnel_history ON personnel_events(depot_id,employee_id,id DESC);
CREATE OR REPLACE VIEW part_balances AS
    SELECT part_id,order_id,
      sum(CASE kind WHEN 'reserve' THEN qty WHEN 'consume' THEN -qty WHEN 'release' THEN -qty ELSE 0 END) AS reserved,
      sum(CASE kind WHEN 'consume' THEN qty WHEN 'return' THEN -qty ELSE 0 END) AS used,
      sum(CASE kind WHEN 'consume' THEN qty*price WHEN 'return' THEN -qty*price ELSE 0 END) AS cost,
      sum(CASE kind WHEN 'request' THEN qty WHEN 'fulfill' THEN -qty WHEN 'withdraw' THEN -qty ELSE 0 END) AS requested,
      sum(CASE kind WHEN 'receive' THEN qty WHEN 'fulfill' THEN qty ELSE 0 END) AS received
    FROM stock_moves GROUP BY part_id,order_id;
CREATE OR REPLACE FUNCTION record_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   INSERT INTO payments(ticket_id,kind,amount,method,actor,recorded_at)
   VALUES(NEW.id,'sale',NEW.fare,NEW.payment_method,NEW.actor,NEW.sold_at);
 ELSIF NEW.refunded_at IS NOT NULL AND OLD.refunded_at IS NULL THEN
   INSERT INTO payments(ticket_id,kind,amount,method,actor,recorded_at)
   VALUES(NEW.id,'refund',-NEW.fare,NEW.payment_method,coalesce(NEW.refunded_by,NEW.actor),NEW.refunded_at);
 END IF;
 RETURN NEW;
END $$;
