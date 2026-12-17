-- Only the number, plate, model, known build year and source status come from Fotobus.
-- No substitute VIN. Manual entry still requires the normal 17-character identifier.
ALTER TABLE vehicle_cards ALTER COLUMN vin DROP NOT NULL,
    ADD CONSTRAINT vin_required_unless_imported CHECK(vin IS NOT NULL OR details ? 'sourcePlate');

CREATE FUNCTION mogilev_vehicles(d bigint, uid bigint, anchor date, fleet jsonb)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    CREATE TEMP TABLE mg_vehicle ON COMMIT DROP AS
    WITH src AS (
        SELECT row_number() OVER (ORDER BY plate)::int AS n, *,
            substring(model FROM '^MAZ-([0-9]{3})') AS family,
            translate(replace(replace(plate,' ',''),'-',''),'АВЕКМНОРСТУХІ','ABEKMHOPCTYXI') AS plate_key
        FROM jsonb_to_recordset(fleet) AS r(number text,plate text,model text,year int,status text)
    )
    SELECT n,coalesce(number,'б/н-'||plate_key) AS number,plate_key,plate,year,status,model,
        CASE WHEN family IN ('105','215','216') THEN 43 WHEN family='107' THEN 38
             WHEN family IN ('103','203','303') THEN 28 WHEN family='206' THEN 25
             WHEN family IN ('241','256') OR model LIKE 'Neman%' THEN 27
             WHEN family IN ('251','152','231') OR model LIKE 'Yutong%' OR model LIKE 'GolAZ%' THEN 49
             ELSE 16 END AS seated,
        CASE WHEN family IN ('105','215','216') THEN 107 WHEN family='107' THEN 95
             WHEN family IN ('103','203','303') THEN 72 WHEN family='206' THEN 40 ELSE 0 END AS standing,
        12500 + n*3541%18000 + greatest(0,extract(year FROM anchor)::int-coalesce(year,2021))*(41200+n*79%16500) AS km,
        CASE WHEN family IN ('105','107','215','216') THEN 438 WHEN family='206' THEN 255
             WHEN family IN ('103','203','303') THEN 332 WHEN family IS NOT NULL OR model LIKE 'Yutong%'
             OR model LIKE 'GolAZ%' THEN 268 ELSE 152 END AS norm
    FROM src;

    INSERT INTO buses(depot_id,number,model,capacity,odometer,norm_ml_km,plate,state,seated)
    SELECT d,number,model,seated+standing,km,norm,plate_key,
        CASE WHEN status<>'operating' THEN 'idle' WHEN n%17=0 THEN 'reserve' ELSE 'active' END,seated
    FROM mg_vehicle ORDER BY number;

    INSERT INTO vehicle_cards(depot_id,bus_id,details)
    SELECT d,b.id,jsonb_strip_nulls(jsonb_build_object(
        'action','card','bus',b.id,'number',b.number,'plate',b.plate,'state',b.state,'model',b.model,
        'maker',split_part(replace(b.model,'-',' '),' ',1),'year',v.year,'sourcePlate',v.plate,
        'sourceStatus',v.status,'category',CASE WHEN v.standing>0 THEN 'Городской' ELSE 'Сидячий' END,
        'owner','Могилёвский филиал · Автобусный парк №1','seated',v.seated,'standing',v.standing,
        'columns',CASE WHEN v.seated<20 THEN 3 ELSE 4 END,'ramp',v.standing>0 AND v.year>=2013,
        'exits',CASE WHEN v.standing>=100 THEN 4 WHEN v.standing>0 THEN 3 ELSE 2 END,
        'ac',coalesce(v.year>=2022,false),'wifi',false,'charging',coalesce(v.year>=2024,false),
        'reason','Fotobus · парк 165. Пробег и комплектация расчётные'))
    FROM mg_vehicle v JOIN buses b ON b.depot_id=d AND b.number=v.number;

    INSERT INTO vehicle_events(depot_id,bus_id,actor,odometer,details)
    SELECT d,b.id,uid,b.odometer,c.details FROM buses b JOIN vehicle_cards c ON c.bus_id=b.id WHERE b.depot_id=d;

    INSERT INTO vehicle_documents(depot_id,bus_id,kind,number,issued,expires,mandatory)
    SELECT d,b.id,k.title,'МОД-'||k.code||'-'||v.n,anchor-30-v.n%90,anchor+k.days-v.n%90,true
    FROM mg_vehicle v JOIN buses b ON b.depot_id=d AND b.number=v.number
    CROSS JOIN (VALUES('Техосмотр','ТО',125),('Страховка','СТ',335),('Регистрация','РГ',1795)) k(title,code,days);

    INSERT INTO vehicle_components(depot_id,bus_id,title,serial,warranty,installed_at,installed_km)
    SELECT d,b.id,k.title,'МОД-'||k.code||'-'||v.n,anchor+300-v.n,anchor-45,v.km-3600
    FROM mg_vehicle v JOIN buses b ON b.depot_id=d AND b.number=v.number
    CROSS JOIN (VALUES('Аккумулятор','АКБ'),('Бортовой терминал','БТ')) k(title,code);
    INSERT INTO service_plans(depot_id,bus_id,title,every_km,every_days,due_km,due_date)
    SELECT d,b.id,'Периодическое ТО',15000,180,v.km+300+(v.n*367)%13200,anchor+3+(v.n*31)%150
    FROM mg_vehicle v JOIN buses b ON b.depot_id=d AND b.number=v.number;
    DROP TABLE mg_vehicle;
END $$;
