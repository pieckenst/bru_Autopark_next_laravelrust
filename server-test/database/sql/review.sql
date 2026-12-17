-- Only finance can see settlement amounts. Warehouse staff still receive delivery details.
CREATE OR REPLACE FUNCTION ledger_register(sid bigint,uid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object(
   'purchases',ARRAY(SELECT (CASE WHEN 'finance'=ANY(a.permissions) THEN to_jsonb(p)
       ELSE to_jsonb(p)-'paid'-'debt' END)||jsonb_build_object(
       'receipts',ARRAY(SELECT jsonb_build_object('reference',receipt,'qty',qty,'date',created_at)
            FROM stock_moves WHERE purchase_id=p.id ORDER BY id),
       'payments',ARRAY(SELECT jsonb_build_object('reference',reference,'amount',amount,'date',paid_at)
            FROM supplier_payments WHERE purchase_id=p.id AND 'finance'=ANY(a.permissions) ORDER BY id))
        FROM purchase_balance p WHERE p.depot_id=s.depot_id AND a.permissions && ARRAY['stock','finance'] ORDER BY p.id DESC),
   'wages',ARRAY(SELECT jsonb_build_object('employee',e.id,'name',e.name,'personnel_no',e.personnel_no,'period',h.period,
       'base',h.base,'pending',h.pending,'items',coalesce(h.items,'[]'),'sheet',to_jsonb(p),'stale',p.items IS DISTINCT FROM h.items)
       FROM monthly_hours h JOIN employee_directory e ON e.id=h.employee_id
       LEFT JOIN payroll p ON p.depot_id=h.depot_id AND p.employee_id=h.employee_id AND p.period=h.period
       WHERE h.depot_id=s.depot_id AND h.period=date_trunc('month',s.service_date::timestamp)::date
       AND 'finance'=ANY(a.permissions) ORDER BY e.name,e.id))
 FROM shifts s JOIN live_access a ON a.depot_id=s.depot_id WHERE s.id=sid AND a.user_id=uid
$$;

-- Keep immutable source data out of the shift board. Fetch one snapshot when opened.
CREATE OR REPLACE FUNCTION network_register(did bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object(
   'batches',ARRAY(SELECT jsonb_build_object('id',id,'version',version,'retrieved',retrieved,'fingerprint',fingerprint,
      'directions',jsonb_array_length(routes),'published',coalesce((SELECT jsonb_object_agg(external_id,line_id) FROM network_promotions p WHERE p.batch=i.id),'{}'))
      FROM network_imports i WHERE depot_id=did ORDER BY id DESC),
   'editions',ARRAY(SELECT e FROM route_editions e WHERE depot_id=did ORDER BY starts DESC,id DESC))
$$;

-- Allowlist operational driver fields. Credentials are visible only to HR and the driver.
CREATE OR REPLACE FUNCTION office_data(sid bigint,uid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
WITH context AS (
    SELECT a.*,s.service_date AS day,a.role='admin' AS admin,
      'hr'=ANY(a.permissions) AS hr, 'approve_leave'=ANY(a.permissions) AS review,
      a.permissions && ARRAY['time','approve_time','finance'] AS timekeeper
    FROM shifts s JOIN live_access a ON a.depot_id=s.depot_id WHERE s.id=sid AND a.user_id=uid
)
SELECT jsonb_build_object(
 'uid',uid,'self',a.employee_id,'permissions',a.permissions,'today',current_date,'require_check',d.require_check,
 'drivers',ARRAY(SELECT jsonb_build_object('id',r.id,'name',r.name,'employee_id',r.employee_id,
       'license_until',CASE WHEN a.hr OR a.employee_id=r.employee_id THEN category_d_until(r.employee_id,a.day) END,
       'issue',visible_personnel_issue(eligibility(r.employee_id,a.day),a.permissions,a.employee_id,r.employee_id),
       'windows',ARRAY(SELECT jsonb_build_object('first',greatest(0,j.starts-a.day),
          'last',least(1,j.ends-a.day-1))
          FROM employment j JOIN positions p ON p.id=j.position_id
          WHERE (a.hr OR a.employee_id=r.employee_id OR 'dispatcher'=ANY(a.permissions))
             AND j.employee_id=r.employee_id AND p.specialty='driver' AND j.starts<=a.day+1
             AND (j.ends IS NULL OR j.ends>a.day) ORDER BY j.starts),
       'replacement_for',ARRAY(
          WITH windows AS MATERIALIZED (
            SELECT available,until_min FROM crews WHERE shift_id=sid GROUP BY available,until_min
          ), eligible AS MATERIALIZED (
          SELECT c.* FROM windows c WHERE 'dispatcher'=ANY(a.permissions)
          AND NOT EXISTS(SELECT 1 FROM crews other JOIN shifts os ON os.id=other.shift_id
            WHERE other.driver_id=r.id AND other.shift_id<>sid
              AND tsrange(os.service_date+other.available*interval '1 minute',os.service_date+other.until_min*interval '1 minute')
               && tsrange(a.day+c.available*interval '1 minute',a.day+c.until_min*interval '1 minute'))
          AND NOT EXISTS(SELECT 1 FROM crews k WHERE k.shift_id=sid AND k.driver_id=r.id)
          AND driver_issue(r.employee_id,sid,c.available,c.until_min) IS NULL
          AND duty_issue(r.employee_id,a.day+c.available*interval '1 minute',a.day+c.until_min*interval '1 minute') IS NULL
          )
          SELECT k.id FROM eligible JOIN crews k USING(available,until_min)
          WHERE k.shift_id=sid ORDER BY k.id))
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
