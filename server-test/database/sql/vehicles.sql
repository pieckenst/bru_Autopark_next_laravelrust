ALTER TABLE buses ADD COLUMN plate text, ADD COLUMN state text NOT NULL DEFAULT 'active'
    CHECK(state IN ('active','reserve','idle','archived')),
    ADD COLUMN seated int CHECK(seated BETWEEN 0 AND capacity),
    ADD UNIQUE(depot_id,plate);
CREATE TABLE vehicle_cards (
    depot_id bigint NOT NULL, bus_id bigint PRIMARY KEY, vin text NOT NULL CHECK(vin ~ '^[A-HJ-NPR-Z0-9]{17}$'),
    details jsonb NOT NULL, UNIQUE(depot_id,vin), FOREIGN KEY(depot_id,bus_id) REFERENCES buses(depot_id,id)
);
CREATE TABLE vehicle_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL, bus_id bigint NOT NULL, actor bigint NOT NULL REFERENCES users,
    recorded_at timestamptz NOT NULL DEFAULT now(), odometer bigint NOT NULL, details jsonb NOT NULL,
    FOREIGN KEY(depot_id,bus_id) REFERENCES buses(depot_id,id)
);
CREATE INDEX vehicle_log ON vehicle_events(bus_id,id DESC);
CREATE TABLE vehicle_documents (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL, bus_id bigint NOT NULL, kind text NOT NULL, number text NOT NULL,
    issued date NOT NULL, expires date NOT NULL CHECK(expires>=issued), mandatory boolean NOT NULL,
    UNIQUE(bus_id,kind,number,issued), FOREIGN KEY(depot_id,bus_id) REFERENCES buses(depot_id,id)
);
CREATE TABLE vehicle_components (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL, bus_id bigint NOT NULL,
    title text NOT NULL, serial text NOT NULL, warranty date, installed_at timestamptz NOT NULL DEFAULT now(),
    installed_km bigint NOT NULL, removed_at timestamptz, removed_km bigint,
    CHECK((removed_at IS NULL)=(removed_km IS NULL)), FOREIGN KEY(depot_id,bus_id) REFERENCES buses(depot_id,id)
);
CREATE UNIQUE INDEX installed_serial ON vehicle_components(depot_id,serial) WHERE removed_at IS NULL;
ALTER TABLE tickets ADD COLUMN seat int CHECK(seat>0);
CREATE UNIQUE INDEX sold_seat ON tickets(trip_id,seat) WHERE seat IS NOT NULL AND refunded_at IS NULL;

-- Required document types must be covered on each occupied calendar day, including overnight duties.
CREATE FUNCTION vehicle_issue(bid bigint,lo date,hi date) RETURNS text LANGUAGE sql STABLE AS $$
 SELECT CASE b.state WHEN 'archived' THEN 'автобус в архиве' WHEN 'idle' THEN 'простой' ELSE (
    SELECT 'нет допуска · '||r.kind FROM vehicle_documents r CROSS JOIN generate_series(0,hi-lo) day_no
    WHERE r.bus_id=bid AND r.mandatory AND NOT EXISTS(
        SELECT FROM vehicle_documents v WHERE v.bus_id=bid AND v.kind=r.kind AND v.mandatory
        AND lo+day_no BETWEEN v.issued AND v.expires)
    ORDER BY r.kind LIMIT 1) END FROM buses b WHERE b.id=bid
$$;
CREATE OR REPLACE VIEW crew_status AS
    SELECT c.*,b.number,b.capacity,b.model,b.odometer,b.norm_ml_km,d.name AS driver,d.license_until,
      check_result.issue IS NULL AS licensed, i.id AS ban,d.employee_id,check_result.issue AS personnel_issue,
      coalesce(vehicle_issue(b.id,s.service_date+c.available/1440,s.service_date+(c.until_min-1)/1440),(SELECT 'требуется ТО · '||p.title FROM service_plans p WHERE p.bus_id=c.bus_id
      AND (p.due_date<=s.service_date+(c.until_min-1)/1440 OR p.due_km<=b.odometer)
      ORDER BY p.due_date,p.id LIMIT 1)) AS service_issue
    FROM crews c JOIN buses b ON b.id=c.bus_id JOIN drivers d ON d.id=c.driver_id
    JOIN shifts s ON s.id=c.shift_id LEFT JOIN incidents i ON i.bus_id=b.id AND i.closed_at IS NULL
    CROSS JOIN LATERAL (SELECT coalesce(driver_issue(d.employee_id,s.id,c.available,c.until_min),
       duty_issue(d.employee_id,s.service_date+c.available*interval '1 minute',s.service_date+c.until_min*interval '1 minute')) AS issue) check_result;

CREATE FUNCTION vehicle_record(sid bigint,uid bigint,bid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object(
    'events',ARRAY(SELECT to_jsonb(e)||jsonb_build_object('author',u.name) FROM vehicle_events e
        JOIN users u ON u.id=e.actor WHERE e.bus_id=bid ORDER BY e.id DESC),
    'documents',ARRAY(SELECT v FROM vehicle_documents v WHERE v.bus_id=bid ORDER BY expires DESC,id DESC),
    'components',ARRAY(SELECT x FROM vehicle_components x WHERE x.bus_id=bid ORDER BY id DESC),
    'services',ARRAY(SELECT p FROM service_plans p WHERE p.bus_id=bid ORDER BY due_date,id),
    'trips',ARRAY(SELECT jsonb_build_object('date',sh.service_date,'label',t.label,'code',t.code,'start',t.start_min,
        'departed',t.departed,'arrived',t.arrived,'cancelled',t.cancelled,'meters',t.meters,
        'revenue',CASE WHEN 'finance'=ANY(a.permissions) THEN t.revenue END)
        FROM crews c JOIN shifts sh ON sh.id=c.shift_id JOIN trip_status t ON t.crew_id=c.id
        WHERE c.bus_id=bid ORDER BY sh.service_date DESC,t.start_min DESC,t.id DESC LIMIT 200),
    'fuel',ARRAY(SELECT jsonb_build_object('date',sh.service_date,'odometer',f.odometer,'ml',f.ml,
         'cost',CASE WHEN 'finance'=ANY(a.permissions) THEN f.cost END)
        FROM crews c JOIN shifts sh ON sh.id=c.shift_id JOIN fuel_entries f ON f.crew_id=c.id
        WHERE c.bus_id=bid ORDER BY f.id DESC LIMIT 200))
 FROM shifts s JOIN live_access a ON a.depot_id=s.depot_id JOIN buses b ON b.depot_id=s.depot_id
 WHERE s.id=sid AND b.id=bid AND a.user_id=uid AND a.permissions && ARRAY['catalog','mechanic','dispatcher','finance']
$$;
