-- Deterministic definitions for fresh and upgraded PostgreSQL databases.
SELECT 'column', table_name, column_name, data_type, udt_name, is_nullable, column_default,
       is_identity, is_generated, generation_expression, character_maximum_length, numeric_precision, numeric_scale
FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name, ordinal_position;

SELECT 'constraint', c.relname, k.conname, pg_get_constraintdef(k.oid), k.convalidated
FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
WHERE c.relnamespace='public'::regnamespace ORDER BY c.relname, k.conname;

SELECT 'index', tablename, indexname, indexdef FROM pg_indexes
WHERE schemaname='public' ORDER BY tablename, indexname;
