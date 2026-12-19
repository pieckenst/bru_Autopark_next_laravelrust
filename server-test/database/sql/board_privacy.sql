CREATE OR REPLACE FUNCTION shift_board(sid bigint, uid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT input.data || jsonb_build_object(
    'crews',coalesce((SELECT jsonb_agg(
        CASE WHEN c.crew->>'personnel_issue'='нет предсменного допуска'
            AND ('hr'=ANY(da.permissions) OR 'control'=ANY(da.permissions)
                OR da.employee_id=(c.crew->>'employee_id')::bigint) IS NOT TRUE
        THEN c.crew || jsonb_build_object('personnel_issue','экипаж недоступен')
        ELSE c.crew END ORDER BY c.ord)
        FROM jsonb_array_elements(input.data->'crews') WITH ORDINALITY AS c(crew,ord)),'[]'),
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
    'tickets',coalesce((SELECT jsonb_agg(k ORDER BY k.id DESC) FROM tickets k JOIN trips t ON t.id=k.trip_id WHERE t.shift_id=s.id),'[]'),
    'plans',coalesce((SELECT jsonb_agg(to_jsonb(p)||jsonb_build_object('rows',
        coalesce((SELECT jsonb_agg(a ORDER BY a.trip_id) FROM assignments a WHERE a.plan_id=p.id),'[]')) ORDER BY p.version DESC)
        FROM plans p WHERE p.shift_id=s.id),'[]'),
    'calculation',(SELECT to_jsonb(c)-'snapshot' FROM calculations c WHERE c.shift_id=s.id ORDER BY c.id DESC LIMIT 1)
 ) FROM shifts s JOIN depots d ON d.id=s.depot_id JOIN live_access da ON da.depot_id=d.id
    CROSS JOIN LATERAL (SELECT planning_input(s.id) AS data) input
    WHERE s.id=sid AND da.user_id=uid;
$$;

CREATE OR REPLACE FUNCTION eligibility(eid bigint,day date) RETURNS text LANGUAGE sql STABLE AS $$
 SELECT CASE
   WHEN NOT contracted(eid,day) THEN 'нет действующего договора'
   WHEN EXISTS(SELECT 1 FROM enrollment n JOIN training_sessions t ON t.id=n.course_id
     WHERE n.employee_id=eid AND n.status<>'cancelled' AND day BETWEEN t.starts AND t.ends) THEN 'обучение'
   ELSE qualification_issue(eid,day) END;
$$;
