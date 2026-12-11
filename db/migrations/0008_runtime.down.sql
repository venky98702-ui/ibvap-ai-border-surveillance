-- Rollback 0008_runtime. Development/staging only.
drop trigger if exists edge_nodes_notify on ibvap.edge_nodes;
drop trigger if exists track_observations_notify on ibvap.track_observations;
drop trigger if exists camera_health_notify on ibvap.camera_health_events;
drop trigger if exists tracks_notify on ibvap.tracks;
drop trigger if exists alert_deliveries_notify on ibvap.alert_deliveries;
drop trigger if exists incidents_notify on ibvap.incidents;
drop trigger if exists alerts_notify on ibvap.alerts;
drop function if exists ibvap.notify_event();
drop function if exists ibvap.console_recipients(uuid);
drop policy if exists sites_edge_read on ibvap.sites;
drop function if exists ibvap.edge_site();
drop table if exists ibvap.edge_commands;
delete from ibvap.role_permissions where permission_code = 'cameras.control';
delete from ibvap.permissions where code = 'cameras.control';
drop table if exists ibvap.user_settings;
drop function if exists ibvap.resolve_edge(text);
drop policy if exists evidence_edge_read on ibvap.evidence;
drop trigger if exists incident_alerts_link_evidence on ibvap.incident_alerts;
drop function if exists ibvap.incident_alerts_link_evidence();
drop trigger if exists evidence_link_incident on ibvap.evidence;
drop function if exists ibvap.evidence_link_incident_on_insert();
alter table ibvap.evidence drop column if exists alert_id;
-- resolve_login: restore the 0002 definition.
create or replace function ibvap.resolve_login(p_issuer text, p_subject text, p_email text, p_full_name text)
  returns table (user_id uuid, active boolean, roles text[], permissions text[], site_ids uuid[])
  language plpgsql
  security definer
  set search_path = ibvap, pg_temp
  as $$
declare
  uid uuid;
begin
  insert into ibvap.users (idp_issuer, idp_subject, email, full_name, last_login_at)
  values (p_issuer, p_subject, p_email, p_full_name, now())
  on conflict (idp_issuer, idp_subject) do update
    set last_login_at = now(), email = excluded.email, full_name = excluded.full_name
  returning ibvap.users.id into uid;
  return query
  select u.id, u.active,
         coalesce(array(select ur.role_code from ibvap.user_roles ur where ur.user_id = u.id order by 1), '{}'),
         coalesce(array(select distinct rp.permission_code
                        from ibvap.user_roles ur join ibvap.role_permissions rp using (role_code)
                        where ur.user_id = u.id and u.active order by 1), '{}'),
         coalesce(array(select s.site_id from ibvap.user_site_scopes s where s.user_id = u.id), '{}')
  from ibvap.users u where u.id = uid;
end
$$;
