-- Administrative authority cannot be acquired through a secondary role.
CREATE TABLE secondary_roles (
    depot_id bigint NOT NULL, user_id bigint NOT NULL,
    role text NOT NULL CHECK(role IN ('dispatcher','mechanic','stock','cashier','hr','finance','supervisor')),
    PRIMARY KEY(depot_id,user_id,role),
    FOREIGN KEY(depot_id,user_id) REFERENCES depot_access(depot_id,user_id) ON DELETE CASCADE
);
CREATE OR REPLACE VIEW live_access AS
    SELECT a.*, ARRAY(
        SELECT code FROM capability_catalog WHERE a.role='admin'
        UNION SELECT m.capability FROM role_capabilities m WHERE m.depot_id=a.depot_id AND (m.role=a.role OR EXISTS(
           SELECT 1 FROM secondary_roles r WHERE r.depot_id=a.depot_id AND r.user_id=a.user_id AND r.role=m.role))
        UNION SELECT capability FROM delegated_access WHERE depot_id=a.depot_id AND user_id=a.user_id
            AND revoked_at IS NULL AND current_date BETWEEN starts AND ends
        ORDER BY 1
    ) AS permissions
    FROM depot_access a LEFT JOIN employees e ON e.id=a.employee_id
    WHERE a.enabled AND (e.id IS NULL OR (e.hired<=current_date AND (e.dismissed IS NULL OR e.dismissed>current_date)));

CREATE TABLE agreements(
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,depot_id bigint NOT NULL,employee_id bigint NOT NULL,
    number text NOT NULL, starts date NOT NULL,ends date, probation_until date, terms text NOT NULL,
    end_reason text, actor bigint NOT NULL REFERENCES users,
    CHECK(ends IS NULL OR ends>=starts),
    CHECK(probation_until IS NULL OR probation_until>=starts),
    UNIQUE(depot_id,number),
    FOREIGN KEY(depot_id,employee_id) REFERENCES employees(depot_id,id)
);
CREATE INDEX agreement_dates ON agreements(employee_id,starts,ends);
CREATE FUNCTION contracted(eid bigint,day date) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT NOT EXISTS(SELECT 1 FROM agreements WHERE employee_id=eid AND starts<=day)
    OR EXISTS(SELECT 1 FROM agreements WHERE employee_id=eid AND starts<=day AND (ends IS NULL OR ends>=day));
$$;

CREATE TABLE annual_entitlements(
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL,employee_id bigint NOT NULL,
    year int NOT NULL CHECK(year BETWEEN 1900 AND 9999), allotted int NOT NULL CHECK(allotted BETWEEN 0 AND 366),
    carry int NOT NULL CHECK(carry BETWEEN 0 AND 366), basis text NOT NULL,
    UNIQUE(employee_id,year), FOREIGN KEY(depot_id,employee_id) REFERENCES employees(depot_id,id)
);
CREATE VIEW leave_balance AS
 SELECT q.*,q.allotted+q.carry-used.days AS remaining,used.days AS booked FROM annual_entitlements q
 CROSS JOIN LATERAL (
     SELECT coalesce(sum(least(l.ends,make_date(q.year,12,31))-greatest(l.starts,make_date(q.year,1,1))+1),0) AS days
     FROM leave_requests l WHERE l.employee_id=q.employee_id AND l.kind='annual' AND l.status='approved'
       AND l.starts<=make_date(q.year,12,31) AND l.ends>=make_date(q.year,1,1)
 ) used;

CREATE TABLE training_sessions(
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,depot_id bigint NOT NULL REFERENCES depots,
    title text NOT NULL, kind text NOT NULL CHECK(kind IN ('training','assessment','safety')),
    provider text NOT NULL, starts date NOT NULL,ends date NOT NULL,capacity integer NOT NULL CHECK(capacity>0),
    UNIQUE(depot_id,id), UNIQUE(depot_id,title,provider,starts), CHECK(ends>=starts)
);
CREATE TABLE enrollment(
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,depot_id bigint NOT NULL,
    employee_id bigint NOT NULL, course_id bigint NOT NULL, status text NOT NULL DEFAULT 'planned',
    note text, credential_id bigint REFERENCES credentials, recorded_by bigint REFERENCES users,
    CHECK(status IN ('planned','passed','failed','cancelled')),
    UNIQUE(employee_id,course_id),
    FOREIGN KEY(depot_id,employee_id) REFERENCES employees(depot_id,id),
    FOREIGN KEY(depot_id,course_id) REFERENCES training_sessions(depot_id,id)
);
ALTER FUNCTION eligibility(bigint,date) RENAME TO qualification_issue;
CREATE FUNCTION eligibility(eid bigint,day date) RETURNS text LANGUAGE sql STABLE AS $$
 SELECT CASE
   WHEN NOT contracted(eid,day) THEN 'истёк договор'
   WHEN EXISTS(SELECT 1 FROM enrollment n JOIN training_sessions t ON t.id=n.course_id
     WHERE n.employee_id=eid AND n.status<>'cancelled' AND day BETWEEN t.starts AND t.ends) THEN 'обучение'
   ELSE qualification_issue(eid,day) END;
$$;

CREATE FUNCTION hr_records(sid bigint,uid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 WITH ctx AS (
    SELECT a.*,'hr'=ANY(a.permissions) AS hr, 'approve_leave'=ANY(a.permissions) AS review
    FROM shifts s JOIN live_access a ON s.depot_id=a.depot_id WHERE s.id=sid AND a.user_id=uid
 )
 SELECT jsonb_build_object(
   'secondary',ARRAY(SELECT to_jsonb(x) FROM secondary_roles x WHERE x.depot_id=q.depot_id AND q.role='admin' ORDER BY x.role),
   'agreements',ARRAY(SELECT to_jsonb(x) FROM agreements x WHERE x.depot_id=q.depot_id AND (q.hr OR q.employee_id=x.employee_id) ORDER BY starts DESC),
   'entitlements',ARRAY(SELECT to_jsonb(x) FROM leave_balance x WHERE x.depot_id=q.depot_id AND (q.hr OR q.review OR q.employee_id=x.employee_id) ORDER BY year DESC),
   'courses',ARRAY(SELECT to_jsonb(t)||jsonb_build_object('filled',(SELECT count(*) FROM enrollment n WHERE n.course_id=t.id AND n.status<>'cancelled'))
      FROM training_sessions t WHERE t.depot_id=q.depot_id AND (q.hr OR EXISTS(
        SELECT 1 FROM enrollment n WHERE n.course_id=t.id AND n.employee_id=q.employee_id)) ORDER BY starts DESC),
   'enrollment',ARRAY(SELECT to_jsonb(n) FROM enrollment n WHERE n.depot_id=q.depot_id AND (q.hr OR n.employee_id=q.employee_id) ORDER BY id DESC)
 ) FROM ctx q;
$$;
