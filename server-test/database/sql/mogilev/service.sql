-- Keep network_imports intact for passengers. The working directory identifies stops by name,
-- so collapse only consecutive duplicates in the dispatch route. Segment lengths and running
-- times are estimates. All start minutes and weekday masks are from the same immutable snapshot.
CREATE FUNCTION mogilev_calendar(d bigint, uid bigint, anchor date, batch_id bigint)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    CREATE TEMP TABLE mg_lines ON COMMIT DROP AS
    SELECT r.*,row_number() OVER (PARTITION BY code ORDER BY external_id)::int AS variant,
        ARRAY(SELECT s.id FROM (
            SELECT name,ord,lag(name) OVER (ORDER BY ord) AS previous
            FROM jsonb_array_elements_text(r.stops) WITH ORDINALITY t(name,ord)
        ) x JOIN stops s ON s.depot_id=d AND s.name=x.name
        WHERE x.name IS DISTINCT FROM x.previous ORDER BY x.ord) AS path
    FROM network_imports i CROSS JOIN LATERAL jsonb_to_recordset(i.routes)
        AS r(external_id text,code text,stops jsonb,schedules jsonb)
    WHERE i.depot_id=d AND i.id=batch_id;

    INSERT INTO lines(depot_id,code,variant,meters)
    SELECT d,code,variant,(cardinality(path)-1)*500 FROM mg_lines ORDER BY code,variant;
    INSERT INTO line_stops(depot_id,line_id,ordinal,stop_id)
    SELECT d,l.id,p.ord,p.stop FROM mg_lines m JOIN lines l USING(code,variant)
    CROSS JOIN LATERAL unnest(m.path) WITH ORDINALITY p(stop,ord) WHERE l.depot_id=d;
    INSERT INTO network_promotions(depot_id,batch,external_id,line_id)
    SELECT d,batch_id,m.external_id,l.id FROM mg_lines m JOIN lines l USING(code,variant) WHERE l.depot_id=d;
    INSERT INTO transfers(depot_id,origin,destination,minutes,meters)
    SELECT d,origin,destination,min(ceil(meters/300.0)),min(meters)
    FROM line_details WHERE depot_id=d AND origin<>destination GROUP BY origin,destination;
    INSERT INTO timetable_templates(depot_id,line_id,label,start_min,end_min,demand,fare,first_date,weekdays)
    SELECT d,l.id,'МГ-'||m.external_id||'-'||v.minute,v.minute,v.minute+ceil(l.meters/300.0),
        45,105,anchor-2,bit_or(s.days)
    FROM mg_lines m JOIN lines l USING(code,variant)
    CROSS JOIN LATERAL jsonb_to_recordset(m.schedules) s(days int,minutes jsonb)
    CROSS JOIN LATERAL (SELECT value::int AS minute FROM jsonb_array_elements_text(s.minutes)) v
    WHERE l.depot_id=d GROUP BY l.id,m.external_id,v.minute ORDER BY l.id,v.minute;
    INSERT INTO tariffs(depot_id,title,starts,ends,price,actor) VALUES
        (d,'Городской · обычный',anchor-2,anchor+90,105,uid),
        (d,'Покупка у водителя',anchor-2,anchor+90,110,uid),
        (d,'Экспресс · свыше 5 т',anchor-2,anchor+90,115,uid);
    DROP TABLE mg_lines;
END $$;

CREATE FUNCTION mogilev_dispatch(d bigint, uid bigint, sid bigint, anchor date)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE run_id bigint;
BEGIN
    INSERT INTO shifts(depot_id,service_date) VALUES(d,anchor-2),(d,anchor-1)
        ON CONFLICT(depot_id,service_date) DO NOTHING;
    INSERT INTO timetable_runs(depot_id,source_shift,actor,first_date,last_date)
        VALUES(d,sid,uid,anchor-2,anchor) RETURNING id INTO run_id;
    -- The solver accepts 180 trips and 150 crews. Start with one duty per vehicle, rotating
    -- eligible city buses and drivers across days. Keep the remaining departures in the calendar.
    CREATE TEMP TABLE mg_release ON COMMIT DROP AS
    WITH slots AS (
        SELECT t.*,s.id AS shift,s.service_date AS day,l.origin,l.meters,
            row_number() OVER (PARTITION BY s.id,t.line_id ORDER BY t.start_min) AS turn
        FROM shifts s JOIN timetable_templates t ON t.depot_id=s.depot_id JOIN line_details l ON l.id=t.line_id
        WHERE s.depot_id=d AND s.service_date BETWEEN anchor-2 AND anchor AND t.start_min BETWEEN 295 AND 659
          AND t.weekdays & (1 << (extract(isodow FROM s.service_date)::int-1)) <> 0
    ), ranked AS (
        SELECT *,row_number() OVER (PARTITION BY shift ORDER BY turn,start_min,id) AS slot FROM slots
    ), city AS (
        SELECT id,odometer,norm_ml_km,row_number() OVER (ORDER BY number) AS seq,count(*) OVER () AS total
        FROM buses WHERE depot_id=d AND state='active' AND capacity>seated AND capacity>=45
    ), staff AS (
        SELECT id,employee_id,row_number() OVER (ORDER BY id) AS seq FROM drivers WHERE depot_id=d
    )
    SELECT r.*,b.id AS bus,b.odometer,b.norm_ml_km,f.id AS driver,f.employee_id,
        r.day<anchor OR r.end_min<=390 AS completed,
        r.day::timestamp+r.start_min*interval '1 minute' AS departure,
        r.day::timestamp+r.end_min*interval '1 minute' AS arrival
    FROM ranked r JOIN city b ON b.seq=1+(r.slot-1+37*(anchor-r.day))%b.total AND r.slot<=b.total
    JOIN staff f ON f.seq=r.slot+(anchor-r.day)*120 WHERE r.slot<=120;

    INSERT INTO trips(depot_id,shift_id,label,line_id,start_min,end_min,demand,fare,timetable_template_id,timetable_run_id)
    SELECT d,shift,label,line_id,start_min,end_min,demand,fare,id,run_id FROM mg_release ORDER BY day,start_min,id;
    INSERT INTO crews(depot_id,shift_id,bus_id,driver_id,location,available,until_min)
    SELECT d,shift,bus,driver,origin,270,780 FROM mg_release ORDER BY day,slot;
    INSERT INTO duty_checks(depot_id,shift_id,employee_id,passed,note,actor,checked_at)
    SELECT d,shift,employee_id,true,'Модель · предсменный контроль',uid,day+time '04:25' FROM mg_release;
    INSERT INTO plans(shift_id,version,actor,method,reason,created_at)
    SELECT DISTINCT shift,1,uid,'initial','Модель утреннего выпуска',day+time '04:20' FROM mg_release;
    INSERT INTO assignments(shift_id,plan_id,trip_id,crew_id)
    SELECT m.shift,p.id,t.id,c.id FROM mg_release m JOIN plans p ON p.shift_id=m.shift
        JOIN trips t ON t.shift_id=m.shift AND t.timetable_template_id=m.id
        JOIN crews c ON c.shift_id=m.shift AND c.bus_id=m.bus;
    INSERT INTO trip_events(shift_id,trip_id,kind,minute,crew_id,actor,note,created_at)
    SELECT m.shift,a.trip_id,k.kind,k.minute,a.crew_id,uid,'Расчётное выполнение',k.stamp
    FROM mg_release m JOIN crews c ON c.shift_id=m.shift AND c.bus_id=m.bus
    JOIN assignments a ON a.crew_id=c.id
    CROSS JOIN LATERAL (VALUES('depart',m.start_min,m.departure),('arrive',m.end_min,m.arrival)) k(kind,minute,stamp)
    WHERE m.completed OR (k.kind='depart' AND m.start_min<=390) ORDER BY k.stamp;
    INSERT INTO tickets(trip_id,channel,fare,actor,sold_at,tariff_id,payment_method)
    SELECT t.id,(ARRAY['cashdesk','conductor','validator','qr','online'])[g%5+1],m.fare,uid,
        m.departure-interval '10 minutes'+g*interval '10 seconds',f.id,
        (ARRAY['cash','cash','card','mobile','bank'])[g%5+1]
    FROM mg_release m JOIN trips t ON t.shift_id=m.shift AND t.timetable_template_id=m.id
    JOIN tariffs f ON f.depot_id=d AND f.price=m.fare
    CROSS JOIN LATERAL generate_series(1,5+m.slot::int%11) g
    WHERE m.completed OR m.start_min<=390 ORDER BY m.departure,g;

    -- Reconstruct successive odometer readings backwards from the current vehicle card.
    CREATE TEMP TABLE mg_fuel ON COMMIT DROP AS
    SELECT c.id AS crew,m.*,ceil(m.meters/1000.0)::int AS distance,
        m.odometer-sum(ceil(m.meters/1000.0)) OVER (PARTITION BY m.bus ORDER BY day DESC) AS initial
    FROM mg_release m JOIN crews c ON c.shift_id=m.shift AND c.bus_id=m.bus WHERE m.completed;
    INSERT INTO fuel_entries(shift_id,crew_id,odometer,km,ml,cost,actor,created_at)
    SELECT shift,crew,initial+distance,distance,distance*norm_ml_km,round(distance*norm_ml_km*0.25),uid,arrival+interval '5 min'
    FROM mg_fuel ORDER BY arrival;
    INSERT INTO fuel_statements(shift_id,crew_id,before_ml,after_ml,initial_km,final_km,bought_ml,norm_ml_km,actor,recorded_at)
    SELECT shift,crew,85000,85000,initial,initial+distance,distance*norm_ml_km,norm_ml_km,uid,arrival+interval '10 min'
    FROM mg_fuel ORDER BY arrival;
    DROP TABLE mg_release,mg_fuel;
END $$;

CREATE FUNCTION mogilev_time(d bigint, uid bigint, anchor date)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO duties(depot_id,employee_id,starts,ends,pause,kind,created_by)
    SELECT d,e.employee_id,s.service_date+times.lo,s.service_date+times.lo+interval '8 hours 30 min',30,
        CASE WHEN p.specialty='mechanic' THEN 'repair' ELSE 'regular' END,uid
    FROM employment e JOIN positions p ON p.id=e.position_id JOIN shifts s ON s.depot_id=e.depot_id
    LEFT JOIN drivers v ON v.employee_id=e.employee_id LEFT JOIN crews c ON c.driver_id=v.id AND c.shift_id=s.id
    CROSS JOIN LATERAL (SELECT CASE WHEN c.id IS NULL THEN time '08:00' ELSE time '04:30' END AS lo) times
    WHERE e.depot_id=d AND s.service_date BETWEEN anchor-2 AND anchor
      AND (p.specialty<>'driver' OR c.id IS NOT NULL);
    INSERT INTO work_time(depot_id,employee_id,work_date,start_min,end_min,pause,kind,rate,note,actor,approved_by,approved_at)
    SELECT d,r.employee_id,r.starts::date,t.lo,t.lo+510,r.pause,r.kind,e.rate,'Модель · по графику',uid,uid,r.ends
    FROM duties r JOIN employment e ON e.employee_id=r.employee_id
    CROSS JOIN LATERAL (SELECT extract(epoch FROM r.starts::time)::int/60 AS lo) t
    WHERE r.depot_id=d AND r.starts::date<anchor;
    -- Draft only. No simulated authorisation or external payment.
    INSERT INTO payroll(depot_id,employee_id,period,items,base,bonus,deduction,reason,author)
    SELECT d,employee_id,period,items,base,0,0,'Модель · за отработанные смены',uid
    FROM monthly_hours WHERE depot_id=d;
END $$;

CREATE FUNCTION mogilev_populate(d bigint, uid bigint, sid bigint, batch_id bigint, fleet jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE anchor date; summary jsonb;
BEGIN
    SELECT service_date INTO STRICT anchor FROM shifts WHERE id=sid AND depot_id=d;
    PERFORM mogilev_vehicles(d,uid,anchor,fleet);
    PERFORM mogilev_staff(d,uid,anchor);
    PERFORM mogilev_workshop(d,uid,anchor);
    PERFORM mogilev_calendar(d,uid,anchor,batch_id);
    PERFORM mogilev_dispatch(d,uid,sid,anchor);
    PERFORM mogilev_time(d,uid,anchor);
    SELECT jsonb_build_object('batch',batch_id,'date',anchor,
        'buses',(SELECT count(*) FROM buses WHERE depot_id=d),
        'staff',(SELECT count(*) FROM employees WHERE depot_id=d),
        'templates',(SELECT count(*) FROM timetable_templates WHERE depot_id=d),
        'trips',(SELECT count(*) FROM trips WHERE shift_id=sid)) INTO summary;
    INSERT INTO security_events(depot_id,actor,action,details) VALUES(d,uid,'populate_mogilev',summary);
    RETURN summary;
END $$;
