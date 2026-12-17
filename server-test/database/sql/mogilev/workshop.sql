-- Two separate service windows per vehicle, with eight independent posts and mechanics.
CREATE FUNCTION mogilev_workshop(d bigint, uid bigint, anchor date)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO bays(depot_id,name) SELECT d,'Пост '||n FROM generate_series(1,8) n;
    CREATE TEMP TABLE mg_items ON COMMIT DROP AS SELECT * FROM (VALUES
        (0,'OF','Фильтр масляный',2340,'Плановое обслуживание двигателя'),
        (1,'BT','Ремень привода',4670,'Износ приводного ремня'),
        (2,'AF','Фильтр воздушный',3820,'Загрязнение воздушного фильтра'),
        (3,'LP','Лампа фары',1280,'Не работает ближний свет'),
        (4,'WF','Щётка стеклоочистителя',2560,'Неравномерная очистка стекла'),
        (5,'DP','Датчик двери',8730,'Отказ датчика закрытия двери'),
        (6,'BP','Комплект тормозных накладок',17250,'Предельный износ накладок'),
        (7,'FF','Фильтр топливный',3150,'Падение давления топлива')
    ) v(idx,sku,title,price,defect);
    INSERT INTO parts(depot_id,sku,name,price,minimum,supplier)
    SELECT d,sku,title,price,CASE WHEN idx=5 THEN 30 ELSE 10 END,'Модель · поставщик '||(1+idx%3) FROM mg_items;
    INSERT INTO purchases(depot_id,part_id,supplier,reference,qty,price,due,actor,created_at)
    SELECT d,id,supplier,'МГ-'||sku,80,price,anchor-105,uid,anchor-115 FROM parts WHERE depot_id=d;
    INSERT INTO stock_moves(depot_id,part_id,kind,qty,price,actor,created_at,purchase_id,receipt)
    SELECT d,part_id,'receive',qty,price,uid,anchor-107,id,'ТН-'||reference FROM purchases WHERE depot_id=d;
    INSERT INTO supplier_payments(depot_id,purchase_id,reference,amount,actor,paid_at)
    SELECT d,id,'ПП-'||reference,price*CASE WHEN reference='МГ-DP' THEN 55 ELSE qty END,uid,anchor-102
    FROM purchases WHERE depot_id=d;
    INSERT INTO purchases(depot_id,part_id,supplier,reference,qty,price,due,actor)
    SELECT d,id,supplier,'Дозаказ-'||sku,20,price,anchor+7,uid FROM parts WHERE depot_id=d AND sku='OF';

    CREATE TEMP TABLE mg_repairs ON COMMIT DROP AS
    WITH vehicles AS (
        SELECT b.id AS bid,(row_number() OVER (ORDER BY b.number)-1)::int AS seq,c.details->>'sourceStatus' AS status
        FROM buses b JOIN vehicle_cards c ON c.bus_id=b.id WHERE b.depot_id=d
    ), visits AS (
        SELECT bid,seq,round_no,seq%8+1 AS post,anchor-(95-45*round_no)+seq/8 AS day
        FROM vehicles CROSS JOIN generate_series(0,1) round_no
        UNION ALL
        SELECT bid,seq,2,row_number() OVER (ORDER BY seq)::int,anchor FROM vehicles WHERE status='out'
    )
    SELECT v.*,p.id AS part,p.name,p.price,i.defect,day+time '09:00' AS lo,day+time '11:00' AS hi
    FROM visits v JOIN mg_items i ON i.idx=(v.seq+v.round_no*3)%8
    JOIN parts p ON p.depot_id=d AND p.sku=i.sku;

    INSERT INTO incidents(depot_id,bus_id,defect,actor,created_at,closed_at,inspector,inspection)
    SELECT d,bid,defect,uid,lo-interval '30 min',CASE WHEN round_no<2 THEN hi+interval '15 min' END,
        CASE WHEN round_no<2 THEN uid END,CASE WHEN round_no<2 THEN 'Модель · проверка пройдена' END
    FROM mg_repairs ORDER BY lo,bid;
    WITH tech AS (
        SELECT e.employee_id,row_number() OVER (ORDER BY e.employee_id) AS n
        FROM employment e JOIN positions p ON p.id=e.position_id WHERE e.depot_id=d AND p.specialty='mechanic'
    )
    INSERT INTO work_orders(depot_id,incident_id,bay_id,starts,ends,finished_at,work,labor_cost,technician)
    SELECT d,i.id,b.id,r.lo,r.hi,CASE WHEN round_no<2 THEN r.hi END,
        CASE WHEN round_no<2 THEN 'Замена · '||r.name END,CASE WHEN round_no<2 THEN 2740 END,t.employee_id
    FROM mg_repairs r JOIN incidents i ON i.bus_id=r.bid AND i.created_at=r.lo-interval '30 min'
    JOIN bays b ON b.depot_id=d AND b.name='Пост '||r.post JOIN tech t ON t.n=r.post;
    INSERT INTO stock_moves(depot_id,part_id,order_id,kind,qty,price,actor,created_at)
    SELECT d,r.part,w.id,k.kind,1,r.price,uid,r.lo+k.delay
    FROM mg_repairs r JOIN incidents i ON i.bus_id=r.bid JOIN work_orders w ON w.incident_id=i.id AND w.starts=r.lo
    CROSS JOIN (VALUES('reserve',interval '0 min'),('consume',interval '30 min')) k(kind,delay)
    WHERE r.round_no<2 OR k.kind='reserve' ORDER BY r.lo+k.delay,w.id;
    DROP TABLE mg_repairs,mg_items;
END $$;
