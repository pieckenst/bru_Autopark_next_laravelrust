-- Exercise changes that leave table columns and object names unchanged.
BEGIN;
CREATE VIEW public.comparison_probe AS SELECT 1 AS value;
CREATE FUNCTION public.comparison_probe() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RETURN NEW; END $$;
CREATE TRIGGER comparison_probe INSTEAD OF INSERT ON public.comparison_probe
    FOR EACH ROW EXECUTE FUNCTION public.comparison_probe();
\o :before
\ir compare_schema.sql
\o
CREATE OR REPLACE VIEW public.comparison_probe AS SELECT 2 AS value;
CREATE OR REPLACE FUNCTION public.comparison_probe() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RETURN NULL; END $$;
CREATE OR REPLACE TRIGGER comparison_probe INSTEAD OF UPDATE ON public.comparison_probe
    FOR EACH ROW EXECUTE FUNCTION public.comparison_probe();
\o :after
\ir compare_schema.sql
\o
ROLLBACK;
