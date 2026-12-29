-- All public planning diagnostics, including saved snapshots, use the same permission gate.
CREATE FUNCTION visible_personnel_issue(issue text,permissions text[],owner bigint,subject bigint,
    unavailable text DEFAULT 'сотрудник недоступен') RETURNS text LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE WHEN issue IS NULL OR (permissions && ARRAY['hr','control'] OR owner=subject) IS TRUE
    THEN issue ELSE unavailable END;
$$;

CREATE FUNCTION planning_projection(data jsonb,permissions text[],owner bigint) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE WHEN data IS NULL THEN NULL ELSE data || jsonb_build_object(
    'crews',coalesce((SELECT jsonb_agg(c.crew || jsonb_build_object('personnel_issue',
        visible_personnel_issue(coalesce(c.crew->>'personnel_issue',CASE WHEN (c.crew->>'licensed')::boolean IS FALSE THEN 'допуск истёк' END),
            permissions,owner,(c.crew->>'employee_id')::bigint,'экипаж недоступен')) ORDER BY c.ord)
        FROM jsonb_array_elements(data->'crews') WITH ORDINALITY AS c(crew,ord)),'[]'),
    'trips',CASE WHEN permissions && ARRAY['cashier','finance'] THEN data->'trips'
        ELSE coalesce((SELECT jsonb_agg(t.trip || jsonb_build_object('required',coalesce(t.trip->'demand','0'::jsonb),
            'sold',0,'refunds',0,'revenue',0) ORDER BY t.ord)
            FROM jsonb_array_elements(data->'trips') WITH ORDINALITY AS t(trip,ord)),'[]') END
    ) END;
$$;

CREATE OR REPLACE FUNCTION shift_board(sid bigint, uid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT planning_projection(planning_input(s.id),da.permissions,da.employee_id) || jsonb_build_object(
    'id',s.id,'date',s.service_date,'depot',d.name,'role',da.role,'demo',d.demo,'revision',d.revision,'security_revision',d.security_revision,
    'stops',coalesce((SELECT jsonb_agg(a ORDER BY a.id) FROM stops a WHERE a.depot_id=d.id),'[]'),
    'lines',coalesce((SELECT jsonb_agg(l ORDER BY l.id) FROM line_details l WHERE l.depot_id=d.id),'[]'),
    'buses',coalesce((SELECT jsonb_agg(b ORDER BY b.number) FROM buses b WHERE b.depot_id=d.id),'[]'),
    'incidents',coalesce((SELECT jsonb_agg(to_jsonb(i)||jsonb_build_object('affected',
        ARRAY(SELECT a.trip_id FROM affected_trips a WHERE a.incident_id=i.id ORDER BY a.trip_id)) ORDER BY i.id DESC)
        FROM incidents i WHERE i.depot_id=d.id),'[]'),
    'orders',coalesce((SELECT jsonb_agg(o ORDER BY o.id DESC) FROM work_orders o WHERE o.depot_id=d.id),'[]'),
    'bays',coalesce((SELECT jsonb_agg(b ORDER BY b.id) FROM bays b WHERE b.depot_id=d.id),'[]'),
    'parts',coalesce((SELECT jsonb_agg(p ORDER BY p.id) FROM inventory p WHERE p.depot_id=d.id),'[]'),
    'balances',coalesce((SELECT jsonb_agg(b ORDER BY b.order_id,b.part_id) FROM part_balances b
        JOIN parts p ON p.id=b.part_id WHERE p.depot_id=d.id AND b.order_id IS NOT NULL),'[]'),
    'fuel',coalesce((SELECT jsonb_agg(f ORDER BY f.id DESC) FROM fuel_entries f WHERE f.shift_id=s.id),'[]'),
    'tickets',CASE WHEN da.permissions && ARRAY['cashier','finance'] THEN coalesce((SELECT jsonb_agg(k ORDER BY k.id DESC) FROM tickets k JOIN trips t ON t.id=k.trip_id WHERE t.shift_id=s.id),'[]') ELSE '[]'::jsonb END,
    'plans',coalesce((SELECT jsonb_agg(to_jsonb(p)||jsonb_build_object('rows',
        coalesce((SELECT jsonb_agg(a ORDER BY a.trip_id) FROM assignments a WHERE a.plan_id=p.id),'[]')) ORDER BY p.version DESC)
        FROM plans p WHERE p.shift_id=s.id),'[]')
 ) FROM shifts s JOIN depots d ON d.id=s.depot_id JOIN live_access da ON da.depot_id=d.id
    WHERE s.id=sid AND da.user_id=uid;
$$;

CREATE OR REPLACE FUNCTION office_data(sid bigint,uid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
WITH context AS (
    SELECT a.*,s.service_date AS day,a.role='admin' AS admin,
      'hr'=ANY(a.permissions) AS hr, 'approve_leave'=ANY(a.permissions) AS review,
      a.permissions && ARRAY['time','approve_time','finance'] AS timekeeper
    FROM shifts s JOIN live_access a ON a.depot_id=s.depot_id WHERE s.id=sid AND a.user_id=uid
)
SELECT jsonb_build_object(
 'uid',uid,'self',a.employee_id,'permissions',a.permissions,'today',current_date,'require_check',d.require_check,
 'drivers',ARRAY(SELECT to_jsonb(r)||jsonb_build_object(
       'license_until',category_d_until(r.employee_id,a.day),
       'issue',visible_personnel_issue(eligibility(r.employee_id,a.day),a.permissions,a.employee_id,r.employee_id),
       'windows',ARRAY(SELECT jsonb_build_object('first',greatest(0,j.starts-a.day),
          'last',least(1,j.ends-a.day-1))
          FROM employment j JOIN positions p ON p.id=j.position_id
          WHERE j.employee_id=r.employee_id AND p.specialty='driver' AND j.starts<=a.day+1
             AND (j.ends IS NULL OR j.ends>a.day) ORDER BY j.starts),
       'replacement_for',ARRAY(SELECT c.id FROM crews c WHERE c.shift_id=sid
          AND 'dispatcher'=ANY(a.permissions)
          AND NOT EXISTS(SELECT 1 FROM crews other JOIN shifts os ON os.id=other.shift_id
            WHERE other.driver_id=r.id AND other.shift_id<>sid
              AND tsrange(os.service_date+other.available*interval '1 minute',os.service_date+other.until_min*interval '1 minute')
               && tsrange(a.day+c.available*interval '1 minute',a.day+c.until_min*interval '1 minute'))
          AND NOT EXISTS(SELECT 1 FROM crews k WHERE k.shift_id=sid AND k.driver_id=r.id)
          AND driver_issue(r.employee_id,sid,c.available,c.until_min) IS NULL
          AND duty_issue(r.employee_id,a.day+c.available*interval '1 minute',a.day+c.until_min*interval '1 minute') IS NULL
          ORDER BY c.id))
    FROM drivers r WHERE r.depot_id=d.id AND EXISTS(
      SELECT 1 FROM employment j JOIN positions p ON p.id=j.position_id
      WHERE j.employee_id=r.employee_id AND p.specialty='driver' AND j.starts<=a.day+1 AND (j.ends IS NULL OR j.ends>a.day))
    ORDER BY r.name,r.id),
 'departments',ARRAY(SELECT to_jsonb(p) FROM departments p WHERE p.depot_id=d.id ORDER BY p.name),
 'positions',ARRAY(SELECT to_jsonb(p)||jsonb_build_object('filled',(SELECT count(*) FROM employment j WHERE
      j.position_id=p.id AND j.starts<=a.day AND (j.ends IS NULL OR j.ends>a.day))) FROM positions p WHERE p.depot_id=d.id ORDER BY p.title),
 'people',ARRAY(SELECT jsonb_build_object('id',e.id,'name',e.name,'personnel_no',e.personnel_no,'driver_id',e.driver_id,
     'position_id',j.position_id,'department_id',p.department_id,'issue',visible_personnel_issue(eligibility(e.id,a.day),a.permissions,a.employee_id,e.id),
     'hired',e.hired,'dismissed',e.dismissed,'specialty',p.specialty,'position',p.title,
     'check',CASE WHEN a.hr OR 'control'=ANY(a.permissions) OR a.employee_id=e.id THEN (SELECT passed FROM duty_checks dc WHERE dc.shift_id=sid AND dc.employee_id=e.id ORDER BY dc.id DESC LIMIT 1) END)
     || CASE WHEN a.hr OR a.employee_id=e.id THEN to_jsonb(e)||jsonb_build_object(
        'license_until',CASE WHEN e.driver_id IS NOT NULL THEN category_d_until(e.id,a.day) END) ELSE '{}'::jsonb END
     FROM employee_directory e LEFT JOIN employment j ON j.employee_id=e.id AND j.starts<=a.day AND (j.ends IS NULL OR j.ends>a.day)
     LEFT JOIN positions p ON p.id=j.position_id
     WHERE e.depot_id=d.id AND (a.hr OR a.timekeeper OR a.review OR a.employee_id=e.id OR a.permissions && ARRAY['mechanic','control'])
     ORDER BY e.name,e.id),
 'contracts',ARRAY(SELECT to_jsonb(j) FROM employment j WHERE j.depot_id=d.id AND (a.hr OR j.employee_id=a.employee_id) ORDER BY starts DESC),
 'credentials',ARRAY(SELECT to_jsonb(c) FROM credentials c WHERE c.depot_id=d.id AND (a.hr OR c.employee_id=a.employee_id) ORDER BY expires,issued DESC),
 'contacts',ARRAY(SELECT to_jsonb(c) FROM emergency_contacts c WHERE c.depot_id=d.id AND (a.hr OR c.employee_id=a.employee_id) ORDER BY priority DESC,c.id),
 'rules',ARRAY(SELECT to_jsonb(r) FROM qualification_rules r WHERE r.depot_id=d.id ORDER BY position_id,title),
 'leave',ARRAY(SELECT to_jsonb(l)||jsonb_build_object('reviewer',u.name) FROM leave_requests l LEFT JOIN users u ON u.id=l.approver
      WHERE l.depot_id=d.id AND (a.hr OR a.review OR l.employee_id=a.employee_id) ORDER BY l.id DESC),
 'hours',ARRAY(SELECT (to_jsonb(w)-'rate')||jsonb_build_object(
      'rate',CASE WHEN a.hr OR 'finance'=ANY(a.permissions) OR a.employee_id=w.employee_id THEN w.rate END,'minutes',w.end_min-w.start_min-w.pause,
      'amount',CASE WHEN a.hr OR 'finance'=ANY(a.permissions) OR a.employee_id=w.employee_id THEN round(w.rate*(w.end_min-w.start_min-w.pause)/60.0) END,'reviewer',u.name)
      FROM work_time w LEFT JOIN users u ON u.id=w.approved_by WHERE w.depot_id=d.id AND (a.timekeeper OR w.employee_id=a.employee_id)
      AND date_trunc('month',w.work_date)=date_trunc('month',a.day) ORDER BY w.work_date DESC,w.id DESC),
 'checks',ARRAY(SELECT to_jsonb(c) FROM duty_checks c WHERE c.shift_id=sid AND (a.hr OR 'control'=ANY(a.permissions) OR c.employee_id=a.employee_id) ORDER BY c.id DESC),
 'events',ARRAY(SELECT to_jsonb(h)||jsonb_build_object('author',u.name) FROM personnel_events h JOIN users u ON u.id=h.actor
      WHERE h.depot_id=d.id AND a.hr ORDER BY h.id DESC LIMIT 500),
 'users',ARRAY(SELECT jsonb_build_object('id',u.id,'name',u.name,'email',u.email,'role',x.role,'enabled',x.enabled,
      'employee_id',x.employee_id,'last_login',u.last_login_at,'created',u.created_at,'effective',l.permissions,
      'sessions',(SELECT count(*) FROM sessions WHERE user_id=u.id))
      FROM depot_access x JOIN users u ON u.id=x.user_id LEFT JOIN live_access l ON l.user_id=u.id AND l.depot_id=x.depot_id
      WHERE x.depot_id=d.id AND a.admin ORDER BY u.name),
 'capabilities',ARRAY(SELECT to_jsonb(c) FROM capability_catalog c WHERE a.admin ORDER BY label),
 'matrix',ARRAY(SELECT to_jsonb(m) FROM role_capabilities m WHERE m.depot_id=d.id AND a.admin ORDER BY role,capability),
 'delegations',ARRAY(SELECT to_jsonb(g) FROM delegated_access g WHERE g.depot_id=d.id AND a.admin ORDER BY g.id DESC),
 'security',ARRAY(SELECT to_jsonb(h)||jsonb_build_object('author',u.name) FROM security_events h JOIN users u ON u.id=h.actor
       WHERE h.depot_id=d.id AND a.admin ORDER BY h.id DESC LIMIT 200)
) FROM context a JOIN depots d ON d.id=a.depot_id;
$$;
CREATE OR REPLACE FUNCTION registers(sid bigint,uid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 WITH ctx AS (
    SELECT a.*,s.service_date AS dt,'hr'=ANY(a.permissions) AS hr,
      a.permissions && ARRAY['finance','cashier'] AS sales,
      a.permissions && ARRAY['time','approve_time','finance','hr'] AS roster,
      a.permissions && ARRAY['stock','mechanic','finance'] AS workshop
    FROM shifts s JOIN live_access a ON s.depot_id=a.depot_id WHERE s.id=sid AND a.user_id=uid
 )
 SELECT jsonb_build_object(
   'duties',ARRAY(SELECT to_jsonb(r)||jsonb_build_object('issue',visible_personnel_issue(coalesce(eligibility(r.employee_id,r.starts::date),eligibility(r.employee_id,(r.ends-interval '1 second')::date)),q.permissions,q.employee_id,r.employee_id),
     'minutes',extract(epoch FROM r.ends-r.starts)::int/60-r.pause)
     FROM duties r WHERE r.depot_id=q.depot_id AND (q.roster OR r.employee_id=q.employee_id)
     AND date_trunc('month',r.starts)=date_trunc('month',q.dt::timestamp) ORDER BY r.starts,r.employee_id),
   'staffing_orders',ARRAY(SELECT to_jsonb(x)||jsonb_build_object('author',u.name) FROM staffing_orders x JOIN users u ON u.id=x.actor
     WHERE x.depot_id=q.depot_id AND (q.hr OR q.employee_id=x.employee_id) ORDER BY x.effective DESC,x.id DESC),
   'driver_changes',ARRAY(SELECT to_jsonb(x)||jsonb_build_object('old_name',a.name,'new_name',b.name,'author',u.name)
      FROM driver_changes x JOIN drivers a ON a.id=x.previous JOIN drivers b ON b.id=x.replacement JOIN users u ON u.id=x.actor
      WHERE x.shift_id=sid AND ('dispatcher'=ANY(q.permissions) OR q.hr OR 'audit'=ANY(q.permissions)) ORDER BY x.id DESC),
   'service',ARRAY(SELECT to_jsonb(p)||jsonb_build_object('remaining',p.due_km-b.odometer,'days',p.due_date-q.dt)
      FROM service_plans p JOIN buses b ON b.id=p.bus_id WHERE p.depot_id=q.depot_id ORDER BY p.due_date,p.id),
   'mechanics',ARRAY(SELECT jsonb_build_object('id',w.id,'name',e.name,'issue',visible_personnel_issue(technician_issue(w.technician,w.starts,w.ends),q.permissions,q.employee_id,w.technician))
      FROM work_orders w JOIN employee_directory e ON e.id=w.technician WHERE w.depot_id=q.depot_id AND q.workshop ORDER BY w.starts,w.id),
   'technicians',ARRAY(SELECT jsonb_build_object('order_id',w.id,'employee_id',e.id,'name',e.name)
      FROM work_orders w JOIN employee_directory e ON e.depot_id=w.depot_id
      WHERE w.depot_id=q.depot_id AND 'mechanic'=ANY(q.permissions) AND w.finished_at IS NULL
       AND technician_issue(e.id,w.starts,w.ends) IS NULL
       AND NOT EXISTS(SELECT 1 FROM work_orders o WHERE o.id<>w.id AND o.technician=e.id AND o.starts<w.ends AND o.ends>w.starts)
      ORDER BY w.id,e.name,e.id),
   'movements',ARRAY(SELECT to_jsonb(m)||jsonb_build_object('author',u.name) FROM stock_moves m JOIN users u ON u.id=m.actor
      WHERE q.workshop AND m.depot_id=q.depot_id ORDER BY m.id DESC LIMIT 300),
   'tariffs',ARRAY(SELECT to_jsonb(r) FROM tariffs r WHERE q.sales AND r.depot_id=q.depot_id ORDER BY r.starts DESC,r.id DESC),
   'payments',ARRAY(SELECT to_jsonb(p)||jsonb_build_object('author',u.name,'trip_id',k.trip_id)
      FROM payments p JOIN tickets k ON k.id=p.ticket_id JOIN trips t ON t.id=k.trip_id JOIN users u ON u.id=p.actor
      WHERE q.sales AND t.shift_id=sid ORDER BY p.id DESC)
 ) FROM ctx q;
$$;
