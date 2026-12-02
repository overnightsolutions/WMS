-- OPTIONAL safety net: the database itself refuses to show one company's rows to another.
-- 1) Run this as the table owner.  2) Connect the app as a NON-superuser role (superusers bypass RLS), e.g.:
--    create role wms_app login password 'change-me';
--    grant select,insert,update,delete on all tables in schema public to wms_app;
--    grant usage,select on all sequences in schema public to wms_app;
--    then DATABASE_URL=postgres://wms_app:change-me@localhost/wms
do $$ declare t text; begin
  foreach t in array array['items','locations','stock','movements','orders','order_lines','counts','count_lines'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant on %I', t);
    execute format('create policy tenant on %I using (company_id = nullif(current_setting(''app.company_id'', true), '''')::int) with check (company_id = nullif(current_setting(''app.company_id'', true), '''')::int)', t);
  end loop;
end $$;
