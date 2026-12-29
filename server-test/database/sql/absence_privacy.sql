-- Dispatchers may edit the current absence flag; saved diagnostics are still personnel-scoped.
CREATE OR REPLACE FUNCTION planning_projection(data jsonb,permissions text[],owner bigint,operational boolean)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE WHEN data IS NULL THEN NULL ELSE data || jsonb_build_object(
    'crews',coalesce((SELECT jsonb_agg(c.crew || jsonb_build_object(
        'absent',CASE WHEN mask.absence THEN false ELSE (c.crew->>'absent')::boolean END,
        'licensed',CASE WHEN mask.absence THEN false ELSE (c.crew->>'licensed')::boolean END,
        'personnel_issue',visible_personnel_issue(CASE WHEN mask.absence THEN 'водитель отсутствует'
            ELSE coalesce(c.crew->>'personnel_issue',CASE WHEN (c.crew->>'licensed')::boolean IS FALSE THEN 'допуск истёк' END) END,
            permissions,owner,(c.crew->>'employee_id')::bigint,'экипаж недоступен')) ORDER BY c.ord)
        FROM jsonb_array_elements(data->'crews') WITH ORDINALITY AS c(crew,ord)
        CROSS JOIN LATERAL (SELECT (c.crew->>'absent')::boolean IS TRUE
            AND (permissions && ARRAY['hr','control'] OR owner=(c.crew->>'employee_id')::bigint
                OR (operational AND 'dispatcher'=ANY(permissions))) IS NOT TRUE AS absence) mask),'[]'),
    'trips',CASE WHEN permissions && ARRAY['cashier','finance'] THEN data->'trips'
        ELSE coalesce((SELECT jsonb_agg(t.trip || jsonb_build_object('required',coalesce(t.trip->'demand','0'::jsonb),
            'sold',0,'refunds',0,'revenue',0) ORDER BY t.ord)
            FROM jsonb_array_elements(data->'trips') WITH ORDINALITY AS t(trip,ord)),'[]') END
    ) END;
$$;

CREATE OR REPLACE FUNCTION planning_projection(data jsonb,permissions text[],owner bigint)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT planning_projection(data,permissions,owner,false);
$$;

CREATE OR REPLACE FUNCTION shift_board(sid bigint, uid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT planning_projection(planning_input(s.id),da.permissions,da.employee_id,true) || jsonb_build_object(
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

