ALTER TABLE depot_access DROP CONSTRAINT depot_access_role_check;
ALTER TABLE depot_access ADD CONSTRAINT supported_role CHECK(role IN
    ('admin','dispatcher','mechanic','stock','cashier','viewer','hr','finance','supervisor','employee'));
ALTER TABLE depot_access ADD COLUMN enabled boolean NOT NULL DEFAULT true;
ALTER TABLE depot_access ADD COLUMN employee_id bigint;
ALTER TABLE depot_access ADD UNIQUE(depot_id,employee_id);
ALTER TABLE depot_access ADD FOREIGN KEY(depot_id,employee_id) REFERENCES employees(depot_id,id);
ALTER TABLE users ADD COLUMN last_login_at timestamptz;
CREATE TABLE capability_catalog (
    code text PRIMARY KEY, label text NOT NULL
);
INSERT INTO capability_catalog VALUES
    ('dispatcher','Управление сменой и выпуском'),('mechanic','Ремонт и допуск'),
    ('stock','Склад и снабжение'),('cashier','Продажи и возвраты'),('catalog','Транспорт и маршруты'),
    ('hr','Личные дела и кадровые приказы'),('approve_leave','Согласование отсутствий'),
    ('time','Табель рабочего времени'),('approve_time','Подтверждение табеля'),
    ('finance','Экономика и финансовые отчёты'),('audit','Журнал операций'),('control','Предсменный контроль');
CREATE TABLE role_capabilities (
    depot_id bigint REFERENCES depots, role text CHECK(role IN ('dispatcher','mechanic','stock','cashier','viewer','hr','finance','supervisor','employee')),
    capability text REFERENCES capability_catalog, PRIMARY KEY(depot_id,role,capability)
);
CREATE TABLE delegated_access (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,depot_id bigint NOT NULL, user_id bigint NOT NULL,
    capability text NOT NULL REFERENCES capability_catalog, starts date NOT NULL,ends date NOT NULL,
    reason text NOT NULL, grantor bigint NOT NULL REFERENCES users, revoked_at timestamptz, revoked_by bigint REFERENCES users,
    CHECK(ends>=starts), FOREIGN KEY(depot_id,user_id) REFERENCES depot_access(depot_id,user_id) ON DELETE CASCADE
);
CREATE TABLE security_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,depot_id bigint NOT NULL REFERENCES depots,
    actor bigint NOT NULL REFERENCES users, target bigint REFERENCES users, action text NOT NULL,
    details jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION default_capabilities(did bigint) RETURNS void LANGUAGE sql AS $$
    INSERT INTO role_capabilities SELECT did,r,c FROM (VALUES
        ('dispatcher','dispatcher'),('dispatcher','catalog'),('mechanic','mechanic'),('mechanic','control'),
        ('cashier','cashier'),('stock','stock'),('hr','hr'),('hr','time'),('hr','approve_leave'),
        ('finance','finance'),('finance','approve_time'),('supervisor','approve_leave'),
        ('supervisor','approve_time'),('supervisor','audit'),('supervisor','control')
    ) t(r,c);
$$;
SELECT default_capabilities(id) FROM depots;
CREATE FUNCTION seed_permissions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM default_capabilities(NEW.id);
    RETURN NEW;
END $$;
CREATE TRIGGER init_permissions AFTER INSERT ON depots FOR EACH ROW EXECUTE FUNCTION seed_permissions();

CREATE VIEW live_access AS
    SELECT a.*, ARRAY(
        SELECT code FROM capability_catalog WHERE a.role='admin'
        UNION SELECT capability FROM role_capabilities WHERE role=a.role AND depot_id=a.depot_id
        UNION SELECT capability FROM delegated_access WHERE depot_id=a.depot_id AND user_id=a.user_id
            AND revoked_at IS NULL AND current_date BETWEEN starts AND ends
        ORDER BY 1
    ) AS permissions
    FROM depot_access a LEFT JOIN employees e ON e.id=a.employee_id
    WHERE a.enabled AND (e.id IS NULL OR (e.hired<=current_date AND (e.dismissed IS NULL OR e.dismissed>current_date)));
CREATE INDEX session_owner ON sessions(user_id);
