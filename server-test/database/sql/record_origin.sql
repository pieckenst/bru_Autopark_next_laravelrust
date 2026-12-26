-- NULL is deliberate for legacy records. The marker identifies the origin of the record, not later edits.
CREATE FUNCTION keep_record_origin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.record_origin IS DISTINCT FROM NEW.record_origin THEN
        RAISE EXCEPTION 'Источник создания записи неизменяем' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END $$;

DO $$
DECLARE obj text;
BEGIN
    FOREACH obj IN ARRAY ARRAY['employees','employment','staffing_orders','credentials','annual_entitlements','training_sessions','agreements'] LOOP
        EXECUTE format('ALTER TABLE %I ADD COLUMN record_origin text CHECK(record_origin IN (''initial'',''mogilev_model'',''entered''))',obj);
        EXECUTE format('ALTER TABLE %I ALTER COLUMN record_origin SET DEFAULT coalesce(nullif(current_setting(''autopark.origin'',true),''''),''entered'')',obj);
        EXECUTE format('CREATE TRIGGER keep_origin BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION keep_record_origin()',obj);
    END LOOP;
END $$;

-- Preserve the existing view column order when adding the saved roster flag.
CREATE OR REPLACE VIEW employee_directory AS
    SELECT e.id,e.depot_id,e.personnel_no,e.surname,e.given_name,e.patronymic,e.phone,e.email,
           e.birth_date,e.address,e.hired,e.dismissed,concat_ws(' ',surname,given_name,patronymic) AS name,
           d.id AS driver_id,d.license_until,e.scheduled,e.record_origin
    FROM employees e LEFT JOIN drivers d ON d.employee_id=e.id;
CREATE OR REPLACE VIEW leave_balance AS
 SELECT q.id,q.depot_id,q.employee_id,q.year,q.allotted,q.carry,q.basis,q.allotted+q.carry-used.days AS remaining,used.days AS booked,q.record_origin FROM annual_entitlements q
 CROSS JOIN LATERAL (
     SELECT coalesce(sum(least(l.ends,make_date(q.year,12,31))-greatest(l.starts,make_date(q.year,1,1))+1),0) AS days
     FROM leave_requests l WHERE l.employee_id=q.employee_id AND l.kind='annual' AND l.status='approved'
       AND l.starts<=make_date(q.year,12,31) AND l.ends>=make_date(q.year,1,1)
 ) used;
