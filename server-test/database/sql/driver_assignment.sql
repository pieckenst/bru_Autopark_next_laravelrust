-- Shared posting check for crew creation, shift copying and live dispatch eligibility.
CREATE FUNCTION driver_assigned(eid bigint,sid bigint,start_min integer,end_min integer) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM employment e JOIN positions p ON p.id=e.position_id JOIN shifts s ON s.id=sid
     WHERE e.employee_id=eid AND p.specialty='driver' AND e.starts<=s.service_date+start_min/1440
       AND (e.ends IS NULL OR e.ends>s.service_date+(end_min-1)/1440));
$$;
CREATE OR REPLACE FUNCTION driver_issue(eid bigint,sid bigint,start_min integer,end_min integer) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT CASE
        WHEN NOT driver_assigned(eid,sid,start_min,end_min) THEN 'нет назначения водителем'
        WHEN NOT coalesce((SELECT passed FROM duty_checks dc WHERE dc.shift_id=s.id AND dc.employee_id=eid ORDER BY dc.id DESC LIMIT 1),NOT d.require_check)
            THEN 'нет предсменного допуска'
        ELSE coalesce(eligibility(eid,s.service_date+start_min/1440),eligibility(eid,s.service_date+(end_min-1)/1440))
    END
    FROM shifts s JOIN depots d ON d.id=s.depot_id WHERE s.id=sid;
$$;
