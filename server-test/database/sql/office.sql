-- Private records are returned only to an authorized operator or their owner.
CREATE FUNCTION office_data(sid bigint,uid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
WITH context AS (
    SELECT a.*,s.service_date AS day,a.role='admin' AS admin,
      'hr'=ANY(a.permissions) AS hr, 'approve_leave'=ANY(a.permissions) AS review,
      a.permissions && ARRAY['time','approve_time','finance'] AS timekeeper
    FROM shifts s JOIN live_access a ON a.depot_id=s.depot_id WHERE s.id=sid AND a.user_id=uid
)
SELECT jsonb_build_object(
 'uid',uid,'self',a.employee_id,'permissions',a.permissions,'today',current_date,'require_check',d.require_check,
 'drivers',ARRAY(SELECT to_jsonb(r)||jsonb_build_object('issue',eligibility(r.employee_id,a.day)) FROM drivers r
    JOIN employment j ON j.employee_id=r.employee_id AND j.starts<=a.day AND (j.ends IS NULL OR j.ends>a.day)
    JOIN positions p ON p.id=j.position_id AND p.specialty='driver' WHERE r.depot_id=d.id ORDER BY r.name),
 'departments',ARRAY(SELECT to_jsonb(p) FROM departments p WHERE p.depot_id=d.id ORDER BY p.name),
 'positions',ARRAY(SELECT to_jsonb(p)||jsonb_build_object('filled',(SELECT count(*) FROM employment j WHERE
      j.position_id=p.id AND j.starts<=a.day AND (j.ends IS NULL OR j.ends>a.day))) FROM positions p WHERE p.depot_id=d.id ORDER BY p.title),
 'people',ARRAY(SELECT jsonb_build_object('id',e.id,'name',e.name,'personnel_no',e.personnel_no,'driver_id',e.driver_id,
     'position_id',j.position_id,'department_id',p.department_id,'issue',eligibility(e.id,a.day),
     'hired',e.hired,'dismissed',e.dismissed,'specialty',p.specialty,'position',p.title,
     'check',(SELECT passed FROM duty_checks dc WHERE dc.shift_id=sid AND dc.employee_id=e.id ORDER BY dc.id DESC LIMIT 1))
     || CASE WHEN a.hr OR a.employee_id=e.id THEN to_jsonb(e) ELSE '{}'::jsonb END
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
 'hours',ARRAY(SELECT to_jsonb(w)||jsonb_build_object('minutes',w.end_min-w.start_min-w.pause,
      'amount',round(w.rate*(w.end_min-w.start_min-w.pause)/60.0),'reviewer',u.name)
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
