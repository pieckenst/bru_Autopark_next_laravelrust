-- Personnel records exist independently of logins and vehicle assignments.
CREATE TABLE departments (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL REFERENCES depots, parent_id bigint,
    code text NOT NULL, name text NOT NULL, active boolean NOT NULL DEFAULT true,
    UNIQUE(depot_id,id), UNIQUE(depot_id,code), CHECK(parent_id<>id),
    FOREIGN KEY(depot_id,parent_id) REFERENCES departments(depot_id,id)
);
CREATE TABLE positions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL, department_id bigint NOT NULL, title text NOT NULL,
    specialty text NOT NULL CHECK(specialty IN ('driver','mechanic','dispatcher','cashier','stock','office')),
    slots integer NOT NULL CHECK(slots>0), hourly bigint NOT NULL DEFAULT 0 CHECK(hourly>=0),
    requirements text, active boolean NOT NULL DEFAULT true,
    UNIQUE(depot_id,id), UNIQUE(department_id,title),
    FOREIGN KEY(depot_id,department_id) REFERENCES departments(depot_id,id)
);
CREATE TABLE employees (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL REFERENCES depots,
    personnel_no text NOT NULL, surname text NOT NULL, given_name text, patronymic text,
    phone text, email text, birth_date date, address text, hired date NOT NULL, dismissed date,
    UNIQUE(depot_id,id), UNIQUE(depot_id,personnel_no),
    CHECK(dismissed IS NULL OR dismissed>=hired), CHECK(birth_date IS NULL OR birth_date<hired)
);
CREATE TABLE employment (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL, employee_id bigint NOT NULL,
    position_id bigint NOT NULL, starts date NOT NULL, ends date, order_no text NOT NULL,
    basis text NOT NULL, rate bigint NOT NULL CHECK(rate>=0), actor bigint REFERENCES users,
    CHECK(ends IS NULL OR ends>=starts), UNIQUE(employee_id,starts),
    FOREIGN KEY(depot_id,employee_id) REFERENCES employees(depot_id,id),
    FOREIGN KEY(depot_id,position_id) REFERENCES positions(depot_id,id)
);
CREATE UNIQUE INDEX one_open_post ON employment(employee_id) WHERE ends IS NULL;
CREATE INDEX employment_calendar ON employment(position_id,starts,ends);
CREATE TABLE personnel_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL REFERENCES depots,
    employee_id bigint, actor bigint NOT NULL REFERENCES users, action text NOT NULL, details jsonb NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY(depot_id,employee_id) REFERENCES employees(depot_id,id)
);
CREATE TABLE emergency_contacts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL, employee_id bigint NOT NULL,
    name text NOT NULL, relation text NOT NULL, phone text NOT NULL, priority boolean NOT NULL,
    FOREIGN KEY(depot_id,employee_id) REFERENCES employees(depot_id,id)
);
CREATE UNIQUE INDEX one_primary_contact ON emergency_contacts(employee_id) WHERE priority;
CREATE TABLE credentials (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL, employee_id bigint NOT NULL,
    kind text NOT NULL CHECK(kind IN ('document','license','medical','training','assessment','safety')),
    title text NOT NULL, serial text NOT NULL, issuer text NOT NULL, issued date NOT NULL, expires date,
    mandatory boolean NOT NULL, revoked_at date, revoked_by bigint REFERENCES users, reason text,
    CHECK(expires IS NULL OR expires>=issued), UNIQUE(employee_id,kind,title,serial,issued),
    FOREIGN KEY(depot_id,employee_id) REFERENCES employees(depot_id,id)
);
CREATE INDEX credentials_validity ON credentials(employee_id,kind,expires);
CREATE TABLE qualification_rules (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,depot_id bigint NOT NULL,position_id bigint NOT NULL,
    kind text NOT NULL CHECK(kind IN ('document','license','medical','training','assessment','safety')),
    title text NOT NULL, UNIQUE(position_id,kind,title),
    FOREIGN KEY(depot_id,position_id) REFERENCES positions(depot_id,id)
);
CREATE TABLE leave_requests (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL, employee_id bigint NOT NULL,
    kind text NOT NULL CHECK(kind IN ('annual','unpaid','sick','business','study','absence')),
    starts date NOT NULL, ends date NOT NULL, reason text NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','cancelled')),
    applicant bigint NOT NULL REFERENCES users, created_at timestamptz NOT NULL DEFAULT now(),
    approver bigint REFERENCES users, decided_at timestamptz, decision text, CHECK(ends>=starts),
    FOREIGN KEY(depot_id,employee_id) REFERENCES employees(depot_id,id)
);
CREATE INDEX leave_calendar ON leave_requests(employee_id,starts,ends) WHERE status='approved';
CREATE TABLE work_time (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL,employee_id bigint NOT NULL,
    work_date date NOT NULL, start_min integer NOT NULL, end_min integer NOT NULL, pause integer NOT NULL,
    kind text NOT NULL CHECK(kind IN ('regular','overtime','training','standby','repair')),
    rate bigint NOT NULL, note text, actor bigint NOT NULL REFERENCES users, approved_by bigint REFERENCES users,
    approved_at timestamptz, CHECK(start_min>=0 AND start_min<1440 AND end_min>start_min AND end_min<=start_min+1440),
    CHECK(pause>=0 AND pause<end_min-start_min), FOREIGN KEY(depot_id,employee_id) REFERENCES employees(depot_id,id)
);
CREATE INDEX time_by_day ON work_time(employee_id,work_date);
CREATE TABLE duty_checks (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,depot_id bigint NOT NULL,shift_id bigint NOT NULL,employee_id bigint NOT NULL,
    passed boolean NOT NULL, note text NOT NULL, actor bigint NOT NULL REFERENCES users, checked_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY(depot_id,employee_id) REFERENCES employees(depot_id,id),
    FOREIGN KEY(depot_id,shift_id) REFERENCES shifts(depot_id,id)
);
ALTER TABLE depots ADD COLUMN require_check boolean NOT NULL DEFAULT false;
ALTER TABLE drivers ADD COLUMN employee_id bigint UNIQUE;
ALTER TABLE drivers ADD CONSTRAINT driver_employee_fk FOREIGN KEY(depot_id,employee_id) REFERENCES employees(depot_id,id);

CREATE FUNCTION seed_structure() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE dept bigint;
BEGIN
    INSERT INTO departments(depot_id,code,name) VALUES(NEW.id,'OP','Служба перевозок') RETURNING id INTO dept;
    INSERT INTO positions(depot_id,department_id,title,specialty,slots,requirements)
        VALUES(NEW.id,dept,'Водитель автобуса','driver',100,'Действующий допуск к управлению автобусом');
    INSERT INTO departments(depot_id,code,name) VALUES(NEW.id,'TECH','Техническая служба') RETURNING id INTO dept;
    INSERT INTO positions(depot_id,department_id,title,specialty,slots)
        VALUES(NEW.id,dept,'Механик','mechanic',10);
    RETURN NEW;
END $$;
CREATE TRIGGER init_structure AFTER INSERT OR UPDATE OF name ON depots FOR EACH ROW EXECUTE FUNCTION seed_structure();
UPDATE depots SET name=name;
DROP TRIGGER init_structure ON depots;
CREATE TRIGGER init_structure AFTER INSERT ON depots FOR EACH ROW EXECUTE FUNCTION seed_structure();

-- Backfill prior drivers and support the original fleet:demo / driver creation path.
CREATE FUNCTION build_driver_record() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE post bigint; hired_on date;
BEGIN
    IF NEW.employee_id IS NULL THEN
        SELECT min(service_date) INTO hired_on FROM shifts WHERE depot_id=NEW.depot_id;
        hired_on:=least(coalesce(hired_on,current_date),current_date,NEW.license_until);
        SELECT p.id INTO post FROM positions p WHERE p.depot_id=NEW.depot_id AND p.specialty='driver' AND p.active
            ORDER BY p.id LIMIT 1;
        INSERT INTO employees(depot_id,personnel_no,surname,hired)
            VALUES(NEW.depot_id,'DRV-'||NEW.id,NEW.name,hired_on) RETURNING id INTO NEW.employee_id;
        INSERT INTO employment(depot_id,employee_id,position_id,starts,order_no,basis,rate)
            SELECT NEW.depot_id,NEW.employee_id,post,hired_on,'DRV-'||NEW.id,'Реестр водителей',hourly FROM positions WHERE id=post;
        INSERT INTO credentials(depot_id,employee_id,kind,title,serial,issuer,issued,expires,mandatory)
            VALUES(NEW.depot_id,NEW.employee_id,'license','Категория D','DRV-'||NEW.id,'Реестр водителей',hired_on,NEW.license_until,true);
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER init_driver BEFORE INSERT OR UPDATE OF employee_id ON drivers FOR EACH ROW EXECUTE FUNCTION build_driver_record();
UPDATE drivers SET employee_id=NULL;
ALTER TABLE drivers ALTER COLUMN employee_id SET NOT NULL;
UPDATE positions p SET slots=greatest(slots,(SELECT count(*) FROM employment e WHERE e.position_id=p.id));

CREATE VIEW employee_directory AS
    SELECT e.*,concat_ws(' ',surname,given_name,patronymic) AS name, d.id AS driver_id,d.license_until
    FROM employees e LEFT JOIN drivers d ON d.employee_id=e.id;

CREATE FUNCTION eligibility(eid bigint,day date) RETURNS text LANGUAGE sql STABLE AS $$
    WITH post AS (
        SELECT p.id,p.specialty FROM employment j JOIN positions p ON p.id=j.position_id
        WHERE j.employee_id=eid AND day>=j.starts AND (j.ends IS NULL OR day<j.ends)
    ), needed AS (
        SELECT r.kind,r.title FROM qualification_rules r JOIN post ON post.id=r.position_id
        UNION SELECT c.kind,c.title FROM credentials c WHERE c.employee_id=eid AND c.mandatory AND c.issued<=day
        UNION SELECT 'license','Категория D' FROM post WHERE specialty='driver'
    )
    SELECT CASE
      WHEN NOT EXISTS(SELECT 1 FROM post) THEN 'вне периода работы'
      WHEN EXISTS(SELECT 1 FROM leave_requests l WHERE l.employee_id=eid AND l.status='approved' AND day BETWEEN l.starts AND l.ends)
        THEN 'согласованное отсутствие'
      ELSE (SELECT 'нет допуска · '||n.title FROM needed n WHERE NOT EXISTS(
        SELECT 1 FROM credentials c WHERE c.employee_id=eid AND c.kind=n.kind AND lower(c.title)=lower(n.title)
        AND c.issued<=day AND (c.expires IS NULL OR c.expires>=day) AND (c.revoked_at IS NULL OR c.revoked_at>day)
      ) ORDER BY n.kind,n.title LIMIT 1)
    END;
$$;
CREATE FUNCTION driver_issue(eid bigint,sid bigint,start_min integer,end_min integer) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT CASE
        WHEN NOT EXISTS(SELECT 1 FROM employment e JOIN positions p ON p.id=e.position_id
            WHERE e.employee_id=eid AND p.specialty='driver' AND e.starts<=s.service_date+start_min/1440
            AND (e.ends IS NULL OR e.ends>s.service_date+(end_min-1)/1440)) THEN 'нет назначения водителем'
        WHEN NOT coalesce((SELECT passed FROM duty_checks dc WHERE dc.shift_id=s.id AND dc.employee_id=eid ORDER BY dc.id DESC LIMIT 1),NOT d.require_check)
            THEN 'нет предсменного допуска'
        ELSE coalesce(eligibility(eid,s.service_date+start_min/1440),eligibility(eid,s.service_date+(end_min-1)/1440))
    END
    FROM shifts s JOIN depots d ON d.id=s.depot_id WHERE s.id=sid;
$$;
CREATE OR REPLACE VIEW crew_status AS
    SELECT c.*,b.number,b.capacity,b.model,b.odometer,b.norm_ml_km,d.name AS driver,d.license_until,
      check_result.issue IS NULL AS licensed, i.id AS ban,d.employee_id,check_result.issue AS personnel_issue
    FROM crews c JOIN buses b ON b.id=c.bus_id JOIN drivers d ON d.id=c.driver_id
    JOIN shifts s ON s.id=c.shift_id LEFT JOIN incidents i ON i.bus_id=b.id AND i.closed_at IS NULL
    CROSS JOIN LATERAL (SELECT driver_issue(d.employee_id,s.id,c.available,c.until_min) AS issue) check_result;
