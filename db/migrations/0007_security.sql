-- 0007_security
-- Grants and row-level security for ibvap_app (the API) and ibvap_readonly (reporting).
--
-- Model (ADR 0004):
--  * The migration owner bypasses RLS (it owns the tables); the app role never does.
--  * Reads are scoped to the actor's sites (unless sites.all) and gated by a read permission.
--  * Writes are gated by permission; workflow detail is enforced by the triggers in 0005/0006.
--  * Edge ingest tables accept writes only when actor_type = EDGE or SYSTEM.
--  * History, notes, custody and audit: no UPDATE/DELETE grant at all. History and audit
--    rows are written only by SECURITY DEFINER triggers/functions owned by the migration owner.

-- Helper predicates ---------------------------------------------------------

create function ibvap.is_ingest_actor() returns boolean
  language sql stable
  as $$ select ibvap.current_actor_type() in ('EDGE', 'SYSTEM') $$;

-- Ingest scope: SYSTEM may write for any camera; an EDGE node only for cameras
-- assigned to it (cameras.edge_node_id = the node's id in ibvap.actor_id).
create function ibvap.ingest_allowed(p_camera uuid) returns boolean
  language sql stable
  security definer
  set search_path = ibvap, pg_temp
  as $$
  select case ibvap.current_actor_type()
    when 'SYSTEM' then true
    when 'EDGE' then exists (select 1 from ibvap.cameras c
                             where c.id = p_camera and c.edge_node_id = ibvap.current_actor_id())
    else false
  end
$$;

create function ibvap.track_camera(p_track uuid) returns uuid
  language sql stable
  security definer
  set search_path = ibvap, pg_temp
  as $$ select camera_id from ibvap.tracks where id = p_track $$;

create function ibvap.camera_site(p_camera uuid) returns uuid
  language sql stable
  security definer
  set search_path = ibvap, pg_temp
  as $$ select site_id from ibvap.cameras where id = p_camera $$;

create function ibvap.track_site(p_track uuid) returns uuid
  language sql stable
  security definer
  set search_path = ibvap, pg_temp
  as $$ select c.site_id from ibvap.tracks t join ibvap.cameras c on c.id = t.camera_id where t.id = p_track $$;

create function ibvap.incident_site(p_incident uuid) returns uuid
  language sql stable
  security definer
  set search_path = ibvap, pg_temp
  as $$ select site_id from ibvap.incidents where id = p_incident $$;

create function ibvap.evidence_site(p_evidence uuid) returns uuid
  language sql stable
  security definer
  set search_path = ibvap, pg_temp
  as $$ select site_id from ibvap.evidence where id = p_evidence $$;

-- Functions: execute is granted explicitly; nothing is executable by PUBLIC,
-- including functions added by future migrations.
revoke execute on all functions in schema ibvap from public;
alter default privileges in schema ibvap revoke execute on functions from public;
grant execute on all functions in schema ibvap to ibvap_app;
grant execute on function
  ibvap.ctx(text), ibvap.current_actor_type(), ibvap.current_actor_id(),
  ibvap.has_permission(text), ibvap.can_access_site(uuid),
  ibvap.camera_site(uuid), ibvap.track_site(uuid), ibvap.incident_site(uuid), ibvap.evidence_site(uuid),
  ibvap.is_ingest_actor(), ibvap.ingest_allowed(uuid), ibvap.track_camera(uuid),
  ibvap.valid_polygon(jsonb), ibvap.valid_bbox(jsonb)
  to ibvap_readonly;
-- Partition management and chain verification are operator tooling, not API surface.
revoke execute on function ibvap.ensure_monthly_partitions(regclass, date, integer) from ibvap_app;

-- Reference data -------------------------------------------------------------
grant select on ibvap.roles, ibvap.permissions, ibvap.role_permissions, ibvap.severities,
                ibvap.alert_status_transitions, ibvap.incident_status_transitions
  to ibvap_app, ibvap_readonly;

-- Table grants (no DELETE anywhere except where stated) ----------------------
grant select, insert, update on
  ibvap.sites, ibvap.users, ibvap.edge_nodes, ibvap.cameras, ibvap.zones, ibvap.tracks,
  ibvap.alerts, ibvap.alert_deliveries, ibvap.incidents, ibvap.evidence, ibvap.legal_holds,
  ibvap.retention_policies
  to ibvap_app;
grant select, insert, delete on ibvap.user_roles, ibvap.user_site_scopes to ibvap_app;
grant select, insert on
  ibvap.camera_health_events, ibvap.system_events, ibvap.track_observations, ibvap.zone_events,
  ibvap.incident_alerts, ibvap.incident_notes, ibvap.edge_event_receipts
  to ibvap_app;
-- Written only through SECURITY DEFINER triggers/functions:
grant select on ibvap.alert_status_history, ibvap.incident_status_history, ibvap.zone_versions,
                ibvap.evidence_custody_events, ibvap.audit_log
  to ibvap_app;
-- Infrastructure tables used by the API and worker:
grant select, insert, update, delete on ibvap.api_idempotency_keys, ibvap.outbox, ibvap.notification_subscriptions
  to ibvap_app;
grant usage on all sequences in schema ibvap to ibvap_app;

-- Reporting role: read-only on operational data, never the audit log or identity details.
grant select on
  ibvap.sites, ibvap.cameras, ibvap.zones, ibvap.tracks, ibvap.zone_events, ibvap.alerts,
  ibvap.alert_status_history, ibvap.incidents, ibvap.incident_status_history, ibvap.evidence,
  ibvap.camera_health_events, ibvap.retention_policies
  to ibvap_readonly;

-- Belt and braces: append-only tables never get UPDATE/DELETE/TRUNCATE.
revoke update, delete, truncate on
  ibvap.audit_log, ibvap.alert_status_history, ibvap.incident_status_history, ibvap.zone_versions,
  ibvap.incident_notes, ibvap.evidence_custody_events, ibvap.edge_event_receipts, ibvap.incident_alerts
  from ibvap_app, ibvap_readonly;

-- Row-level security -------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'sites', 'users', 'user_roles', 'user_site_scopes', 'edge_nodes', 'cameras', 'camera_health_events',
    'system_events', 'zones', 'zone_versions', 'tracks', 'track_observations', 'zone_events',
    'alerts', 'alert_status_history', 'alert_deliveries', 'incidents', 'incident_status_history',
    'incident_alerts', 'incident_notes', 'evidence', 'evidence_custody_events', 'legal_holds',
    'retention_policies', 'audit_log', 'notification_subscriptions'] loop
    execute format('alter table ibvap.%I enable row level security', t);
  end loop;
end
$$;

-- sites
create policy sites_read on ibvap.sites for select to ibvap_app, ibvap_readonly
  using (ibvap.can_access_site(id));
create policy sites_write on ibvap.sites for insert to ibvap_app with check (ibvap.has_permission('users.manage'));
create policy sites_update on ibvap.sites for update to ibvap_app
  using (ibvap.has_permission('users.manage')) with check (ibvap.has_permission('users.manage'));

-- users: yourself, or everyone if you manage users (login resolution uses resolve_login()).
create policy users_read on ibvap.users for select to ibvap_app
  using (id = ibvap.current_actor_id() or ibvap.has_permission('users.manage') or ibvap.current_actor_type() = 'SYSTEM');
create policy users_insert on ibvap.users for insert to ibvap_app with check (ibvap.has_permission('users.manage'));
create policy users_update on ibvap.users for update to ibvap_app
  using (ibvap.has_permission('users.manage')) with check (ibvap.has_permission('users.manage'));

create policy user_roles_read on ibvap.user_roles for select to ibvap_app
  using (user_id = ibvap.current_actor_id() or ibvap.has_permission('users.manage'));
create policy user_roles_write on ibvap.user_roles for insert to ibvap_app with check (ibvap.has_permission('users.manage'));
create policy user_roles_delete on ibvap.user_roles for delete to ibvap_app using (ibvap.has_permission('users.manage'));
create policy user_site_scopes_read on ibvap.user_site_scopes for select to ibvap_app
  using (user_id = ibvap.current_actor_id() or ibvap.has_permission('users.manage'));
create policy user_site_scopes_write on ibvap.user_site_scopes for insert to ibvap_app with check (ibvap.has_permission('users.manage'));
create policy user_site_scopes_delete on ibvap.user_site_scopes for delete to ibvap_app using (ibvap.has_permission('users.manage'));

-- edge nodes and cameras
create policy edge_nodes_read on ibvap.edge_nodes for select to ibvap_app
  using (ibvap.can_access_site(site_id) and ibvap.has_permission('system.read'));
create policy edge_nodes_write on ibvap.edge_nodes for insert to ibvap_app with check (ibvap.has_permission('cameras.write'));
create policy edge_nodes_update on ibvap.edge_nodes for update to ibvap_app
  using (ibvap.has_permission('cameras.write') or ibvap.current_actor_type() = 'SYSTEM'
         or (ibvap.current_actor_type() = 'EDGE' and id = ibvap.current_actor_id()))
  with check (ibvap.has_permission('cameras.write') or ibvap.current_actor_type() = 'SYSTEM'
         or (ibvap.current_actor_type() = 'EDGE' and id = ibvap.current_actor_id()));
create policy edge_nodes_self_read on ibvap.edge_nodes for select to ibvap_app
  using (ibvap.current_actor_type() = 'EDGE' and id = ibvap.current_actor_id());

create policy cameras_read on ibvap.cameras for select to ibvap_app, ibvap_readonly
  using (ibvap.can_access_site(site_id) and ibvap.has_permission('cameras.read')
         or ibvap.ingest_allowed(id));
create policy cameras_insert on ibvap.cameras for insert to ibvap_app
  with check (ibvap.has_permission('cameras.write') and ibvap.can_access_site(site_id));
create policy cameras_update on ibvap.cameras for update to ibvap_app
  using (ibvap.can_access_site(site_id) and ibvap.has_permission('cameras.write'))
  with check (ibvap.can_access_site(site_id) and ibvap.has_permission('cameras.write'));

create policy camera_health_read on ibvap.camera_health_events for select to ibvap_app, ibvap_readonly
  using (ibvap.can_access_site(ibvap.camera_site(camera_id)) and ibvap.has_permission('cameras.read'));
create policy camera_health_ingest on ibvap.camera_health_events for insert to ibvap_app
  with check (ibvap.ingest_allowed(camera_id));

create policy system_events_read on ibvap.system_events for select to ibvap_app
  using (ibvap.has_permission('system.read'));
create policy system_events_ingest on ibvap.system_events for insert to ibvap_app
  with check (ibvap.current_actor_type() = 'SYSTEM'
              or (ibvap.current_actor_type() = 'EDGE' and edge_node_id = ibvap.current_actor_id()));

-- zones
create policy zones_read on ibvap.zones for select to ibvap_app, ibvap_readonly
  using (ibvap.can_access_site(ibvap.camera_site(camera_id)) and ibvap.has_permission('zones.read')
         or ibvap.ingest_allowed(camera_id));
create policy zones_insert on ibvap.zones for insert to ibvap_app
  with check (ibvap.has_permission('zones.write') and ibvap.can_access_site(ibvap.camera_site(camera_id)));
create policy zones_update on ibvap.zones for update to ibvap_app
  using (ibvap.has_permission('zones.write') and ibvap.can_access_site(ibvap.camera_site(camera_id)))
  with check (ibvap.has_permission('zones.write') and ibvap.can_access_site(ibvap.camera_site(camera_id)));
create policy zone_versions_read on ibvap.zone_versions for select to ibvap_app
  using (ibvap.has_permission('zones.read'));

-- detection data (written by edge ingest only)
create policy tracks_read on ibvap.tracks for select to ibvap_app, ibvap_readonly
  using (ibvap.can_access_site(ibvap.camera_site(camera_id)) and ibvap.has_permission('tracks.read')
         or ibvap.ingest_allowed(camera_id));
create policy tracks_ingest on ibvap.tracks for insert to ibvap_app with check (ibvap.ingest_allowed(camera_id));
create policy tracks_ingest_update on ibvap.tracks for update to ibvap_app
  using (ibvap.ingest_allowed(camera_id)) with check (ibvap.ingest_allowed(camera_id));
create policy track_observations_read on ibvap.track_observations for select to ibvap_app
  using (ibvap.can_access_site(ibvap.track_site(track_id)) and ibvap.has_permission('tracks.read'));
create policy track_observations_ingest on ibvap.track_observations for insert to ibvap_app
  with check (ibvap.ingest_allowed(ibvap.track_camera(track_id)));
create policy zone_events_read on ibvap.zone_events for select to ibvap_app, ibvap_readonly
  using (ibvap.can_access_site(ibvap.track_site(track_id)) and ibvap.has_permission('tracks.read'));
create policy zone_events_ingest on ibvap.zone_events for insert to ibvap_app
  with check (ibvap.ingest_allowed(ibvap.track_camera(track_id)));

-- alerts
create policy alerts_read on ibvap.alerts for select to ibvap_app, ibvap_readonly
  using (ibvap.can_access_site(site_id) and ibvap.has_permission('alerts.read')
         or (ibvap.current_actor_type() = 'EDGE' and ibvap.ingest_allowed(camera_id)));
create policy alerts_insert on ibvap.alerts for insert to ibvap_app
  with check (ibvap.current_actor_type() = 'SYSTEM'
              or (ibvap.current_actor_type() = 'EDGE' and source = 'EDGE' and ibvap.ingest_allowed(camera_id)
                  and site_id = ibvap.camera_site(camera_id))
              or (ibvap.current_actor_type() = 'USER' and source = 'OPERATOR'
                  and ibvap.can_access_site(site_id) and ibvap.has_permission('alerts.create')));
-- Which status moves are allowed is decided by the transition trigger.
create policy alerts_update on ibvap.alerts for update to ibvap_app
  using (ibvap.can_access_site(site_id) and ibvap.has_permission('alerts.read'))
  with check (ibvap.can_access_site(site_id));
create policy alert_history_read on ibvap.alert_status_history for select to ibvap_app, ibvap_readonly
  using (ibvap.has_permission('alerts.read'));
create policy alert_deliveries_read on ibvap.alert_deliveries for select to ibvap_app
  using (ibvap.has_permission('alerts.read'));
create policy alert_deliveries_insert on ibvap.alert_deliveries for insert to ibvap_app
  with check (ibvap.has_permission('alerts.broadcast') or ibvap.current_actor_type() = 'SYSTEM');
create policy alert_deliveries_update on ibvap.alert_deliveries for update to ibvap_app
  using (ibvap.current_actor_type() = 'SYSTEM') with check (ibvap.current_actor_type() = 'SYSTEM');

-- incidents
create policy incidents_read on ibvap.incidents for select to ibvap_app, ibvap_readonly
  using (ibvap.can_access_site(site_id) and ibvap.has_permission('incidents.read'));
create policy incidents_insert on ibvap.incidents for insert to ibvap_app
  with check (ibvap.can_access_site(site_id) and (ibvap.has_permission('incidents.create') or ibvap.current_actor_type() = 'SYSTEM'));
create policy incidents_update on ibvap.incidents for update to ibvap_app
  using (ibvap.can_access_site(site_id) and ibvap.has_permission('incidents.read'))
  with check (ibvap.can_access_site(site_id));
create policy incident_history_read on ibvap.incident_status_history for select to ibvap_app, ibvap_readonly
  using (ibvap.can_access_site(ibvap.incident_site(incident_id)) and ibvap.has_permission('incidents.read'));
create policy incident_alerts_read on ibvap.incident_alerts for select to ibvap_app
  using (ibvap.can_access_site(ibvap.incident_site(incident_id)) and ibvap.has_permission('incidents.read'));
create policy incident_alerts_insert on ibvap.incident_alerts for insert to ibvap_app
  with check (ibvap.can_access_site(ibvap.incident_site(incident_id)));
create policy incident_notes_read on ibvap.incident_notes for select to ibvap_app
  using (ibvap.can_access_site(ibvap.incident_site(incident_id)) and ibvap.has_permission('incidents.read'));
create policy incident_notes_insert on ibvap.incident_notes for insert to ibvap_app
  with check (ibvap.can_access_site(ibvap.incident_site(incident_id)) and ibvap.has_permission('incidents.note'));

-- evidence
create policy evidence_read on ibvap.evidence for select to ibvap_app, ibvap_readonly
  using (ibvap.can_access_site(site_id) and ibvap.has_permission('evidence.read'));
create policy evidence_ingest on ibvap.evidence for insert to ibvap_app
  with check (ibvap.ingest_allowed(camera_id) and site_id = ibvap.camera_site(camera_id));
create policy evidence_update on ibvap.evidence for update to ibvap_app
  using (ibvap.can_access_site(site_id) and ibvap.has_permission('evidence.review') or ibvap.ingest_allowed(camera_id))
  with check (ibvap.can_access_site(site_id) or ibvap.ingest_allowed(camera_id));
create policy custody_read on ibvap.evidence_custody_events for select to ibvap_app
  using (ibvap.can_access_site(ibvap.evidence_site(evidence_id)) and ibvap.has_permission('evidence.read'));
create policy legal_holds_read on ibvap.legal_holds for select to ibvap_app
  using (ibvap.has_permission('evidence.read'));
create policy legal_holds_insert on ibvap.legal_holds for insert to ibvap_app
  with check (ibvap.has_permission('evidence.legal_hold'));
create policy legal_holds_update on ibvap.legal_holds for update to ibvap_app
  using (ibvap.has_permission('evidence.legal_hold')) with check (ibvap.has_permission('evidence.legal_hold'));

-- configuration and audit
create policy retention_read on ibvap.retention_policies for select to ibvap_app, ibvap_readonly using (true);
create policy retention_update on ibvap.retention_policies for update to ibvap_app
  using (ibvap.has_permission('retention.manage')) with check (ibvap.has_permission('retention.manage'));
create policy audit_read on ibvap.audit_log for select to ibvap_app using (ibvap.has_permission('audit.read'));
create policy subscriptions_own on ibvap.notification_subscriptions for all to ibvap_app
  using (user_id = ibvap.current_actor_id() or ibvap.has_permission('users.manage'))
  with check (user_id = ibvap.current_actor_id() or ibvap.has_permission('users.manage'));
