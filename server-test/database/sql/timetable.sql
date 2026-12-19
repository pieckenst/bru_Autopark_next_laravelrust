CREATE TABLE timetable_templates (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL REFERENCES depots,
    line_id bigint NOT NULL, label text NOT NULL CHECK(length(btrim(label))>0 AND octet_length(label)<=500),
    start_min integer NOT NULL, end_min integer NOT NULL,
    demand integer NOT NULL CHECK(demand BETWEEN 1 AND 1000000),
    fare bigint NOT NULL CHECK(fare BETWEEN 1 AND 1000000),
    first_date date NOT NULL, last_date date, weekdays integer NOT NULL CHECK(weekdays BETWEEN 1 AND 127),
    active boolean NOT NULL DEFAULT true,
    CHECK(start_min>=0 AND start_min<end_min AND end_min<=2880),
    CHECK(last_date IS NULL OR last_date>=first_date),
    UNIQUE(depot_id,id),
    FOREIGN KEY(depot_id,line_id) REFERENCES lines(depot_id,id)
);
CREATE INDEX timetable_active ON timetable_templates(depot_id,first_date) WHERE active;

-- Each exception overrides the weekday pattern within the template's validity period.
CREATE TABLE timetable_exceptions (
    depot_id bigint NOT NULL, template_id bigint NOT NULL, service_date date NOT NULL,
    included boolean NOT NULL,
    PRIMARY KEY(template_id,service_date),
    FOREIGN KEY(depot_id,template_id) REFERENCES timetable_templates(depot_id,id)
);
CREATE TABLE timetable_runs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL, source_shift bigint NOT NULL, actor bigint NOT NULL REFERENCES users,
    first_date date NOT NULL, last_date date NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    CHECK(last_date-first_date BETWEEN 0 AND 30),
    UNIQUE(depot_id,id),
    FOREIGN KEY(depot_id,source_shift) REFERENCES shifts(depot_id,id)
);
ALTER TABLE trips ADD COLUMN timetable_template_id bigint, ADD COLUMN timetable_run_id bigint,
    ADD FOREIGN KEY(depot_id,timetable_template_id) REFERENCES timetable_templates(depot_id,id),
    ADD FOREIGN KEY(depot_id,timetable_run_id) REFERENCES timetable_runs(depot_id,id),
    ADD CHECK((timetable_template_id IS NULL)=(timetable_run_id IS NULL));
CREATE UNIQUE INDEX one_generated_trip ON trips(shift_id,timetable_template_id) WHERE timetable_template_id IS NOT NULL;

CREATE FUNCTION timetable_register(did bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT to_jsonb(ARRAY(
        SELECT to_jsonb(t)||jsonb_build_object('exceptions',ARRAY(
            SELECT jsonb_build_object('date',e.service_date,'included',e.included)
            FROM timetable_exceptions e WHERE e.template_id=t.id ORDER BY e.service_date))
        FROM timetable_templates t WHERE t.depot_id=did
        ORDER BY t.active DESC,t.line_id,t.start_min,t.id
    ));
$$;

-- The preview and the transactional application use precisely the same candidate set.
CREATE FUNCTION timetable_preview(did bigint, first_day date, last_day date, only_line bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
WITH candidates AS (
    SELECT t.id AS template_id,t.line_id,t.label,t.start_min,t.end_min,t.demand,t.fare,
        days.day::date AS day,
        count(*) OVER(PARTITION BY days.day,t.label) AS label_count
    FROM timetable_templates t
    CROSS JOIN generate_series(first_day::timestamp,last_day::timestamp,interval '1 day') days(day)
    LEFT JOIN timetable_exceptions e ON e.template_id=t.id AND e.service_date=days.day::date
    WHERE t.depot_id=did AND t.active AND first_day<=last_day AND last_day-first_day<=30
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
