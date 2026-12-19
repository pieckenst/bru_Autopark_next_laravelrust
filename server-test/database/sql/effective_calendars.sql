-- Count recurring days in each continuous interval. An explicit exception overrides the mask.
CREATE FUNCTION template_runs(t timetable_templates, days daterange, mask int) RETURNS boolean
LANGUAGE sql STABLE AS $$
 WITH periods AS (
    SELECT w * days * daterange(t.first_date,t.last_date,'[]') AS span
    FROM unnest(CASE WHEN t.geo_set IS NULL THEN datemultirange(days)
           ELSE (SELECT coverage FROM geo_sets WHERE id=t.geo_set) END) w
 )
 SELECT t.active AND EXISTS(
    SELECT FROM periods WHERE NOT isempty(span) AND (
        EXISTS(SELECT FROM timetable_exceptions x WHERE x.template_id=t.id AND x.included
            AND span @> x.service_date AND mask & (1 << (extract(isodow FROM x.service_date)::int-1)) <> 0)
        OR EXISTS(
            SELECT FROM generate_series(0,6) offsets(n)
            CROSS JOIN LATERAL (SELECT lower(span)+n AS day,extract(isodow FROM lower(span)+n)::int AS dow) slot
            WHERE (t.weekdays & mask & (1 << (dow-1)))<>0 AND span @> day
            AND (upper_inf(span) OR (upper(span)-1-day)/7 >= (
                SELECT count(*) FROM timetable_exceptions x WHERE x.template_id=t.id AND NOT x.included
                AND span @> x.service_date AND extract(isodow FROM x.service_date)=dow))
        )
    )
 )
$$;

-- Evaluate the actual winner once per interval between route boundaries.
CREATE FUNCTION geo_slots_fit(park bigint, target bigint, days daterange, layer text)
RETURNS boolean LANGUAGE sql STABLE AS $$
 WITH slots AS MATERIALIZED (
    SELECT t AS template,t.line_id,t.end_min-t.start_min AS duration
    FROM timetable_templates t LEFT JOIN geo_sets g ON g.id=t.geo_set
    WHERE t.depot_id=park AND t.active AND daterange(t.first_date,t.last_date,'[]') && days
      AND (CASE WHEN layer='schedules' THEN t.geo_set=target ELSE g.id IS NULL OR g.coverage && days END)
 ), boundaries AS (
    SELECT line_id,lower(days) AS day FROM slots
    UNION
    SELECT e.line_id,cut FROM route_editions e LEFT JOIN geo_sets g ON g.id=e.geo_set
    CROSS JOIN LATERAL unnest(CASE WHEN g.id IS NULL THEN datemultirange(daterange(e.starts,e.ends,'[]'))
                              ELSE g.coverage END) w
    CROSS JOIN LATERAL (VALUES (lower(w)),(upper(w))) b(cut)
    WHERE e.depot_id=park AND days @> cut
 ), periods AS (
    SELECT line_id, day, daterange(day,lead(day,1,upper(days)) OVER(PARTITION BY line_id ORDER BY day)) span
    FROM boundaries
 ), limits AS MATERIALIZED (
    SELECT p.*,coalesce(e.duration_min,e.last_offset+1,1) AS minimum
    FROM periods p CROSS JOIN LATERAL route_edition(p.line_id,p.day) e
 )
 SELECT NOT EXISTS(SELECT FROM slots t JOIN limits p USING(line_id)
    WHERE t.duration<p.minimum AND template_runs(t.template,p.span,127))
$$;

CREATE FUNCTION geo_feature_checks(target bigint) RETURNS TABLE(feature_code text, normalized text, issue text) LANGUAGE plpgsql STABLE AS $$
DECLARE
    s geo_sets;
    problem text;
    item jsonb;
    path bigint[];
    from_stop bigint;
    to_stop bigint;
    pair text;
    start_id bigint;
    step jsonb;
    offset_min int;
    distance_m int;
BEGIN
    SELECT * INTO STRICT s FROM geo_sets WHERE id=target;
    IF NOT EXISTS(SELECT FROM geo_members WHERE dataset=target) THEN
        RETURN QUERY SELECT '—'::text,NULL::text,'Нет объектов'::text; RETURN;
    END IF;
    IF s.kind IN ('routes','matrix','depots','restrictions') AND NOT geo_compatible(target,datemultirange(daterange(s.starts,s.ends,'[]'))) THEN
        RETURN QUERY SELECT '—'::text,NULL::text,'Проверь непрерывность периода, качество и привязку платформ'::text; RETURN;
    END IF;
    FOR item IN SELECT body FROM geo_features WHERE dataset=s.id ORDER BY key LOOP
      problem := NULL;
      pair := NULL;
      BEGIN
        IF s.kind='stops' THEN
            IF NOT EXISTS(SELECT FROM stops WHERE id=(item->>'stop')::bigint AND depot_id=s.depot_id)
               OR coalesce(length(btrim(item->>'direction')),0)=0 THEN
                problem := 'Нужны остановка парка и направление платформы';
            ELSIF EXISTS(SELECT FROM geo_sets old JOIN geo_features f ON f.dataset=old.id
                WHERE old.depot_id=s.depot_id AND old.kind='stops' AND old.state IN ('active','archived')
                AND f.key=item->>'id' AND f.body->'stop' IS DISTINCT FROM item->'stop') THEN
                problem := 'Изменена привязка постоянного кода платформы';
            END IF;
        ELSIF s.kind IN ('matrix','restrictions','depots') THEN
            SELECT (a.body->>'stop')::bigint,(b.body->>'stop')::bigint INTO from_stop,to_stop
            FROM geo_active a JOIN geo_active b ON b.dataset=a.dataset
            WHERE a.depot_id=s.depot_id AND a.kind='stops' AND a.starts<=s.starts AND a.ends>=s.starts AND b.starts=a.starts
              AND a.key=item->>'from' AND b.key=item->>'to';
            IF from_stop IS NULL OR to_stop IS NULL OR from_stop=to_stop THEN
                problem := 'Нужны разные точки действующей остановочной сети на весь период';
            END IF;
            pair := from_stop||':'||to_stop;
            IF s.kind='matrix' AND NOT coalesce((item->>'meters')::int BETWEEN 1 AND 1000000
                AND (item->>'seconds')::int BETWEEN 1 AND 172800 AND item->>'time_basis' IN ('model','gps'),false) THEN
                problem := 'Проверь метры, секунды и происхождение времени';
            ELSIF s.kind='depots' THEN
                pair := (item->>'yard')::bigint::text;
                IF NOT EXISTS(SELECT FROM stops WHERE id=pair::bigint AND depot_id=s.depot_id) THEN
                    problem := 'Нет точки депо в парке';
                END IF;
            ELSIF s.kind='restrictions' AND coalesce(length(btrim(item->>'reason')),0)=0 THEN
                problem := 'Укажи основание запрета проезда';
            END IF;
        ELSIF s.kind='routes' THEN
            pair := (item->>'line')::bigint::text;
            SELECT array_agg(stop_id ORDER BY ordinal) INTO path FROM line_stops
            WHERE depot_id=s.depot_id AND line_id=pair::bigint;
            IF path IS NULL OR path IS DISTINCT FROM ARRAY(
                SELECT (p.body->>'stop')::bigint FROM jsonb_array_elements_text(item->'path') WITH ORDINALITY a(code,n)
                LEFT JOIN geo_active p ON p.depot_id=s.depot_id AND p.kind='stops' AND p.key=a.code
                AND p.starts<=s.starts AND p.ends>=s.starts ORDER BY a.n
            ) THEN
                problem := 'Нарушена последовательность обязательных платформ направления';
            ELSIF NOT coalesce((item->>'meters')::int BETWEEN 1 AND 1000000
                AND jsonb_array_length(item->'points')=cardinality(path)-2,false) THEN
                problem := 'Проверь длину и промежуточные остановки';
            ELSE
                offset_min := 0;
                distance_m := 0;
                start_id := 2;
                FOR step IN SELECT * FROM jsonb_array_elements(item->'points') LOOP
                    IF NOT coalesce((step->>'stop')::bigint=path[start_id] AND (step->>'arrival')::int>offset_min
                        AND (step->>'departure')::int BETWEEN (step->>'arrival')::int AND 2879
                        AND (step->>'meters')::int BETWEEN distance_m+1 AND (item->>'meters')::int-1,false) THEN
                        problem := 'Проверь время и накопленное расстояние по остановкам';
                    END IF;
                    offset_min := (step->>'departure')::int;
                    distance_m := (step->>'meters')::int;
                    start_id := start_id+1;
                END LOOP;
                IF NOT coalesce(jsonb_typeof(item->'duration_min')='number' AND (item->>'duration_min')::int BETWEEN offset_min+1 AND 2880,false) THEN
                    problem := 'Нужна полная продолжительность до прибытия на конечную';
                END IF;
            END IF;
        ELSE
            pair := item->>'label';
            IF NOT EXISTS(SELECT FROM lines WHERE id=(item->>'line')::bigint AND depot_id=s.depot_id)
                OR NOT coalesce(length(btrim(pair))>0 AND octet_length(pair)<=500
                    AND (item->>'start')::int BETWEEN 0 AND 2879
                    AND (item->>'end')::int BETWEEN (item->>'start')::int+1 AND 2880
                    AND (item->>'weekdays')::int BETWEEN 1 AND 127
                    AND (item->>'demand')::int BETWEEN 1 AND 1000000
                    AND (item->>'fare')::int BETWEEN 1 AND 1000000,false) THEN
                problem := 'Проверь направление, обозначение, дни недели, время, спрос и тариф';
            END IF;
        END IF;
        IF problem IS NULL AND s.kind IN ('routes','matrix') AND NOT geo_path_matches(item->'geometry'->'coordinates',ARRAY(
            SELECT p.body->'geometry'->'coordinates'
            FROM jsonb_array_elements_text(CASE WHEN s.kind='routes' THEN item->'path'
                ELSE jsonb_build_array(item->'from',item->'to') END) WITH ORDINALITY a(code,n)
            LEFT JOIN geo_active p ON p.depot_id=s.depot_id AND p.kind='stops' AND p.key=a.code
                AND s.starts BETWEEN p.starts AND p.ends ORDER BY a.n
        )) THEN problem:='Проверь начало, порядок платформ и конец трассы'; END IF;


      EXCEPTION WHEN data_exception THEN problem := 'Неверный тип или диапазон реквизита'; END;
      feature_code := item->>'id';
      normalized := pair;
      issue := problem;
      RETURN NEXT;
    END LOOP;
END $$;

CREATE OR REPLACE FUNCTION geo_issues(target bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 WITH ranked AS (
    SELECT feature_code AS code,CASE WHEN normalized IS NOT NULL AND row_number() OVER(PARTITION BY normalized ORDER BY feature_code)>1
          THEN 'Повтор объекта или направленной пары' ELSE issue END AS problem
    FROM geo_feature_checks(target)
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',code,'problem',problem) ORDER BY code),'[]')
 FROM ranked WHERE problem IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION geo_publish(target bigint,uid bigint) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
    s geo_sets;
    old geo_sets;
    window_days datemultirange;
BEGIN
    -- All six layers share one park lock. Re-read state after waiting for another publisher.
    PERFORM 1 FROM depots WHERE id=(SELECT depot_id FROM geo_sets WHERE id=target) FOR UPDATE;
    SELECT * INTO STRICT s FROM geo_sets WHERE id=target FOR UPDATE;
    IF s.state NOT IN ('checked','approved','archived') OR geo_issues(target)<>'[]'::jsonb THEN RETURN false; END IF;
    window_days := datemultirange(daterange(s.starts,s.ends,'[]'));
    IF s.kind IN ('matrix','routes','depots','restrictions') THEN
        INSERT INTO geo_bindings SELECT target,id FROM geo_sets WHERE depot_id=s.depot_id AND kind='stops' AND coverage @> s.starts
            ON CONFLICT DO NOTHING;
    END IF;
    FOR old IN SELECT * FROM geo_sets WHERE depot_id=s.depot_id AND kind=s.kind AND coverage && window_days FOR UPDATE LOOP
        UPDATE geo_sets SET coverage=coverage-window_days,
            state=CASE WHEN isempty(coverage-window_days) THEN 'archived' ELSE 'active' END WHERE id=old.id;
        INSERT INTO geo_events(dataset,actor,state,coverage) SELECT id,uid,state,coverage FROM geo_sets WHERE id=old.id;
        IF s.kind='schedules' THEN
            UPDATE timetable_templates SET active=false WHERE geo_set=old.id AND old.coverage <@ window_days;
        END IF;
    END LOOP;
    IF s.state='checked' THEN INSERT INTO geo_events(dataset,actor,state) VALUES(target,uid,'approved'); END IF;
    UPDATE geo_sets SET state='active',coverage=window_days WHERE id=target;
    IF s.kind='stops' AND EXISTS(
        SELECT FROM geo_sets g WHERE g.depot_id=s.depot_id AND g.coverage && window_days
        AND g.kind IN ('routes','matrix','depots','restrictions') AND NOT geo_compatible(g.id,g.coverage)
    ) THEN RAISE SQLSTATE 'P4001'; END IF;
    INSERT INTO geo_events(dataset,actor,state,coverage) VALUES(target,uid,'active',window_days);
    IF s.kind='routes' THEN
        INSERT INTO route_editions(depot_id,line_id,actor,starts,ends,detour,reason,meters,points,last_offset,duration_min,provenance,geo_object,geo_set)
        SELECT s.depot_id,(body->>'line')::bigint,uid,s.starts,s.ends,false,s.version,
            (body->>'meters')::int,body->'points',coalesce((body->'points'->-1->>'departure')::int,0),(body->>'duration_min')::int,
            jsonb_build_object('source',s.manifest->'source','quality',s.manifest->'quality','retrieved',s.manifest->'retrieved'),
            object_id,s.id FROM geo_features WHERE dataset=s.id ON CONFLICT(geo_set,line_id) DO NOTHING;
    ELSIF s.kind='schedules' THEN
        INSERT INTO timetable_templates(depot_id,line_id,label,start_min,end_min,demand,fare,first_date,last_date,weekdays,geo_set)
        SELECT s.depot_id,(body->>'line')::bigint,body->>'label',(body->>'start')::int,(body->>'end')::int,
            (body->>'demand')::int,(body->>'fare')::int,s.starts,s.ends,(body->>'weekdays')::int,s.id
        FROM geo_features WHERE dataset=s.id ON CONFLICT(geo_set,label) DO UPDATE SET active=true;
    END IF;
    IF s.kind IN ('routes','schedules') AND NOT geo_slots_fit(s.depot_id,target,daterange(s.starts,s.ends,'[]'),s.kind)
    THEN RAISE SQLSTATE 'P4001'; END IF;
    RETURN true;
-- PostgreSQL rolls back this block before returning false. Other errors propagate.
EXCEPTION WHEN SQLSTATE 'P4001' THEN RETURN false;
END $$;
