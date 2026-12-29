CREATE VIEW active_plans AS
    SELECT DISTINCT ON (shift_id) * FROM plans ORDER BY shift_id,version DESC;

CREATE VIEW line_details AS
    SELECT l.*,s.path,s.path[1] AS origin,s.path[cardinality(s.path)] AS destination
    FROM lines l JOIN LATERAL (
        SELECT array_agg(stop_id ORDER BY ordinal) AS path FROM line_stops WHERE line_id=l.id
    ) s ON true;

CREATE VIEW crew_status AS
    SELECT c.*,b.number,b.capacity,b.model,b.odometer,b.norm_ml_km,d.name AS driver,d.license_until,
      d.license_until>=s.service_date AS licensed, i.id AS ban
    FROM crews c JOIN buses b ON b.id=c.bus_id JOIN drivers d ON d.id=c.driver_id
    JOIN shifts s ON s.id=c.shift_id LEFT JOIN incidents i ON i.bus_id=b.id AND i.closed_at IS NULL;

CREATE VIEW trip_status AS
    SELECT t.*,l.code,l.origin,l.destination,l.meters,l.variant,a.crew_id,coalesce(a.deadhead,0) AS deadhead,
      dep.minute AS departed,arr.minute AS arrived,can.minute AS cancelled,can.note AS cancel_reason,
      sales.sold,sales.refunds,sales.revenue,greatest(t.demand,sales.sold-sales.refunds) AS required
    FROM trips t JOIN line_details l ON l.id=t.line_id
    LEFT JOIN active_plans p ON p.shift_id=t.shift_id
    LEFT JOIN assignments a ON a.plan_id=p.id AND a.trip_id=t.id
    LEFT JOIN trip_events dep ON dep.trip_id=t.id AND dep.kind='depart'
    LEFT JOIN trip_events arr ON arr.trip_id=t.id AND arr.kind='arrive'
    LEFT JOIN trip_events can ON can.trip_id=t.id AND can.kind='cancel'
    CROSS JOIN LATERAL (
        SELECT count(*) AS sold,count(refunded_at) AS refunds,
          coalesce(sum(fare) FILTER (WHERE refunded_at IS NULL),0) AS revenue
        FROM tickets WHERE trip_id=t.id
    ) sales;

CREATE VIEW part_balances AS
    SELECT part_id,order_id,
      sum(CASE kind WHEN 'reserve' THEN qty WHEN 'consume' THEN -qty WHEN 'release' THEN -qty ELSE 0 END) AS reserved,
      sum(CASE kind WHEN 'consume' THEN qty WHEN 'return' THEN -qty ELSE 0 END) AS used,
      sum(CASE kind WHEN 'consume' THEN qty*price WHEN 'return' THEN -qty*price ELSE 0 END) AS cost,
      sum(CASE kind WHEN 'request' THEN qty WHEN 'fulfill' THEN -qty ELSE 0 END) AS requested,
      sum(CASE kind WHEN 'receive' THEN qty WHEN 'fulfill' THEN qty ELSE 0 END) AS received
    FROM stock_moves GROUP BY part_id,order_id;
CREATE VIEW inventory AS
    SELECT p.*,coalesce(sum(received-used),0) AS on_hand,coalesce(sum(reserved),0) AS reserved,
      coalesce(sum(received-used-reserved),0) AS free,coalesce(sum(requested),0) AS requested
    FROM parts p LEFT JOIN part_balances b ON b.part_id=p.id GROUP BY p.id;

CREATE FUNCTION planning_input(sid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object(
    'prep',s.prep,
    'trips',coalesce((SELECT jsonb_agg(t ORDER BY coalesce(t.departed,t.start_min), t.departed IS NULL,t.id)
        FROM trip_status t WHERE t.shift_id=s.id),'[]'),
    'crews',coalesce((SELECT jsonb_agg(c ORDER BY length(c.number),c.number,c.id) FROM crew_status c WHERE c.shift_id=s.id),'[]'),
    'transfers',coalesce((SELECT jsonb_agg(x ORDER BY x.origin,x.destination) FROM transfers x WHERE x.depot_id=s.depot_id),'[]')
 ) FROM shifts s WHERE s.id=sid;
$$;

CREATE FUNCTION shift_board(sid bigint, uid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT planning_input(s.id) || jsonb_build_object(
    'id',s.id,'date',s.service_date,'depot',d.name,'role',da.role,'demo',d.demo,'revision',d.revision,
    'stops',coalesce((SELECT jsonb_agg(a ORDER BY a.id) FROM stops a WHERE a.depot_id=d.id),'[]'),
    'lines',coalesce((SELECT jsonb_agg(l ORDER BY l.id) FROM line_details l WHERE l.depot_id=d.id),'[]'),
    'buses',coalesce((SELECT jsonb_agg(b ORDER BY b.number) FROM buses b WHERE b.depot_id=d.id),'[]'),
    'drivers',coalesce((SELECT jsonb_agg(r ORDER BY r.name) FROM drivers r WHERE r.depot_id=d.id),'[]'),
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
    'calculation',(SELECT to_jsonb(c)-'snapshot' FROM calculations c WHERE c.shift_id=s.id ORDER BY c.id DESC LIMIT 1),
    'history',coalesce((SELECT jsonb_agg(h ORDER BY h.id DESC) FROM
        (SELECT o.id,o.action,o.created_at,u.name,o.payload,o.result FROM operations o JOIN users u ON u.id=o.actor
          WHERE o.shift_id=s.id ORDER BY o.id DESC LIMIT 100) h),'[]')
 ) FROM shifts s JOIN depots d ON d.id=s.depot_id JOIN depot_access da ON da.depot_id=d.id
    WHERE s.id=sid AND da.user_id=uid;
$$;
