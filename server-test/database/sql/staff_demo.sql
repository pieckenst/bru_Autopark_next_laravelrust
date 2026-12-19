-- Synthetic personnel records for the initial dataset. Never run on migrate.
DO $$
DECLARE
    d bigint; admin_id bigint; work_day date; sector bigint; post_id bigint; eid bigint; course bigint;
    item record;
BEGIN
    BEGIN
        SELECT id INTO STRICT d FROM depots WHERE demo FOR UPDATE;
    EXCEPTION
        WHEN no_data_found THEN RAISE EXCEPTION 'Парк с начальным набором записей не найден. Выполни fleet:initial.';
        WHEN too_many_rows THEN RAISE EXCEPTION 'Найдено несколько парков с начальным набором записей. Уточни конфигурацию.';
    END;
    IF EXISTS (SELECT 1 FROM security_events WHERE depot_id=d AND action='staff_demo') THEN RETURN; END IF;
    SELECT user_id INTO admin_id FROM live_access WHERE depot_id=d AND role='admin' ORDER BY user_id LIMIT 1;
    IF admin_id IS NULL THEN RAISE EXCEPTION 'В парке нет действующей учётной записи администратора'; END IF;
    SELECT max(service_date) INTO work_day FROM shifts WHERE depot_id=d;
    IF work_day IS NULL THEN RAISE EXCEPTION 'В парке нет смены. Создай смену перед заполнением кадрового реестра.'; END IF;

    INSERT INTO departments(depot_id,name,code) VALUES(d,'Управление перевозками','EDU') RETURNING id INTO sector;
    INSERT INTO departments(depot_id,name,code,parent_id) VALUES
      (d,'Автоколонна №2','EDU-2',sector),(d,'Отдел кадров','EDU-HR',sector),
      (d,'Планово-экономический отдел','EDU-FIN',sector),(d,'Ремонтный участок','EDU-M',sector);
    INSERT INTO training_sessions(depot_id,title,kind,provider,starts,ends,capacity)
        VALUES(d,'Охрана труда','safety','Центр профессиональной подготовки',work_day+7,work_day+7,4) RETURNING id INTO course;

    FOR item IN SELECT * FROM (VALUES
       ('У-201','Волков','Сергей','Игоревич','EDU-2','Водитель резерва','driver',1250,4),
       ('У-202','Гордеева','Елена','Викторовна','EDU-2','Водитель резерва','driver',1250,4),
       ('У-203','Кравцов','Павел','Андреевич','EDU-2','Водитель резерва','driver',1250,4),
       ('У-301','Дроздов','Антон','Олегович','EDU-M','Механик участка','mechanic',1370,3),
       ('У-302','Семенович','Роман','Юрьевич','EDU-M','Механик участка','mechanic',1370,3),
       ('У-303','Руденко','Наталья','Петровна','EDU-M','Кладовщик','stock',1010,1),
       ('У-401','Ковалёва','Екатерина','Алексеевна','EDU-HR','Инспектор по кадрам','office',1200,1),
       ('У-501','Якубович','Светлана','Ильинична','EDU-FIN','Экономист','office',1410,2),
       ('У-502','Антонова','Вера','Ивановна','EDU-FIN','Кассир','cashier',985,2),
       ('У-601','Беляев','Денис','Антонович','EDU','Диспетчер','dispatcher',1300,2)
    ) AS sample(no,surname,given,patronymic,unit,job,specialty,rate,slots) LOOP
        SELECT id INTO sector FROM departments WHERE depot_id=d AND code=item.unit;
        INSERT INTO positions(depot_id,department_id,title,specialty,slots,hourly)
          VALUES(d,sector,item.job,item.specialty,item.slots,item.rate) ON CONFLICT DO NOTHING;
        SELECT id INTO post_id FROM positions WHERE department_id=sector AND title=item.job;
        INSERT INTO employees(depot_id,personnel_no,surname,given_name,patronymic,hired)
          VALUES(d,item.no,item.surname,item.given,item.patronymic,work_day-180) RETURNING id INTO eid;
        INSERT INTO employment(depot_id,employee_id,position_id,starts,order_no,basis,rate,actor)
          VALUES(d,eid,post_id,work_day-180,item.no||'-к','Трудовой договор',item.rate,admin_id);
        INSERT INTO personnel_events(depot_id,employee_id,actor,action,details)
          VALUES(d,eid,admin_id,'hire',jsonb_build_object('order',item.no||'-к','basis','Трудовой договор','date',work_day-180,'position',post_id));
        INSERT INTO agreements(depot_id,employee_id,number,starts,ends,terms,actor)
          VALUES(d,eid,'Д-'||item.no,work_day-180,work_day+185,'Основное место работы',admin_id);
        INSERT INTO annual_entitlements(depot_id,employee_id,year,allotted,carry,basis)
          VALUES(d,eid,extract(year FROM work_day),24,2,'Начальный остаток');
        IF item.specialty='driver' THEN
            INSERT INTO drivers(depot_id,employee_id,name,license_until)
              VALUES(d,eid,concat_ws(' ',item.surname,item.given,item.patronymic),work_day+365);
            INSERT INTO qualification_rules(depot_id,position_id,kind,title)
              VALUES(d,post_id,'medical','Медицинская справка') ON CONFLICT DO NOTHING;
            INSERT INTO credentials(depot_id,employee_id,kind,title,serial,issuer,issued,expires,mandatory)
              VALUES(d,eid,'license','Категория D','ВУ-'||item.no,'Не указан',work_day-180,work_day+365,true),
              (d,eid,'medical','Медицинская справка','МС-'||item.no,'Не указан',work_day-180,
                work_day+CASE item.no WHEN 'У-203' THEN -1 WHEN 'У-202' THEN 14 ELSE 90 END,false);
        END IF;
        IF item.specialty='mechanic' THEN
            INSERT INTO enrollment(depot_id,employee_id,course_id) VALUES(d,eid,course);
        END IF;
        IF item.no='У-202' THEN
            INSERT INTO leave_requests(depot_id,employee_id,kind,starts,ends,reason,applicant)
              VALUES(d,eid,'annual',work_day+10,work_day+15,'По графику отпусков',admin_id);
        END IF;
        INSERT INTO duties(depot_id,employee_id,starts,ends,pause,kind,created_by)
          VALUES(d,eid,work_day+time '06:00',work_day+time '15:00',60,
            CASE WHEN item.specialty='driver' THEN 'standby' ELSE 'regular' END,admin_id);
        IF item.specialty IN ('office','stock') THEN
           INSERT INTO work_time(depot_id,employee_id,work_date,start_min,end_min,pause,kind,rate,actor)
             VALUES(d,eid,work_day,360,900,60,'regular',item.rate,admin_id);
        END IF;
    END LOOP;
    INSERT INTO security_events(depot_id,actor,action,details)
       VALUES(d,admin_id,'staff_demo',jsonb_build_object('source','fleet:people','count',10));
    UPDATE depots SET revision=revision+1 WHERE id=d;
END $$;
