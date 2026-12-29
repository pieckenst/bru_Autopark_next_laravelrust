-- Calendars are mutable. A manifest and the objects it signed never are.
CREATE FUNCTION geo_point_valid(p jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
    IF jsonb_typeof(p) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
    RETURN coalesce(jsonb_array_length(p)=2 AND jsonb_typeof(p->0)='number' AND jsonb_typeof(p->1)='number'
        AND (p->>0)::numeric BETWEEN -180 AND 180 AND (p->>1)::numeric BETWEEN -90 AND 90,false);
EXCEPTION WHEN data_exception THEN RETURN false;
END $$;

CREATE FUNCTION geo_shape_valid(g jsonb, expected text) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE points jsonb := g->'coordinates';
BEGIN
    IF jsonb_typeof(g) IS DISTINCT FROM 'object' OR g->>'type' IS DISTINCT FROM expected
        OR jsonb_typeof(points) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
    IF expected='Point' THEN RETURN geo_point_valid(points); END IF;
    RETURN expected='LineString' AND jsonb_array_length(points) BETWEEN 2 AND 2000
        AND NOT EXISTS(SELECT FROM jsonb_array_elements(points) p WHERE NOT geo_point_valid(p))
        AND EXISTS(SELECT FROM jsonb_array_elements(points) p WHERE p<>points->0);
END $$;

ALTER TABLE route_editions ADD CONSTRAINT geo_route_shape CHECK(geometry IS NULL OR geo_shape_valid(geometry,'LineString') IS TRUE),
    ADD COLUMN duration_min integer CHECK(duration_min>last_offset AND duration_min<=2880);
CREATE OR REPLACE FUNCTION route_fits(lid bigint,day date,duration int) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT coalesce(e.duration_min,e.last_offset+1,1)<=duration FROM route_edition(lid,day) e
$$;

DROP INDEX geo_one_active;
ALTER TABLE geo_sets ADD COLUMN coverage datemultirange NOT NULL DEFAULT '{}';
UPDATE geo_sets SET coverage=datemultirange(daterange(starts,ends,'[]')) WHERE state='active';
ALTER TABLE geo_sets ADD CHECK((state='active')=(NOT isempty(coverage)) AND coverage <@ daterange(starts,ends,'[]')),
    ADD CONSTRAINT geo_no_overlap EXCLUDE USING gist (
        int8range(depot_id,depot_id,'[]') WITH &&,
        int4range(array_position(ARRAY['stops','routes','matrix','schedules','depots','restrictions'],kind),
                  array_position(ARRAY['stops','routes','matrix','schedules','depots','restrictions'],kind),'[]') WITH &&,
        coverage WITH &&) WHERE (state='active');
ALTER TABLE geo_events ADD COLUMN coverage datemultirange;

CREATE FUNCTION geo_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE layer text;
BEGIN
    IF TG_TABLE_NAME='timetable_templates' AND TG_OP='UPDATE' AND (to_jsonb(NEW)-'active')=(to_jsonb(OLD)-'active') THEN
        RETURN NEW;
    END IF;
    IF TG_TABLE_NAME='geo_sets' AND TG_OP='UPDATE' THEN
        IF (to_jsonb(NEW)-ARRAY['state','coverage','validation'])=(to_jsonb(OLD)-ARRAY['state','coverage','validation']) THEN
            RETURN NEW;
        END IF;
    ELSIF TG_TABLE_NAME='geo_members' AND TG_OP='INSERT' THEN
        SELECT kind INTO layer FROM geo_sets WHERE id=NEW.dataset AND state='loaded' FOR UPDATE;
        IF layer IS NOT NULL AND NOT EXISTS(SELECT FROM geo_events WHERE dataset=NEW.dataset) AND EXISTS(
            SELECT FROM geo_objects WHERE id=NEW.object_id AND body->>'id'=NEW.key AND CASE
              WHEN layer='stops' THEN geo_shape_valid(body->'geometry','Point')
              WHEN layer IN ('routes','matrix') THEN geo_shape_valid(body->'geometry','LineString')
              ELSE coalesce(body->'geometry','null'::jsonb)='null'::jsonb END
        ) THEN RETURN NEW; END IF;
    END IF;
    RAISE EXCEPTION 'Изменение состава версии или неверная геометрия' USING ERRCODE='23514';
END $$;
CREATE TRIGGER geo_guard_set BEFORE UPDATE OR DELETE ON geo_sets FOR EACH ROW EXECUTE FUNCTION geo_guard();
CREATE TRIGGER geo_guard_object BEFORE UPDATE OR DELETE ON geo_objects FOR EACH ROW EXECUTE FUNCTION geo_guard();
CREATE TRIGGER geo_guard_member BEFORE INSERT OR UPDATE OR DELETE ON geo_members FOR EACH ROW EXECUTE FUNCTION geo_guard();
CREATE TRIGGER geo_guard_event BEFORE UPDATE OR DELETE ON geo_events FOR EACH ROW EXECUTE FUNCTION geo_guard();
CREATE INDEX geo_event_history ON geo_events(dataset,id);

CREATE OR REPLACE VIEW geo_active AS
 SELECT s.depot_id,s.kind,s.version,lower(w) AS starts,upper(w)-1 AS ends,s.manifest,f.*
 FROM geo_sets s CROSS JOIN LATERAL unnest(s.coverage) w JOIN geo_features f ON f.dataset=s.id WHERE s.state='active';

CREATE OR REPLACE VIEW geo_edges AS
 SELECT f.depot_id,f.kind,f.version,greatest(f.starts,a.starts) AS starts,least(f.ends,a.ends) AS ends,
        f.manifest,f.dataset,f.key,f.object_id,f.body,(a.body->>'stop')::bigint AS origin,(b.body->>'stop')::bigint AS destination
 FROM geo_active f JOIN geo_active a ON a.depot_id=f.depot_id AND a.kind='stops' AND a.key=f.body->>'from'
    AND a.starts<=f.ends AND a.ends>=f.starts
 JOIN geo_active b ON b.dataset=a.dataset AND b.starts=a.starts AND b.key=f.body->>'to'
 WHERE f.kind IN ('matrix','restrictions','depots');

-- Preserve the actual platforms used at first publication even if the layer is archived.
CREATE TABLE geo_bindings(
    dataset bigint PRIMARY KEY REFERENCES geo_sets,
    platforms bigint NOT NULL REFERENCES geo_sets
);
INSERT INTO geo_bindings SELECT g.id,p.id FROM geo_sets g JOIN geo_sets p ON p.depot_id=g.depot_id
    AND p.kind='stops' AND p.state='active' WHERE g.kind IN ('matrix','routes','depots','restrictions') AND g.state='active';
CREATE TRIGGER geo_guard_binding BEFORE UPDATE OR DELETE ON geo_bindings FOR EACH ROW EXECUTE FUNCTION geo_guard();

CREATE FUNCTION geo_path_matches(shape jsonb,positions jsonb[]) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE idx int:=1;
    vertex jsonb;
BEGIN
    IF cardinality(positions)<2 OR positions[1] IS DISTINCT FROM shape->0
        OR positions[cardinality(positions)] IS DISTINCT FROM shape->-1 THEN RETURN false; END IF;
    FOR vertex IN SELECT * FROM jsonb_array_elements(shape) LOOP
        IF positions[idx]=vertex THEN idx:=idx+1; END IF;
    END LOOP;
    RETURN idx>cardinality(positions);
END $$;

CREATE FUNCTION geo_compatible(target bigint,period datemultirange) RETURNS boolean LANGUAGE sql STABLE AS $$
 WITH dep AS (SELECT * FROM geo_sets WHERE id=target),
 networks AS (
    SELECT p.* FROM dep g JOIN geo_sets p ON p.depot_id=g.depot_id AND p.kind='stops' AND p.coverage && period
 ), base AS (
    SELECT coalesce((SELECT platforms FROM geo_bindings WHERE dataset=target),
        (SELECT id FROM networks WHERE coverage @> lower(period))) AS id
 ), refs AS (
    SELECT DISTINCT code FROM geo_features f CROSS JOIN LATERAL jsonb_array_elements_text(
        CASE WHEN (SELECT kind FROM dep)='routes' THEN f.body->'path' ELSE jsonb_build_array(f.body->'from',f.body->'to') END
    ) code WHERE f.dataset=target
 )
 SELECT coalesce((SELECT range_agg(coverage) FROM networks) @> period,false)
    AND NOT EXISTS(SELECT FROM networks n,dep WHERE dep.manifest->>'quality'='verified' AND n.manifest->>'quality'<>'verified')
    AND NOT EXISTS(
        SELECT FROM refs CROSS JOIN networks n CROSS JOIN base
        LEFT JOIN geo_features a ON a.dataset=base.id AND a.key=code
        LEFT JOIN geo_features b ON b.dataset=n.id AND b.key=code
        WHERE a.key IS NULL OR b.key IS NULL OR (a.body->'stop',a.body->'geometry',a.body->'direction')
             IS DISTINCT FROM (b.body->'stop',b.body->'geometry',b.body->'direction')
    )
$$;

CREATE OR REPLACE FUNCTION geo_issues(target bigint) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
    s geo_sets;
    problem text;
    issues jsonb := '[]';
    item jsonb;
    path bigint[];
    from_stop bigint;
    to_stop bigint;
    seen text[] := '{}';
    pair text;
    start_id bigint;
    step jsonb;
    offset_min int;
    distance_m int;
BEGIN
    SELECT * INTO STRICT s FROM geo_sets WHERE id=target;
    IF NOT EXISTS(SELECT FROM geo_members WHERE dataset=target) THEN
        RETURN '[{"id":"—","problem":"Нет объектов"}]'::jsonb;
    END IF;
    IF s.kind IN ('routes','matrix','depots','restrictions') AND NOT geo_compatible(target,datemultirange(daterange(s.starts,s.ends,'[]'))) THEN
        RETURN '[{"id":"—","problem":"Проверь непрерывность периода, качество и привязку платформ"}]'::jsonb;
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
                pair := item->>'yard';
                IF NOT EXISTS(SELECT FROM stops WHERE id=pair::bigint AND depot_id=s.depot_id) THEN
                    problem := 'Нет точки депо в парке';
                END IF;
            ELSIF s.kind='restrictions' AND coalesce(length(btrim(item->>'reason')),0)=0 THEN
                problem := 'Укажи основание запрета проезда';
            END IF;
        ELSIF s.kind='routes' THEN
            pair := item->>'line';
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
        IF pair=ANY(seen) THEN problem := 'Повтор объекта или направленной пары'; END IF;
        seen := array_append(seen,pair);
      EXCEPTION WHEN data_exception THEN problem := 'Неверный тип или диапазон реквизита'; END;
      IF problem IS NOT NULL THEN
          issues := issues || jsonb_build_array(jsonb_build_object('id',item->>'id','problem',problem));
      END IF;
    END LOOP;
    RETURN issues;
END $$;

CREATE OR REPLACE FUNCTION timetable_candidates(did bigint, first_day date, last_day date, only_line bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
WITH candidates AS (
    SELECT t.id AS template_id,t.line_id,t.label,t.start_min,t.end_min,t.demand,t.fare,
        days.day::date AS day,
        count(*) OVER(PARTITION BY days.day,t.label) AS label_count
    FROM timetable_templates t
    CROSS JOIN generate_series(first_day::timestamp,last_day::timestamp,interval '1 day') days(day)
    LEFT JOIN timetable_exceptions e ON e.template_id=t.id AND e.service_date=days.day::date
    WHERE t.depot_id=did AND t.active
        AND (t.geo_set IS NULL OR EXISTS(SELECT FROM geo_sets g WHERE g.id=t.geo_set AND g.coverage @> days.day::date)) AND first_day<=last_day AND last_day-first_day<=30
        AND days.day::date>=t.first_date AND (t.last_date IS NULL OR days.day::date<=t.last_date)
        AND coalesce(e.included,(t.weekdays & (1 << (extract(isodow FROM days.day)::int-1)))<>0)
), checked AS (
    SELECT c.*,s.id AS shift_id,
        CASE
            WHEN c.label_count>1 THEN 'Повторяющееся обозначение в шаблонах'
            WHEN source.id IS NOT NULL AND source.label<>c.label THEN 'Рейс ранее создан из этого шаблона с другим обозначением'
            WHEN existing.id IS NOT NULL AND existing.timetable_template_id IS NOT NULL
                AND existing.timetable_template_id<>c.template_id THEN 'Рейс создан из другого шаблона'
            WHEN existing.id IS NOT NULL AND
                (existing.line_id,existing.start_min,existing.end_min,existing.demand,existing.fare)
                IS DISTINCT FROM (c.line_id,c.start_min,c.end_min,c.demand,c.fare)
                THEN 'Существующий рейс отличается от шаблона'
        END AS conflict,
        existing.id AS trip_id
    FROM candidates c
    LEFT JOIN shifts s ON s.depot_id=did AND s.service_date=c.day
    LEFT JOIN trips existing ON existing.shift_id=s.id AND existing.label=c.label
    LEFT JOIN trips source ON source.shift_id=s.id AND source.timetable_template_id=c.template_id
    WHERE only_line IS NULL OR c.line_id=only_line
    ORDER BY c.day,c.start_min,c.template_id LIMIT 5001
), rows AS (
    SELECT day,template_id,line_id,label,start_min,end_min,demand,fare,trip_id,shift_id,conflict,
        CASE WHEN conflict IS NOT NULL THEN 'conflict' WHEN trip_id IS NOT NULL THEN 'existing' ELSE 'new' END AS status
    FROM checked
)
SELECT jsonb_build_object(
    'rows',coalesce(jsonb_agg(to_jsonb(rows) ORDER BY day,start_min,template_id),'[]'),
    'new',count(*) FILTER(WHERE status='new'),
    'existing',count(*) FILTER(WHERE status='existing'),
    'conflicts',count(*) FILTER(WHERE status='conflict'),
    'new_shifts',count(DISTINCT day) FILTER(WHERE status='new' AND shift_id IS NULL))
FROM rows;
$$;
CREATE OR REPLACE FUNCTION timetable_preview(did bigint, first_day date, last_day date, only_line bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 WITH preview AS (SELECT timetable_candidates(did,first_day,last_day,only_line) AS body),
 checked AS (
    SELECT ord,CASE WHEN r->>'status'='new' AND NOT route_fits((r->>'line_id')::bigint,(r->>'day')::date,
        (r->>'end_min')::int-(r->>'start_min')::int)
        THEN r || jsonb_build_object('status','conflict','conflict','Недостаточная продолжительность рейса для трассы')
        ELSE r END AS item FROM preview,jsonb_array_elements(body->'rows') WITH ORDINALITY p(r,ord)
 )
 SELECT jsonb_build_object('rows',coalesce(jsonb_agg(item ORDER BY ord),'[]'),
    'new',count(*) FILTER(WHERE item->>'status'='new'),
    'existing',count(*) FILTER(WHERE item->>'status'='existing'),
    'conflicts',count(*) FILTER(WHERE item->>'status'='conflict'),
    'new_shifts',count(DISTINCT item->>'day') FILTER(WHERE item->>'status'='new' AND item->>'shift_id' IS NULL))
 FROM checked
$$;

CREATE OR REPLACE FUNCTION route_edition(lid bigint,day date) RETURNS route_editions LANGUAGE sql STABLE AS $$
 SELECT e FROM route_editions e LEFT JOIN geo_sets g ON g.id=e.geo_set
 WHERE e.line_id=lid AND day BETWEEN e.starts AND e.ends AND (g.id IS NULL OR g.coverage @> day)
 ORDER BY e.detour DESC,e.geo_set NULLS LAST LIMIT 1
$$;

CREATE OR REPLACE FUNCTION freeze_route() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 SELECT (route_edition(NEW.line_id,s.service_date)).id INTO NEW.edition_id FROM shifts s WHERE s.id=NEW.shift_id;
 NEW.geo_sources := ARRAY(
   SELECT geo_set FROM route_editions WHERE id=NEW.edition_id AND geo_set IS NOT NULL
   UNION SELECT geo_set FROM timetable_templates WHERE id=NEW.timetable_template_id AND geo_set IS NOT NULL
   UNION SELECT g.id FROM geo_sets g JOIN shifts s ON s.depot_id=g.depot_id
     WHERE s.id=NEW.shift_id AND g.kind='stops' AND g.coverage @> s.service_date
       AND EXISTS(SELECT FROM route_editions e WHERE e.id=NEW.edition_id AND e.geo_set IS NOT NULL)
   ORDER BY 1
 );
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION geo_sources(sid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 WITH source_ids AS (
   SELECT unnest(t.geo_sources) AS id FROM trips t WHERE t.shift_id=sid
   UNION
   SELECT g.id FROM shifts s JOIN geo_sets g ON s.depot_id=g.depot_id
    WHERE s.id=sid AND g.coverage @> s.service_date
    AND (g.kind IN ('stops','matrix','restrictions') OR (g.kind='depots' AND s.yard IS NOT NULL))
   UNION
   SELECT (a.inbound->>'dataset')::bigint FROM active_plans p JOIN assignments a ON a.plan_id=p.id
    JOIN trip_events e ON e.trip_id=a.trip_id AND e.kind='depart' WHERE p.shift_id=sid
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',kind,'version',version,'checksum',checksum)
    ORDER BY kind,id),'[]') FROM geo_sets WHERE id IN (SELECT id FROM source_ids)
$$;

CREATE OR REPLACE FUNCTION geo_catalog(d bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',g.id,'manifest',g.manifest,'state',g.state,'checksum',g.checksum,
   'periods',ARRAY(SELECT jsonb_build_object('starts',lower(w),'ends',upper(w)-1) FROM unnest(g.coverage) w),
   'count',(SELECT count(*) FROM geo_members WHERE dataset=g.id),'validation',g.validation,
   'history',ARRAY(SELECT jsonb_build_object('state',state,'at',occurred_at,'actor',actor,'coverage',coverage::text)
      FROM geo_events WHERE dataset=g.id ORDER BY id)) ORDER BY g.id DESC),'[]')
 FROM geo_sets g WHERE g.depot_id=d
$$;

CREATE OR REPLACE FUNCTION network_register(did bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT original_network_register(did) || jsonb_build_object('editions',ARRAY(
    SELECT to_jsonb(e)||jsonb_build_object('geometry',coalesce(e.geometry,o.body->'geometry'),'state',g.state,'periods',ARRAY(SELECT jsonb_build_object('starts',lower(w),'ends',upper(w)-1) FROM unnest(g.coverage) w))
    FROM route_editions e LEFT JOIN geo_objects o ON o.id=e.geo_object LEFT JOIN geo_sets g ON g.id=e.geo_set
    WHERE e.depot_id=did ORDER BY e.starts DESC,e.id DESC))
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
    IF s.kind IN ('routes','schedules') AND EXISTS(
        SELECT FROM geo_sets r JOIN geo_sets t ON t.depot_id=r.depot_id AND t.kind='schedules' AND t.coverage && r.coverage
        JOIN geo_features route ON route.dataset=r.id
        JOIN geo_features slot ON slot.dataset=t.id AND slot.body->'line'=route.body->'line'
        WHERE r.depot_id=s.depot_id AND r.kind='routes' AND target IN (r.id,t.id)
        AND (route.body->>'duration_min')::int>(slot.body->>'end')::int-(slot.body->>'start')::int
        AND EXISTS(SELECT FROM unnest(t.coverage*r.coverage) w
            CROSS JOIN generate_series(0,least(6,upper(w)-lower(w)-1)) n
            WHERE (slot.body->>'weekdays')::int & (1 << (extract(isodow FROM lower(w)+n)::int-1)) <> 0)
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
    RETURN true;
-- PostgreSQL rolls back this block before returning false. Other errors propagate.
EXCEPTION WHEN SQLSTATE 'P4001' THEN RETURN false;
END $$;

CREATE FUNCTION geo_retire(target bigint,uid bigint) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE s geo_sets;
BEGIN
    PERFORM 1 FROM depots WHERE id=(SELECT depot_id FROM geo_sets WHERE id=target) FOR UPDATE;
    SELECT * INTO STRICT s FROM geo_sets WHERE id=target FOR UPDATE;
    IF s.state<>'active' OR (s.kind='stops' AND EXISTS(SELECT FROM geo_sets g WHERE
        g.depot_id=s.depot_id AND g.coverage && s.coverage AND g.kind IN ('routes','matrix','depots','restrictions')))
    THEN RETURN false; END IF;
    UPDATE timetable_templates SET active=false WHERE geo_set=target;
    UPDATE geo_sets SET state='archived',coverage='{}' WHERE id=target;
    INSERT INTO geo_events(dataset,actor,state,coverage) VALUES(target,uid,'archived','{}');
    RETURN true;
END $$;

CREATE TRIGGER geo_guard_edition BEFORE UPDATE OR DELETE ON route_editions FOR EACH ROW
    WHEN (OLD.geo_set IS NOT NULL) EXECUTE FUNCTION geo_guard();
CREATE TRIGGER geo_guard_template BEFORE UPDATE OR DELETE ON timetable_templates FOR EACH ROW
    WHEN (OLD.geo_set IS NOT NULL) EXECUTE FUNCTION geo_guard();

CREATE OR REPLACE FUNCTION timetable_register(did bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT to_jsonb(ARRAY(
        SELECT to_jsonb(t)||jsonb_build_object('periods',ARRAY(
            SELECT jsonb_build_object('starts',lower(w),'ends',upper(w)-1)
            FROM geo_sets g CROSS JOIN LATERAL unnest(g.coverage) w WHERE g.id=t.geo_set),
            'exceptions',ARRAY(
            SELECT jsonb_build_object('date',e.service_date,'included',e.included)
            FROM timetable_exceptions e WHERE e.template_id=t.id ORDER BY e.service_date))
        FROM timetable_templates t WHERE t.depot_id=did
        ORDER BY t.active DESC,t.line_id,t.start_min,t.id
    ));
$$;
