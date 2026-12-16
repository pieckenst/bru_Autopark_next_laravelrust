-- Execute only after the new demo depot has been inserted in this transaction.
DO $$
DECLARE
    d bigint := (SELECT id FROM depots WHERE name='Учебный парк' AND demo);
    s bigint; p bigint; west bigint; east bigint; yard bigint; middle_stop bigint;
    outbound bigint; inbound bigint; stock bigint;
    uid bigint := (SELECT user_id FROM depot_access WHERE depot_id=d AND role='admin');
BEGIN
    INSERT INTO shifts(depot_id,service_date) VALUES(d,current_date) RETURNING id INTO s;
    INSERT INTO stops(depot_id,name) VALUES(d,'Парк') RETURNING id INTO yard;
    INSERT INTO stops(depot_id,name) VALUES(d,'Западная') RETURNING id INTO west;
    INSERT INTO stops(depot_id,name) VALUES(d,'Восточная') RETURNING id INTO east;
    INSERT INTO stops(depot_id,name) VALUES(d,'Центр') RETURNING id INTO middle_stop;
    INSERT INTO transfers VALUES
      (d,east,west,20,8000),(d,west,east,20,8000),(d,yard,west,9,3000),
      (d,yard,east,15,6000),(d,west,yard,10,3000),(d,east,yard,15,6000);
    INSERT INTO lines(depot_id,code,meters) VALUES(d,'12',12500) RETURNING id INTO outbound;
    INSERT INTO lines(depot_id,code,variant,meters) VALUES(d,'12',2,12800) RETURNING id INTO inbound;
    INSERT INTO line_stops VALUES(d,outbound,1,west),(d,outbound,2,middle_stop),(d,outbound,3,east),
       (d,inbound,1,east),(d,inbound,2,middle_stop),(d,inbound,3,west);
    INSERT INTO buses(depot_id,number,model,capacity,odometer,norm_ml_km) VALUES
       (d,'101','МАЗ 203',90,156800,334),(d,'102','МАЗ 206',60,74300,258),
       (d,'103','МАЗ 203',90,102900,334),(d,'104','МАЗ 203',90,83540,334);
    INSERT INTO drivers(depot_id,name,license_until) SELECT d,'Водитель '||number,current_date+365 FROM buses WHERE depot_id=d;
    INSERT INTO crews(depot_id,shift_id,bus_id,driver_id,location,available,until_min,reserve)
      SELECT d,s,b.id,r.id,CASE b.number WHEN '101' THEN east WHEN '103' THEN west ELSE yard END,395,540,b.number='104'
      FROM buses b JOIN drivers r ON r.depot_id=b.depot_id AND r.name='Водитель '||b.number WHERE b.depot_id=d;
    INSERT INTO trips(depot_id,shift_id,label,line_id,start_min,end_min,demand,fare) VALUES
       (d,s,'А',outbound,420,456,50,100),(d,s,'Б',inbound,430,468,80,100),(d,s,'В',inbound,476,512,45,100);
    INSERT INTO plans(shift_id,version,actor,method,reason) VALUES(s,1,uid,'initial','План выпуска') RETURNING id INTO p;
    INSERT INTO assignments(shift_id,plan_id,trip_id,crew_id)
       SELECT s,p,t.id,c.id FROM trips t JOIN crew_status c ON c.shift_id=t.shift_id
       AND c.number=CASE WHEN t.label='Б' THEN '101' ELSE '103' END WHERE t.shift_id=s;
    INSERT INTO bays(depot_id,name) VALUES(d,'Пост 1'),(d,'Пост 2');
    INSERT INTO parts(depot_id,sku,name,price) VALUES(d,'F-203','Фильтр масляный',2340) RETURNING id INTO stock;
    INSERT INTO stock_moves(depot_id,part_id,kind,qty,price,actor) VALUES(d,stock,'receive',3,2340,uid);
    INSERT INTO parts(depot_id,sku,name,price) VALUES(d,'B-206','Ремень привода',4670);
END $$;
