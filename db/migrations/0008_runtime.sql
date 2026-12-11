-- 0008_runtime
-- What the running services need on top of the 5A schema:
--   * throttled login resolution (no audit row per request)
--   * edge-node resolution by mTLS certificate fingerprint
--   * per-operator console settings
--   * edge command queue (camera reconnect) + cameras.control permission
--   * NOTIFY triggers feeding the SSE stream
-- Earlier migrations are immutable (ADR 0005); behaviour changes are made here.

-- ---------------------------------------------------------------------------
-- Login resolution: update profile/last_login only when something changed or
-- every 15 minutes, so authenticated requests do not each write an audit row.
-- ---------------------------------------------------------------------------
create or replace function ibvap.resolve_login(p_issuer text, p_subject text, p_email text, p_full_name text)
  returns table (user_id uuid, active boolean, roles text[], permissions text[], site_ids uuid[])
  language plpgsql
  security definer
  set search_path = ibvap, pg_temp
  as $$
declare
  uid uuid;
begin
  select u.id into uid from ibvap.users u where u.idp_issuer = p_issuer and u.idp_subject = p_subject;
  if uid is null then
    insert into ibvap.users (idp_issuer, idp_subject, email, full_name, last_login_at)
    values (p_issuer, p_subject, p_email, p_full_name, now())
    on conflict (idp_issuer, idp_subject) do nothing
    returning ibvap.users.id into uid;
    if uid is null then
      select u.id into uid from ibvap.users u where u.idp_issuer = p_issuer and u.idp_subject = p_subject;
    end if;
  else
    update ibvap.users u
       set email = p_email, full_name = p_full_name, last_login_at = now()
     where u.id = uid
       and (u.email is distinct from p_email or u.full_name is distinct from p_full_name
            or u.last_login_at is null or u.last_login_at < now() - interval '15 minutes');
  end if;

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

-- Edge authentication: certificate fingerprint -> node. Revoked nodes are returned
-- so the API can log the attempt, and the API refuses them.
create function ibvap.resolve_edge(p_fingerprint text)
  returns table (edge_node_id uuid, site_id uuid, status text)
  language sql stable
  security definer
  set search_path = ibvap, pg_temp
  as $$
  select id, site_id, status from ibvap.edge_nodes where cert_fingerprint = lower(p_fingerprint)
$$;

-- ---------------------------------------------------------------------------
-- Operator console settings (replaces browser-only storage in live mode)
-- ---------------------------------------------------------------------------
create table ibvap.user_settings (
  user_id    uuid primary key references ibvap.users (id) on delete cascade,
  settings   jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object' and length(settings::text) <= 8000),
  updated_at timestamptz not null default now(),
  version    integer not null default 1
);
create trigger user_settings_touch before update on ibvap.user_settings
  for each row execute function ibvap.touch_row();

-- ---------------------------------------------------------------------------
-- Edge commands (operator-requested actions executed by the edge node)
-- ---------------------------------------------------------------------------
insert into ibvap.permissions (code, description, sensitive) values
  ('cameras.control', 'Request operational actions on a camera stream (reconnect)', false);
insert into ibvap.role_permissions (role_code, permission_code) values
  ('ADMIN', 'cameras.control'), ('COMMANDER', 'cameras.control'), ('OPERATOR', 'cameras.control');

create table ibvap.edge_commands (
  id           uuid primary key default gen_random_uuid(),
  edge_node_id uuid not null references ibvap.edge_nodes (id),
  camera_id    uuid not null references ibvap.cameras (id),
  kind         text not null check (kind in ('RECONNECT')),
  status       text not null default 'QUEUED' check (status in ('QUEUED', 'SENT', 'DONE', 'FAILED')),
  requested_by uuid references ibvap.users (id),
  detail       text check (length(detail) <= 500),
  created_at   timestamptz not null default now(),
  sent_at      timestamptz,
  completed_at timestamptz
);
create index edge_commands_pending_idx on ibvap.edge_commands (edge_node_id) where status in ('QUEUED', 'SENT');
create trigger edge_commands_audit after insert or update or delete on ibvap.edge_commands
  for each row execute function ibvap.audit_row_change();

-- ---------------------------------------------------------------------------
-- NOTIFY: small payloads (ids + site) on channel ibvap_events. The API's SSE hub
-- re-reads each entity under the subscriber's own permissions before sending.
-- ---------------------------------------------------------------------------
create function ibvap.notify_event() returns trigger
  language plpgsql
  security definer
  set search_path = ibvap, pg_temp
  as $$
declare
  r jsonb := to_jsonb(new);
  payload jsonb;
begin
  payload := jsonb_build_object('t', tg_table_name, 'op', lower(tg_op));
  case tg_table_name
    when 'alerts' then
      payload := payload || jsonb_build_object('id', r ->> 'id', 'site', r ->> 'site_id');
    when 'incidents' then
      payload := payload || jsonb_build_object('id', r ->> 'id', 'site', r ->> 'site_id');
    when 'alert_deliveries' then
      payload := payload || jsonb_build_object('id', r ->> 'id', 'alert', r ->> 'alert_id');
    when 'tracks' then
      payload := payload || jsonb_build_object('id', r ->> 'id', 'site', ibvap.camera_site((r ->> 'camera_id')::uuid));
    when 'camera_health_events' then
      payload := payload || jsonb_build_object('camera', r ->> 'camera_id', 'site', ibvap.camera_site((r ->> 'camera_id')::uuid),
                                               'status', r ->> 'status', 'at', r ->> 'occurred_at');
    when 'track_observations' then
      payload := payload || jsonb_build_object('track', r ->> 'track_id', 'site', ibvap.track_site((r ->> 'track_id')::uuid),
                                               'bbox', r -> 'bbox', 'confidence', r -> 'confidence',
                                               'zone', r ->> 'zone_id', 'at', r ->> 'observed_at');
    when 'edge_nodes' then
      payload := payload || jsonb_build_object('id', r ->> 'id', 'site', r ->> 'site_id', 'status', r ->> 'status');
    else
      payload := payload || jsonb_build_object('id', r ->> 'id');
  end case;
  perform pg_notify('ibvap_events', payload::text);
  return null;
end
$$;

create trigger alerts_notify after insert or update on ibvap.alerts for each row execute function ibvap.notify_event();
create trigger incidents_notify after insert or update on ibvap.incidents for each row execute function ibvap.notify_event();
create trigger alert_deliveries_notify after insert or update on ibvap.alert_deliveries for each row execute function ibvap.notify_event();
create trigger tracks_notify after insert or update on ibvap.tracks for each row execute function ibvap.notify_event();
create trigger camera_health_notify after insert on ibvap.camera_health_events for each row execute function ibvap.notify_event();
create trigger track_observations_notify after insert on ibvap.track_observations for each row execute function ibvap.notify_event();
create trigger edge_nodes_notify after update on ibvap.edge_nodes for each row execute function ibvap.notify_event();

-- ---------------------------------------------------------------------------
-- Evidence <-> alert <-> incident linkage
-- Evidence is captured for an alert; once that alert belongs to an incident the
-- evidence joins the incident automatically, whichever happens first.
-- ---------------------------------------------------------------------------
alter table ibvap.evidence add column alert_id uuid references ibvap.alerts (id);
create index evidence_alert_idx on ibvap.evidence (alert_id);

create function ibvap.evidence_link_incident_on_insert() returns trigger
  language plpgsql
  security definer
  set search_path = ibvap, pg_temp
  as $$
begin
  if new.alert_id is not null and new.incident_id is null then
    select ia.incident_id into new.incident_id from ibvap.incident_alerts ia where ia.alert_id = new.alert_id;
  end if;
  return new;
end
$$;
create trigger evidence_link_incident before insert on ibvap.evidence
  for each row execute function ibvap.evidence_link_incident_on_insert();

create function ibvap.incident_alerts_link_evidence() returns trigger
  language plpgsql
  security definer
  set search_path = ibvap, pg_temp
  as $$
begin
  update ibvap.evidence set incident_id = new.incident_id
   where alert_id = new.alert_id and incident_id is null;
  return null;
end
$$;
create trigger incident_alerts_link_evidence after insert on ibvap.incident_alerts
  for each row execute function ibvap.incident_alerts_link_evidence();

-- Edge nodes read back the evidence they registered (upload handshake, retries).
create policy evidence_edge_read on ibvap.evidence for select to ibvap_app
  using (ibvap.current_actor_type() = 'EDGE' and ibvap.ingest_allowed(camera_id));

-- Edge nodes read their own site (evidence object keys are prefixed with the site code).
create function ibvap.edge_site() returns uuid
  language sql stable
  security definer
  set search_path = ibvap, pg_temp
  as $$
  select n.site_id from ibvap.edge_nodes n
   where ibvap.current_actor_type() = 'EDGE' and n.id = ibvap.current_actor_id() and n.status <> 'REVOKED'
$$;
create policy sites_edge_read on ibvap.sites for select to ibvap_app
  using (id = ibvap.edge_site());

-- ---------------------------------------------------------------------------
-- Alert broadcast recipients: active users who may read alerts on the alert's site.
-- SECURITY DEFINER because operators cannot list other users (users.manage).
-- Callers must hold alerts.broadcast; the function checks it.
-- ---------------------------------------------------------------------------
create function ibvap.console_recipients(p_alert uuid)
  returns table (user_id uuid)
  language plpgsql stable
  security definer
  set search_path = ibvap, pg_temp
  as $$
declare
  site uuid;
begin
  perform ibvap.require_permission('alerts.broadcast');
  select a.site_id into site from ibvap.alerts a where a.id = p_alert;
  if site is null then
    raise exception 'alert % not found', p_alert using errcode = 'P0002';
  end if;
  return query
  select distinct u.id
  from ibvap.users u
  join ibvap.user_roles ur on ur.user_id = u.id
  join ibvap.role_permissions rp on rp.role_code = ur.role_code and rp.permission_code = 'alerts.read'
  where u.active
    and (exists (select 1 from ibvap.user_roles ur2 join ibvap.role_permissions rp2 using (role_code)
                 where ur2.user_id = u.id and rp2.permission_code = 'sites.all')
         or exists (select 1 from ibvap.user_site_scopes s where s.user_id = u.id and s.site_id = site));
end
$$;

-- ---------------------------------------------------------------------------
-- Grants and RLS for the new tables
-- ---------------------------------------------------------------------------
grant select, insert, update on ibvap.user_settings to ibvap_app;
grant select, insert, update on ibvap.edge_commands to ibvap_app;
grant execute on function ibvap.resolve_edge(text), ibvap.notify_event(), ibvap.console_recipients(uuid), ibvap.edge_site() to ibvap_app;

alter table ibvap.user_settings enable row level security;
alter table ibvap.edge_commands enable row level security;

create policy user_settings_own on ibvap.user_settings for all to ibvap_app
  using (user_id = ibvap.current_actor_id())
  with check (user_id = ibvap.current_actor_id());

create policy edge_commands_read on ibvap.edge_commands for select to ibvap_app
  using (ibvap.can_access_site(ibvap.camera_site(camera_id)) and ibvap.has_permission('cameras.read')
         or (ibvap.current_actor_type() = 'EDGE' and edge_node_id = ibvap.current_actor_id()));
create policy edge_commands_insert on ibvap.edge_commands for insert to ibvap_app
  with check (ibvap.has_permission('cameras.control') and ibvap.can_access_site(ibvap.camera_site(camera_id)));
create policy edge_commands_update on ibvap.edge_commands for update to ibvap_app
  using ((ibvap.current_actor_type() = 'EDGE' and edge_node_id = ibvap.current_actor_id())
         or ibvap.current_actor_type() = 'SYSTEM')
  with check ((ibvap.current_actor_type() = 'EDGE' and edge_node_id = ibvap.current_actor_id())
              or ibvap.current_actor_type() = 'SYSTEM');
