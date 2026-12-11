-- Rollback 0007_security. Development/staging only.
-- Drops every policy, disables RLS and revokes the grants made in 0007.
do $$
declare
  p record;
  t text;
begin
  for p in select policyname, tablename from pg_policies where schemaname = 'ibvap' loop
    execute format('drop policy %I on ibvap.%I', p.policyname, p.tablename);
  end loop;
  for t in select tablename from pg_tables where schemaname = 'ibvap' and rowsecurity loop
    execute format('alter table ibvap.%I disable row level security', t);
  end loop;
end
$$;
revoke all on all tables in schema ibvap from ibvap_app, ibvap_readonly;
revoke all on all sequences in schema ibvap from ibvap_app, ibvap_readonly;
revoke all on all functions in schema ibvap from ibvap_app, ibvap_readonly;
grant execute on all functions in schema ibvap to public;  -- PostgreSQL default before 0007
alter default privileges in schema ibvap grant execute on functions to public;
drop function if exists ibvap.evidence_site(uuid);
drop function if exists ibvap.incident_site(uuid);
drop function if exists ibvap.track_site(uuid);
drop function if exists ibvap.camera_site(uuid);
drop function if exists ibvap.track_camera(uuid);
drop function if exists ibvap.ingest_allowed(uuid);
drop function if exists ibvap.is_ingest_actor();
