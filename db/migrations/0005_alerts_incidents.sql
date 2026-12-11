-- 0005_alerts_incidents
-- Alerts, deliveries, incidents, notes, and their status machines + history.
-- Workflow rules live here so every client (API, worker, scripts) obeys them (ADR 0005).

create table ibvap.severities (
  code text primary key check (code in ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO')),
  rank smallint not null unique  -- 1 = most severe
);
insert into ibvap.severities (code, rank) values
  ('CRITICAL', 1), ('HIGH', 2), ('MEDIUM', 3), ('LOW', 4), ('INFO', 5);

-- ---------------------------------------------------------------------------
-- Alerts
-- ---------------------------------------------------------------------------

create table ibvap.alerts (
  id               uuid primary key default gen_random_uuid(),
  -- Edge: "{edge_node_id}:{event_id}". Operator: client-supplied Idempotency-Key scoped by user.
  -- A replayed upload or double-submitted form can never create a second alert.
  idempotency_key  text not null unique check (length(idempotency_key) between 8 and 200),
  source           text not null check (source in ('EDGE', 'OPERATOR', 'SYSTEM', 'DEMO')),
  site_id          uuid not null references ibvap.sites (id),
  camera_id        uuid references ibvap.cameras (id),
  track_id         uuid references ibvap.tracks (id),
  zone_id          uuid references ibvap.zones (id),
  rule             text not null check (rule in
                     ('ZONE_ENTRY', 'RESTRICTED_ZONE', 'LOITERING', 'MULTI_TRACK', 'CAMERA_FAULT', 'MANUAL')),
  severity         text not null references ibvap.severities (code),
  status           text not null default 'ACTIVE'
                   check (status in ('ACTIVE', 'ACKNOWLEDGED', 'INVESTIGATING', 'RESOLVED')),
  escalation_level smallint not null default 0 check (escalation_level between 0 and 5),
  title            text not null check (length(title) between 1 and 200),
  description      text not null default '' check (length(description) <= 4000),
  confidence       real check (confidence between 0 and 1),
  occurred_at      timestamptz not null,
  raised_at        timestamptz not null default now(),
  acknowledged_at  timestamptz,
  acknowledged_by  uuid references ibvap.users (id),
  resolved_at      timestamptz,
  resolved_by      uuid references ibvap.users (id),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  version          integer not null default 1,
  constraint alerts_ack_stamped check (status = 'ACTIVE' or acknowledged_at is not null),
  constraint alerts_resolved_stamped check ((status = 'RESOLVED') = (resolved_at is not null)),
  constraint alerts_manual_rule check ((source = 'OPERATOR') = (rule = 'MANUAL'))
);
create index alerts_queue_idx on ibvap.alerts (status, severity, raised_at desc);
create index alerts_site_idx on ibvap.alerts (site_id, raised_at desc);
create index alerts_camera_idx on ibvap.alerts (camera_id, raised_at desc);
create index alerts_track_idx on ibvap.alerts (track_id);

-- Allowed status moves and the permission each one needs.
create table ibvap.alert_status_transitions (
  from_status     text not null,
  to_status       text not null,
  permission_code text not null references ibvap.permissions (code),
  primary key (from_status, to_status)
);
insert into ibvap.alert_status_transitions (from_status, to_status, permission_code) values
  ('ACTIVE',        'ACKNOWLEDGED',  'alerts.ack'),
  ('ACTIVE',        'INVESTIGATING', 'alerts.investigate'),
  ('ACKNOWLEDGED',  'INVESTIGATING', 'alerts.investigate'),
  ('ACTIVE',        'RESOLVED',      'alerts.resolve'),
  ('ACKNOWLEDGED',  'RESOLVED',      'alerts.resolve'),
  ('INVESTIGATING', 'RESOLVED',      'alerts.resolve'),
  ('RESOLVED',      'ACTIVE',        'alerts.escalate');   -- reopen

create table ibvap.alert_status_history (
  id              bigint generated always as identity primary key,
  alert_id        uuid not null references ibvap.alerts (id),
  from_status     text,
  to_status       text not null,
  from_severity   text,
  to_severity     text not null,
  from_escalation smallint,
  to_escalation   smallint not null,
  actor_type      text not null check (actor_type in ('USER', 'EDGE', 'SYSTEM')),
  actor_id        uuid,
  note            text check (length(note) <= 2000),
  at              timestamptz not null default now()
);
create index alert_status_history_alert_idx on ibvap.alert_status_history (alert_id, at);
create trigger alert_status_history_append_only before update or delete on ibvap.alert_status_history
  for each row execute function ibvap.reject_mutation();

create function ibvap.alerts_before_update() returns trigger
  language plpgsql
  as $$
declare
  perm text;
  actor_t text := ibvap.current_actor_type();
  actor uuid := case when ibvap.current_actor_type() = 'USER' then ibvap.current_actor_id() end;
begin
  -- Facts about what was detected never change after the alert is raised.
  if (new.idempotency_key, new.source, new.site_id, new.camera_id, new.track_id, new.zone_id, new.rule, new.occurred_at, new.raised_at)
     is distinct from
     (old.idempotency_key, old.source, old.site_id, old.camera_id, old.track_id, old.zone_id, old.rule, old.occurred_at, old.raised_at) then
    raise exception 'alert detection facts are immutable' using errcode = 'IB002';
  end if;

  if new.status is distinct from old.status then
    if actor_t = 'EDGE' then
      raise exception 'edge nodes cannot change alert status' using errcode = 'IB403';
    end if;
    select t.permission_code into perm
      from ibvap.alert_status_transitions t
     where t.from_status = old.status and t.to_status = new.status;
    if not found then
      raise exception 'illegal alert transition % -> %', old.status, new.status using errcode = 'IB001';
    end if;
    perform ibvap.require_permission(perm);

    if old.status = 'ACTIVE' and new.acknowledged_at is null then
      new.acknowledged_at := now();
      new.acknowledged_by := actor;
    end if;
    if new.status = 'RESOLVED' then
      new.resolved_at := now();
      new.resolved_by := actor;
    elsif old.status = 'RESOLVED' then
      new.resolved_at := null;
      new.resolved_by := null;
    end if;
  else
    -- Stamps only move with a status change.
    new.acknowledged_at := old.acknowledged_at; new.acknowledged_by := old.acknowledged_by;
    new.resolved_at := old.resolved_at;         new.resolved_by := old.resolved_by;
  end if;

  if (new.severity, new.escalation_level) is distinct from (old.severity, old.escalation_level) then
    if actor_t = 'EDGE' then
      raise exception 'edge nodes cannot change alert severity' using errcode = 'IB403';
    end if;
    perform ibvap.require_permission('alerts.escalate');
  end if;

  new.updated_at := now();
  new.version := old.version + 1;
  return new;
end
$$;
create trigger alerts_before_update before update on ibvap.alerts
  for each row execute function ibvap.alerts_before_update();

create function ibvap.alerts_record_history() returns trigger
  language plpgsql
  security definer
  set search_path = ibvap, pg_temp
  as $$
begin
  if tg_op = 'INSERT'
     or (new.status, new.severity, new.escalation_level) is distinct from (old.status, old.severity, old.escalation_level) then
    insert into ibvap.alert_status_history
      (alert_id, from_status, to_status, from_severity, to_severity, from_escalation, to_escalation, actor_type, actor_id, note)
    values
      (new.id,
       case when tg_op = 'UPDATE' then old.status end, new.status,
       case when tg_op = 'UPDATE' then old.severity end, new.severity,
       case when tg_op = 'UPDATE' then old.escalation_level end, new.escalation_level,
       ibvap.current_actor_type(), ibvap.current_actor_id(), ibvap.ctx('note'));
  end if;
  return null;
end
$$;
create trigger alerts_history after insert or update on ibvap.alerts
  for each row execute function ibvap.alerts_record_history();

-- The API's write path for status changes: optimistic concurrency + optional note.
create function ibvap.transition_alert(p_id uuid, p_to text, p_expected_version integer, p_note text default null)
  returns ibvap.alerts
  language plpgsql
  as $$
declare
  r ibvap.alerts;
begin
  perform set_config('ibvap.note', coalesce(p_note, ''), true);
  update ibvap.alerts set status = p_to
   where id = p_id and version = p_expected_version
  returning * into r;
  perform set_config('ibvap.note', '', true);
  if r.id is null then
    if exists (select 1 from ibvap.alerts where id = p_id) then
      raise exception 'alert % changed since version %', p_id, p_expected_version using errcode = 'IB409';
    end if;
    raise exception 'alert % not found', p_id using errcode = 'P0002';
  end if;
  return r;
end
$$;

create function ibvap.escalate_alert(p_id uuid, p_severity text, p_expected_version integer, p_note text default null)
  returns ibvap.alerts
  language plpgsql
  as $$
declare
  r ibvap.alerts;
begin
  perform set_config('ibvap.note', coalesce(p_note, ''), true);
  update ibvap.alerts
     set severity = p_severity, escalation_level = least(escalation_level + 1, 5)
   where id = p_id and version = p_expected_version
  returning * into r;
  perform set_config('ibvap.note', '', true);
  if r.id is null then
    if exists (select 1 from ibvap.alerts where id = p_id) then
      raise exception 'alert % changed since version %', p_id, p_expected_version using errcode = 'IB409';
    end if;
    raise exception 'alert % not found', p_id using errcode = 'P0002';
  end if;
  return r;
end
$$;

-- Fan-out of one alert to one recipient on one channel.
create table ibvap.alert_deliveries (
  id              uuid primary key default gen_random_uuid(),
  alert_id        uuid not null references ibvap.alerts (id),
  channel         text not null check (channel in ('CONSOLE', 'SMS', 'PAGER', 'EMAIL', 'WEBHOOK')),
  -- A recipient reference (user id, group, endpoint name), never a raw phone number or secret.
  recipient       text not null check (length(recipient) between 1 and 200),
  idempotency_key text not null unique check (length(idempotency_key) between 8 and 300),
  status          text not null default 'QUEUED'
                  check (status in ('QUEUED', 'SENDING', 'DELIVERED', 'FAILED', 'CANCELLED')),
  attempts        smallint not null default 0 check (attempts between 0 and 20),
  last_error      text check (length(last_error) <= 1000),
  next_attempt_at timestamptz,
  delivered_at    timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  version         integer not null default 1,
  unique (alert_id, channel, recipient),
  check ((status = 'DELIVERED') = (delivered_at is not null)),
  check (status <> 'FAILED' or last_error is not null)
);
create index alert_deliveries_pending_idx on ibvap.alert_deliveries (next_attempt_at)
  where status in ('QUEUED', 'SENDING');
create trigger alert_deliveries_touch before update on ibvap.alert_deliveries
  for each row execute function ibvap.touch_row();

-- ---------------------------------------------------------------------------
-- Incidents
-- ---------------------------------------------------------------------------

create table ibvap.incidents (
  id                uuid primary key default gen_random_uuid(),
  code              text not null unique check (code ~ '^INC-[0-9]{4}-[0-9]{4,6}$'),
  source            text not null check (source in ('EDGE', 'OPERATOR', 'SYSTEM', 'DEMO')),
  site_id           uuid not null references ibvap.sites (id),
  status            text not null default 'NEW'
                    check (status in ('NEW', 'ACKNOWLEDGED', 'INVESTIGATING', 'RESOLVED', 'FALSE_POSITIVE')),
  risk_level        text not null check (risk_level in ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  risk_score        smallint not null check (risk_score between 0 and 100),
  threat_type       text not null check (length(threat_type) between 1 and 120),
  primary_camera_id uuid references ibvap.cameras (id),
  primary_track_id  uuid references ibvap.tracks (id),
  -- Explainability: the rule/zone/confidence reasons shown to the operator.
  ai_reasons        jsonb not null default '[]'::jsonb check (jsonb_typeof(ai_reasons) = 'array'),
  owner_id          uuid references ibvap.users (id),
  opened_at         timestamptz not null default now(),
  resolved_at       timestamptz,
  resolution        text check (length(resolution) <= 4000),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  version           integer not null default 1,
  constraint incidents_closed_stamped check (
    (status in ('RESOLVED', 'FALSE_POSITIVE')) = (resolved_at is not null)),
  constraint incidents_closed_reason check (
    status not in ('RESOLVED', 'FALSE_POSITIVE') or length(coalesce(resolution, '')) > 0)
);
create index incidents_queue_idx on ibvap.incidents (status, opened_at desc);
create index incidents_site_idx on ibvap.incidents (site_id, opened_at desc);
create index incidents_open_owner_idx on ibvap.incidents (owner_id)
  where status in ('NEW', 'ACKNOWLEDGED', 'INVESTIGATING');

create table ibvap.incident_status_transitions (
  from_status     text not null,
  to_status       text not null,
  permission_code text not null references ibvap.permissions (code),
  primary key (from_status, to_status)
);
insert into ibvap.incident_status_transitions (from_status, to_status, permission_code) values
  ('NEW',            'ACKNOWLEDGED',   'incidents.update'),
  ('NEW',            'INVESTIGATING',  'incidents.update'),
  ('ACKNOWLEDGED',   'INVESTIGATING',  'incidents.update'),
  ('NEW',            'FALSE_POSITIVE', 'incidents.resolve'),
  ('ACKNOWLEDGED',   'FALSE_POSITIVE', 'incidents.resolve'),
  ('INVESTIGATING',  'FALSE_POSITIVE', 'incidents.resolve'),
  ('INVESTIGATING',  'RESOLVED',       'incidents.resolve'),
  ('RESOLVED',       'INVESTIGATING',  'incidents.resolve'),  -- reopen
  ('FALSE_POSITIVE', 'INVESTIGATING',  'incidents.resolve');  -- reopen

create table ibvap.incident_status_history (
  id          bigint generated always as identity primary key,
  incident_id uuid not null references ibvap.incidents (id),
  from_status text,
  to_status   text not null,
  actor_type  text not null check (actor_type in ('USER', 'EDGE', 'SYSTEM')),
  actor_id    uuid,
  note        text check (length(note) <= 2000),
  at          timestamptz not null default now()
);
create index incident_status_history_incident_idx on ibvap.incident_status_history (incident_id, at);
create trigger incident_status_history_append_only before update or delete on ibvap.incident_status_history
  for each row execute function ibvap.reject_mutation();

create function ibvap.incidents_before_insert() returns trigger
  language plpgsql
  as $$
begin
  if new.code is null then
    new.code := ibvap.next_code('INC', new.opened_at);
  end if;
  -- People open incidents as NEW; only SYSTEM (imports, seeds) may insert other states.
  if ibvap.current_actor_type() = 'USER' then
    perform ibvap.require_permission('incidents.create');
    if new.status <> 'NEW' then
      raise exception 'incidents are opened as NEW' using errcode = 'IB422';
    end if;
  end if;
  return new;
end
$$;
create trigger incidents_before_insert before insert on ibvap.incidents
  for each row execute function ibvap.incidents_before_insert();

create function ibvap.incidents_before_update() returns trigger
  language plpgsql
  as $$
declare
  perm text;
begin
  if (new.code, new.source, new.site_id, new.opened_at) is distinct from (old.code, old.source, old.site_id, old.opened_at) then
    raise exception 'incident identity fields are immutable' using errcode = 'IB002';
  end if;
  if new.status is distinct from old.status then
    if ibvap.current_actor_type() = 'EDGE' then
      raise exception 'edge nodes cannot change incident status' using errcode = 'IB403';
    end if;
    select t.permission_code into perm
      from ibvap.incident_status_transitions t
     where t.from_status = old.status and t.to_status = new.status;
    if not found then
      raise exception 'illegal incident transition % -> %', old.status, new.status using errcode = 'IB001';
    end if;
    perform ibvap.require_permission(perm);
    if new.status in ('RESOLVED', 'FALSE_POSITIVE') then
      new.resolved_at := now();
    elsif old.status in ('RESOLVED', 'FALSE_POSITIVE') then
      new.resolved_at := null;
      new.resolution := null;
    end if;
  else
    new.resolved_at := old.resolved_at;
  end if;
  new.updated_at := now();
  new.version := old.version + 1;
  return new;
end
$$;
create trigger incidents_before_update before update on ibvap.incidents
  for each row execute function ibvap.incidents_before_update();

create function ibvap.incidents_record_history() returns trigger
  language plpgsql
  security definer
  set search_path = ibvap, pg_temp
  as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into ibvap.incident_status_history (incident_id, from_status, to_status, actor_type, actor_id, note)
    values (new.id, case when tg_op = 'UPDATE' then old.status end, new.status,
            ibvap.current_actor_type(), ibvap.current_actor_id(), ibvap.ctx('note'));
  end if;
  return null;
end
$$;
create trigger incidents_history after insert or update on ibvap.incidents
  for each row execute function ibvap.incidents_record_history();

create function ibvap.transition_incident(
  p_id uuid, p_to text, p_expected_version integer, p_note text default null, p_resolution text default null)
  returns ibvap.incidents
  language plpgsql
  as $$
declare
  r ibvap.incidents;
begin
  perform set_config('ibvap.note', coalesce(p_note, ''), true);
  update ibvap.incidents
     set status = p_to,
         resolution = case when p_to in ('RESOLVED', 'FALSE_POSITIVE') then p_resolution else resolution end
   where id = p_id and version = p_expected_version
  returning * into r;
  perform set_config('ibvap.note', '', true);
  if r.id is null then
    if exists (select 1 from ibvap.incidents where id = p_id) then
      raise exception 'incident % changed since version %', p_id, p_expected_version using errcode = 'IB409';
    end if;
    raise exception 'incident % not found', p_id using errcode = 'P0002';
  end if;
  return r;
end
$$;

-- An alert belongs to at most one incident, on the same site.
create table ibvap.incident_alerts (
  incident_id uuid not null references ibvap.incidents (id),
  alert_id    uuid not null unique references ibvap.alerts (id),
  linked_by   uuid references ibvap.users (id),
  linked_at   timestamptz not null default now(),
  primary key (incident_id, alert_id)
);

create function ibvap.incident_alerts_same_site() returns trigger
  language plpgsql
  as $$
begin
  if (select site_id from ibvap.incidents where id = new.incident_id)
     is distinct from (select site_id from ibvap.alerts where id = new.alert_id) then
    raise exception 'alert and incident belong to different sites' using errcode = 'IB422';
  end if;
  if ibvap.current_actor_type() = 'USER' then
    perform ibvap.require_permission('incidents.create');
    new.linked_by := ibvap.current_actor_id();
  end if;
  return new;
end
$$;
create trigger incident_alerts_check before insert on ibvap.incident_alerts
  for each row execute function ibvap.incident_alerts_same_site();
create trigger incident_alerts_append_only before update on ibvap.incident_alerts
  for each row execute function ibvap.reject_mutation();

-- Operator notes: append-only. Author is always the acting user, never a client field.
create table ibvap.incident_notes (
  id          uuid primary key default gen_random_uuid(),
  incident_id uuid not null references ibvap.incidents (id),
  author_id   uuid references ibvap.users (id),
  author_type text not null check (author_type in ('USER', 'SYSTEM')),
  body        text not null check (length(btrim(body)) between 1 and 10000),
  created_at  timestamptz not null default now(),
  check ((author_type = 'USER') = (author_id is not null))
);
create index incident_notes_incident_idx on ibvap.incident_notes (incident_id, created_at);

create function ibvap.incident_notes_stamp_author() returns trigger
  language plpgsql
  as $$
begin
  if ibvap.current_actor_type() = 'USER' then
    perform ibvap.require_permission('incidents.note');
    new.author_type := 'USER';
    new.author_id := ibvap.current_actor_id();
  elsif ibvap.current_actor_type() = 'SYSTEM' then
    new.author_type := coalesce(new.author_type, 'SYSTEM');
  else
    raise exception 'edge nodes cannot write incident notes' using errcode = 'IB403';
  end if;
  new.created_at := now();
  return new;
end
$$;
create trigger incident_notes_stamp before insert on ibvap.incident_notes
  for each row execute function ibvap.incident_notes_stamp_author();
create trigger incident_notes_append_only before update or delete on ibvap.incident_notes
  for each row execute function ibvap.reject_mutation();
