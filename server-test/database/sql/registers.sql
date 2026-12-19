CREATE FUNCTION registers(sid bigint,uid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 WITH ctx AS (
    SELECT a.*,s.service_date AS dt,'hr'=ANY(a.permissions) AS hr,
      a.permissions && ARRAY['finance','cashier'] AS sales,
      a.permissions && ARRAY['time','approve_time','finance','hr'] AS roster,
      a.permissions && ARRAY['stock','mechanic','finance'] AS workshop
    FROM shifts s JOIN live_access a ON s.depot_id=a.depot_id WHERE s.id=sid AND a.user_id=uid
 )
 SELECT jsonb_build_object(
   'duties',ARRAY(SELECT to_jsonb(r)||jsonb_build_object('issue',coalesce(eligibility(r.employee_id,r.starts::date),eligibility(r.employee_id,(r.ends-interval '1 second')::date)),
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
   'mechanics',ARRAY(SELECT jsonb_build_object('id',w.id,'name',e.name,'issue',technician_issue(w.technician,w.starts,w.ends))
      FROM work_orders w JOIN employee_directory e ON e.id=w.technician WHERE w.depot_id=q.depot_id AND q.workshop),
   'movements',ARRAY(SELECT to_jsonb(m)||jsonb_build_object('author',u.name) FROM stock_moves m JOIN users u ON u.id=m.actor
      WHERE q.workshop AND m.depot_id=q.depot_id ORDER BY m.id DESC LIMIT 300),
   'tariffs',ARRAY(SELECT to_jsonb(r) FROM tariffs r WHERE q.sales AND r.depot_id=q.depot_id ORDER BY r.starts DESC,r.id DESC),
   'payments',ARRAY(SELECT to_jsonb(p)||jsonb_build_object('author',u.name,'trip_id',k.trip_id)
      FROM payments p JOIN tickets k ON k.id=p.ticket_id JOIN trips t ON t.id=k.trip_id JOIN users u ON u.id=p.actor
      WHERE q.sales AND t.shift_id=sid ORDER BY p.id DESC)
 ) FROM ctx q;
$$;
