-- Deterministic definitions for fresh and upgraded PostgreSQL databases.
SELECT 'column', table_name, column_name, data_type, udt_name, is_nullable, column_default,
       is_identity, is_generated, generation_expression, character_maximum_length, numeric_precision, numeric_scale
FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name, ordinal_position;

SELECT 'constraint', c.relname, k.conname, pg_get_constraintdef(k.oid), k.convalidated
FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
WHERE c.relnamespace='public'::regnamespace ORDER BY c.relname, k.conname;

SELECT 'index', tablename, indexname, indexdef FROM pg_indexes
WHERE schemaname='public' ORDER BY tablename, indexname;

-- Avoid OIDs and search_path-dependent names. Encode multiline bodies as one JSON value.
SET search_path = pg_catalog;
SELECT 'view', json_build_array(c.relname, c.relkind, c.reloptions, pg_get_viewdef(c.oid, false))
FROM pg_class c
WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('v','m')
ORDER BY c.relname;

SELECT 'routine', json_build_array(p.proname, pg_get_function_identity_arguments(p.oid),
                                    pg_get_functiondef(p.oid))
FROM pg_proc p
WHERE p.pronamespace='public'::regnamespace AND p.prokind IN ('f','p','w')
ORDER BY p.proname, pg_get_function_identity_arguments(p.oid);

SELECT 'trigger', json_build_array(c.relname, t.tgname, t.tgenabled, pg_get_triggerdef(t.oid, false))
FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
WHERE c.relnamespace='public'::regnamespace AND NOT t.tgisinternal
ORDER BY c.relname, t.tgname;
RESET search_path;
