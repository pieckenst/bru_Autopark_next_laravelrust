-- Fictional personnel. Names and rates are deterministic, with no imported personal data or login accounts.
CREATE FUNCTION mogilev_staff(d bigint, uid bigint, anchor date)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE course bigint;
BEGIN
    INSERT INTO departments(depot_id,code,name,parent_id)
    SELECT d,k.code,k.title,p.id FROM (VALUES
        ('MG1','Автоколонна №1','OP'),('MG2','Автоколонна №2','OP'),('MGD','Диспетчерская','OP'),
        ('MGR','Ремонтные мастерские','TECH'),('MGS','Снабжение и склад','TECH'),
        ('MGH','Отдел кадров',NULL),('MGF','Планово-экономический отдел',NULL),
        ('MGT','Контрольно-ревизорская служба','OP'),('MGC','Обслуживание пассажиров','OP'),
        ('MGA','Администрация',NULL),('MGW','Хозяйственная служба','TECH')
    ) k(code,title,parent) LEFT JOIN departments p ON p.depot_id=d AND p.code=k.parent;

    CREATE TEMP TABLE mg_posts(unit text,title text,specialty text,rate int,staff int) ON COMMIT DROP;
    INSERT INTO mg_posts VALUES
        ('OP','Водитель автобуса','driver',1370,100),('MG1','Водитель городских маршрутов','driver',1420,200),
        ('MG2','Водитель регулярных рейсов','driver',1390,200),('TECH','Механик','mechanic',1370,10),
        ('MGR','Слесарь по ремонту автомобилей','mechanic',1160,78),('MGR','Автоэлектрик','mechanic',1290,22),
        ('MGD','Диспетчер','dispatcher',1250,36),('MGC','Билетный кассир','cashier',985,36),
        ('MGC','Кондуктор','cashier',940,166),('MGS','Кладовщик','stock',1010,16),
        ('MGS','Специалист по снабжению','stock',1190,8),('MGH','Инспектор по кадрам','office',1200,16),
        ('MGF','Экономист','office',1410,10),('MGF','Бухгалтер','office',1360,12),
        ('MGT','Контролёр','office',1130,18),('MGA','Инженер','office',1480,24),
        ('MGW','Рабочий по обслуживанию зданий','office',935,24);
    INSERT INTO positions(depot_id,department_id,title,specialty,slots,hourly)
    SELECT d,h.id,m.title,m.specialty,m.staff+2,m.rate FROM mg_posts m
    JOIN departments h ON h.depot_id=d AND h.code=m.unit WHERE m.unit NOT IN ('OP','TECH');
    UPDATE positions p SET hourly=m.rate FROM mg_posts m,departments h
      WHERE p.depot_id=d AND h.id=p.department_id AND h.code=m.unit AND p.title=m.title AND p.hourly=0;
    INSERT INTO qualification_rules(depot_id,position_id,kind,title)
    SELECT d,id,'medical','Медицинская справка' FROM positions WHERE depot_id=d AND specialty='driver';

    CREATE TEMP TABLE mg_staff ON COMMIT DROP AS
    WITH jobs AS (
        SELECT p.id AS post,p.specialty,p.hourly,row_number() OVER (ORDER BY p.id,g)::int AS n
        FROM mg_posts m JOIN departments h ON h.depot_id=d AND h.code=m.unit
        JOIN positions p ON p.department_id=h.id AND p.title=m.title CROSS JOIN LATERAL generate_series(1,m.staff) g
    )
    SELECT *, 'МГ-'||lpad(n::text,4,'0') AS badge, anchor-365-n*113%4200 AS hired,
      n%5=0 OR (specialty IN ('cashier','office') AND n%3<>1) AS female FROM jobs;

    INSERT INTO employees(depot_id,personnel_no,surname,given_name,patronymic,birth_date,hired)
    SELECT d,badge,
        (ARRAY['Ковалёв','Савинов','Морозов','Громов','Левков','Зайцев','Баранов','Карпов','Мельников','Зубков',
               'Павлов','Соколов','Романов','Шестаков','Титов','Денисов','Петров','Быков','Антонов','Фролов',
               'Гордеев','Лапин','Смирнов','Новиков','Козлов','Дроздов','Сергеев','Кузнецов','Белов','Волков','Бобров'])[1+n%31]
            ||CASE WHEN female THEN 'а' ELSE '' END,
        (CASE WHEN female THEN ARRAY['Анна','Елена','Вера','Екатерина','Алла','Мария','Ирина','Людмила','Ольга','Валерия','Юлия']
              ELSE ARRAY['Илья','Артём','Антон','Владимир','Алексей','Денис','Егор','Игорь','Павел','Михаил','Сергей'] END)[1+n%11],
        (CASE WHEN female THEN ARRAY['Олеговна','Сергеевна','Андреевна','Игоревна','Петровна','Ивановна','Викторовна']
              ELSE ARRAY['Олегович','Сергеевич','Андреевич','Игоревич','Петрович','Иванович','Викторович'] END)[1+n%7],
        hired-8400-n*191%8000,hired FROM mg_staff ORDER BY n;
    INSERT INTO employment(depot_id,employee_id,position_id,starts,order_no,basis,rate,actor)
    SELECT d,e.id,m.post,e.hired,m.badge||'-К','Модель · приём на работу',m.hourly,uid
    FROM mg_staff m JOIN employees e ON e.depot_id=d AND e.personnel_no=m.badge;
    INSERT INTO personnel_events(depot_id,employee_id,actor,action,details,recorded_at)
    SELECT d,employee_id,uid,'hire',jsonb_build_object('order',order_no,'date',starts,'position',position_id,'basis',basis),starts
    FROM employment WHERE depot_id=d ORDER BY starts;
    INSERT INTO agreements(depot_id,employee_id,number,starts,terms,actor)
    SELECT d,id,'Д-'||personnel_no,hired,'Основное место работы · бессрочный договор',uid FROM employees WHERE depot_id=d;
    INSERT INTO annual_entitlements(depot_id,employee_id,year,allotted,carry,basis)
    SELECT d,id,extract(year FROM anchor),24,0,'Модель · годовой отпуск' FROM employees WHERE depot_id=d;

    INSERT INTO drivers(depot_id,name,license_until,employee_id)
    SELECT d,concat_ws(' ',surname,given_name,patronymic),anchor+365+m.n,e.id
    FROM mg_staff m JOIN employees e ON e.depot_id=d AND e.personnel_no=m.badge WHERE m.specialty='driver' ORDER BY m.n;
    INSERT INTO credentials(depot_id,employee_id,kind,title,serial,issuer,issued,expires,mandatory)
    SELECT d,e.id,k.kind,k.title,'МОД-'||k.code||'-'||m.badge,'Модель',anchor-60,
        CASE WHEN k.kind='license' THEN anchor+365+m.n ELSE anchor+15+(m.n*31)%280 END,true
    FROM mg_staff m JOIN employees e ON e.depot_id=d AND e.personnel_no=m.badge
    CROSS JOIN (VALUES('license','Категория D','ВУ'),('medical','Медицинская справка','МС'),
        ('safety','Инструктаж по охране труда','ОТ')) k(kind,title,code)
    WHERE m.specialty='driver' OR k.kind='safety';
    INSERT INTO training_sessions(depot_id,title,kind,provider,starts,ends,capacity)
    VALUES(d,'Безопасность движения','training','Пункт подготовки водителей',anchor+7,anchor+7,24) RETURNING id INTO course;
    INSERT INTO enrollment(depot_id,employee_id,course_id,status,recorded_by)
    SELECT d,employee_id,course,'planned',uid FROM drivers WHERE depot_id=d ORDER BY id LIMIT 20;
    INSERT INTO leave_requests(depot_id,employee_id,kind,starts,ends,reason,status,applicant)
    SELECT d,id,'annual',anchor+14,anchor+27,'По графику отпусков','pending',uid
    FROM employees WHERE depot_id=d ORDER BY id DESC LIMIT 12;
    DROP TABLE mg_posts,mg_staff;
END $$;
