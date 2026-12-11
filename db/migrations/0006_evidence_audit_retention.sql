-- 0006_evidence_audit_retention
-- Evidence + chain of custody, legal holds, configurable retention,
-- tamper-evident audit log, and infrastructure tables for idempotency and jobs.

-- ---------------------------------------------------------------------------
-- Evidence
-- ---------------------------------------------------------------------------

create table ibvap.evidence (
  id                  uuid primary key default gen_random_uuid(),
  code                text not null unique check (code ~ '^EVD-[0-9]{4}-[0-9]{4,6}$'),
  source              text not null check (source in ('EDGE', 'OPERATOR', 'SYSTEM', 'DEMO')),
  site_id             uuid not null references ibvap.sites (id),
  incident_id         uuid references ibvap.incidents (id),
  camera_id           uuid not null references ibvap.cameras (id),
  track_id            uuid references ibvap.tracks (id),
  kind                text not null check (kind in ('SNAPSHOT', 'CLIP')),
  storage_bucket      text not null check (storage_bucket ~ '^[a-z0-9][a-z0-9.-]{2,62}$'),
  storage_key         text not null check (length(storage_key) between 1 and 1024),
  -- SHA-256 of the object, computed on the edge node at capture time.
  sha256              char(64) not null check (sha256 ~ '^[0-9a-f]{64}$'),
  bytes               bigint not null check (bytes > 0),
  mime_type           text not null check (mime_type in ('image/jpeg', 'image/png', 'video/mp4')),
  captured_at         timestamptz not null,
  uploaded_at         timestamptz,
  -- Server-side re-hash of the stored object (Phase 5F).
  verification_status text not null default 'PENDING' check (verification_status in ('PENDING', 'VERIFIED', 'MISMATCH')),
  verified_at         timestamptz,
  review_status       text not null default 'PENDING' check (review_status in ('PENDING', 'VERIFIED', 'FLAGGED')),
  reviewed_by         uuid references ibvap.users (id),
  reviewed_at         timestamptz,
  -- Retention tombstone: the stored object was destroyed; this row, its hash and its
  -- chain of custody are kept. Set only by ibvap.purge_evidence().
  purged_at           timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  version             integer not null default 1,
  unique (storage_bucket, storage_key),
  check ((kind = 'SNAPSHOT') = (mime_type in ('image/jpeg', 'image/png'))),
  check ((verification_status = 'PENDING') = (verified_at is null)),
  check ((review_status = 'PENDING') = (reviewed_at is null))
);
create index evidence_incident_idx on ibvap.evidence (incident_id);
create index evidence_site_idx on ibvap.evidence (site_id, captured_at desc);
create index evidence_sha256_idx on ibvap.evidence (sha256);

create function ibvap.evidence_before_insert() returns trigger
  language plpgsql
  as $$
begin
  if new.code is null then
    new.code := ibvap.next_code('EVD', new.captured_at);
  end if;
  return new;
end
$$;
create trigger evidence_before_insert before insert on ibvap.evidence
  for each row execute function ibvap.evidence_before_insert();

-- What was captured, where it is stored and its hash can never change.
create function ibvap.evidence_before_update() returns trigger
  language plpgsql
  as $$
begin
  if (new.code, new.source, new.site_id, new.camera_id, new.track_id, new.kind, new.storage_bucket,
      new.storage_key, new.sha256, new.bytes, new.mime_type, new.captured_at)
     is distinct from
     (old.code, old.source, old.site_id, old.camera_id, old.track_id, old.kind, old.storage_bucket,
      old.storage_key, old.sha256, old.bytes, old.mime_type, old.captured_at) then
    raise exception 'evidence integrity fields are immutable' using errcode = 'IB002';
  end if;
  if old.incident_id is not null and new.incident_id is distinct from old.incident_id then
    raise exception 'evidence cannot be moved to another incident' using errcode = 'IB002';
  end if;
  if old.purged_at is not null and new.purged_at is distinct from old.purged_at then
    raise exception 'purged evidence cannot be restored' using errcode = 'IB002';
  end if;
  if new.purged_at is distinct from old.purged_at and ibvap.current_actor_type() <> 'SYSTEM' then
    raise exception 'evidence is purged only by the retention job' using errcode = 'IB403';
  end if;
  if (new.review_status, new.reviewed_by) is distinct from (old.review_status, old.reviewed_by)
     and ibvap.current_actor_type() = 'USER' then
    perform ibvap.require_permission('evidence.review');
    new.reviewed_by := ibvap.current_actor_id();
    new.reviewed_at := case when new.review_status = 'PENDING' then null else now() end;
  end if;
  new.updated_at := now();
  new.version := old.version + 1;
  return new;
end
$$;
create trigger evidence_before_update before update on ibvap.evidence
  for each row execute function ibvap.evidence_before_update();

create table ibvap.evidence_custody_events (
  id          bigint generated always as identity primary key,
  evidence_id uuid not null references ibvap.evidence (id),
  action      text not null check (action in (
                'CAPTURED', 'UPLOADED', 'VERIFIED', 'VERIFICATION_FAILED', 'VIEWED',
                'DOWNLOAD_URL_ISSUED', 'EXPORTED', 'LEGAL_HOLD_PLACED', 'LEGAL_HOLD_RELEASED',
                'RETENTION_DELETED')),
  actor_type  text not null check (actor_type in ('USER', 'EDGE', 'SYSTEM')),
  actor_id    uuid,
  ip          inet,
  user_agent  text check (length(user_agent) <= 500),
  detail      jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  at          timestamptz not null default now()
);
create index evidence_custody_evidence_idx on ibvap.evidence_custody_events (evidence_id, at);
create trigger evidence_custody_append_only before update or delete on ibvap.evidence_custody_events
  for each row execute function ibvap.reject_mutation();

-- API write path for custody (actor and ip come from the request context, not the caller).
create function ibvap.record_custody(p_evidence uuid, p_action text, p_detail jsonb default '{}'::jsonb)
  returns bigint
  language plpgsql
  security definer
  set search_path = ibvap, pg_temp
  as $$
declare
  new_id bigint;
begin
  if p_action in ('VIEWED', 'DOWNLOAD_URL_ISSUED', 'EXPORTED') and ibvap.current_actor_type() = 'USER' then
    perform ibvap.require_permission(case p_action when 'VIEWED' then 'evidence.read' else 'evidence.download' end);
  end if;
  insert into ibvap.evidence_custody_events (evidence_id, action, actor_type, actor_id, ip, user_agent, detail)
  values (p_evidence, p_action, ibvap.current_actor_type(), ibvap.current_actor_id(),
          ibvap.ctx('ip')::inet, ibvap.ctx('user_agent'), coalesce(p_detail, '{}'::jsonb))
  returning id into new_id;
  return new_id;
end
$$;

-- ---------------------------------------------------------------------------
-- Legal holds
-- ---------------------------------------------------------------------------

create table ibvap.legal_holds (
  id             uuid primary key default gen_random_uuid(),
  incident_id    uuid references ibvap.incidents (id),
  evidence_id    uuid references ibvap.evidence (id),
  reason         text not null check (length(btrim(reason)) between 3 and 2000),
  -- External reference (case number, court order). Required: holds must be justified.
  authority_ref  text not null check (length(btrim(authority_ref)) between 1 and 200),
  placed_by      uuid references ibvap.users (id),
  placed_at      timestamptz not null default now(),
  released_by    uuid references ibvap.users (id),
  released_at    timestamptz,
  release_reason text check (length(release_reason) <= 2000),
  updated_at     timestamptz not null default now(),
  version        integer not null default 1,
  check (num_nonnulls(incident_id, evidence_id) = 1),
  check ((released_at is null) = (release_reason is null))
);
create index legal_holds_active_incident_idx on ibvap.legal_holds (incident_id) where released_at is null;
create index legal_holds_active_evidence_idx on ibvap.legal_holds (evidence_id) where released_at is null;

create function ibvap.legal_holds_guard() returns trigger
  language plpgsql
  as $$
begin
  if ibvap.current_actor_type() = 'USER' then
    perform ibvap.require_permission('evidence.legal_hold');
  elsif ibvap.current_actor_type() = 'EDGE' then
    raise exception 'edge nodes cannot manage legal holds' using errcode = 'IB403';
  end if;
  if tg_op = 'INSERT' then
    new.placed_by := case when ibvap.current_actor_type() = 'USER' then ibvap.current_actor_id() end;
    new.placed_at := now();
    if new.released_at is not null then
      raise exception 'a hold cannot be created already released' using errcode = 'IB422';
    end if;
    return new;
  end if;
  -- Update: the only permitted change is releasing an active hold, once.
  if old.released_at is not null then
    raise exception 'released holds are final' using errcode = 'IB002';
  end if;
  if (new.incident_id, new.evidence_id, new.reason, new.authority_ref, new.placed_by, new.placed_at)
     is distinct from (old.incident_id, old.evidence_id, old.reason, old.authority_ref, old.placed_by, old.placed_at) then
    raise exception 'legal hold terms are immutable' using errcode = 'IB002';
  end if;
  new.released_by := case when ibvap.current_actor_type() = 'USER' then ibvap.current_actor_id() end;
  new.released_at := coalesce(new.released_at, now());
  new.updated_at := now();
  new.version := old.version + 1;
  return new;
end
$$;
create trigger legal_holds_guard before insert or update on ibvap.legal_holds
  for each row execute function ibvap.legal_holds_guard();
create trigger legal_holds_no_delete before delete on ibvap.legal_holds
  for each row execute function ibvap.reject_mutation();

create function ibvap.is_under_legal_hold(p_evidence uuid) returns boolean
  language sql stable
  security definer
  set search_path = ibvap, pg_temp
  as $$
  select exists (
    select 1 from ibvap.legal_holds h
    join ibvap.evidence e on e.id = p_evidence
    where h.released_at is null
      and (h.evidence_id = e.id or (e.incident_id is not null and h.incident_id = e.incident_id)))
$$;

create function ibvap.evidence_before_delete() returns trigger
  language plpgsql
  as $$
begin
  if ibvap.is_under_legal_hold(old.id) then
    raise exception 'evidence % is under legal hold', old.code using errcode = 'IB004';
  end if;
  -- Only the retention job (SYSTEM) deletes evidence, never an operator.
  if ibvap.current_actor_type() <> 'SYSTEM' then
    raise exception 'evidence is deleted only by the retention job' using errcode = 'IB403';
  end if;
  return old;
end
$$;
create trigger evidence_before_delete before delete on ibvap.evidence
  for each row execute function ibvap.evidence_before_delete();

-- ---------------------------------------------------------------------------
-- Retention policies: configuration, not code.
-- Every value ships PROVISIONAL. Approval requires who approved and a reference.
-- ---------------------------------------------------------------------------

create table ibvap.retention_policies (
  data_class        text primary key check (data_class in (
                      'VIDEO_CLIP_UNLINKED', 'EVIDENCE_SNAPSHOT_UNLINKED', 'EVIDENCE_INCIDENT',
                      'DETECTION_OBSERVATION', 'DETECTION_EVENT', 'CAMERA_HEALTH', 'SYSTEM_EVENT',
                      'ALERT', 'INCIDENT', 'AUDIT')),
  description       text not null,
  -- null = keep indefinitely.
  retain_days       integer check (retain_days between 1 and 36500),
  action            text not null check (action in ('DELETE', 'ARCHIVE')),
  approval_status   text not null default 'PROVISIONAL' check (approval_status in ('PROVISIONAL', 'APPROVED')),
  approved_by       text,
  approval_reference text,
  approved_at       timestamptz,
  updated_at        timestamptz not null default now(),
  version           integer not null default 1,
  constraint retention_approval_complete check (
    approval_status = 'PROVISIONAL'
    or (approved_by is not null and approval_reference is not null and approved_at is not null)),
  -- The audit log is never deleted by the application, whatever the configuration says.
  constraint retention_audit_never_deleted check (data_class <> 'AUDIT' or action = 'ARCHIVE')
);
create trigger retention_policies_touch before update on ibvap.retention_policies
  for each row execute function ibvap.touch_row();

create function ibvap.retention_policies_guard() returns trigger
  language plpgsql
  as $$
begin
  if ibvap.current_actor_type() = 'USER' then
    perform ibvap.require_permission('retention.manage');
  end if;
  -- Any change to the period or action resets approval: a changed value is unapproved.
  if tg_op = 'UPDATE' and (new.retain_days, new.action) is distinct from (old.retain_days, old.action)
     and new.approval_status = 'APPROVED' and old.approval_status = 'APPROVED'
     and (new.approval_reference is not distinct from old.approval_reference) then
    new.approval_status := 'PROVISIONAL';
    new.approved_by := null; new.approval_reference := null; new.approved_at := null;
  end if;
  return new;
end
$$;
create trigger retention_policies_guard before insert or update on ibvap.retention_policies
  for each row execute function ibvap.retention_policies_guard();

-- PROVISIONAL defaults, pending approval by the operating authority. Not final values.
insert into ibvap.retention_policies (data_class, description, retain_days, action) values
  ('VIDEO_CLIP_UNLINKED',        'Clips not attached to an incident',                     30,   'DELETE'),
  ('EVIDENCE_SNAPSHOT_UNLINKED', 'Snapshots not attached to an incident',                 30,   'DELETE'),
  ('EVIDENCE_INCIDENT',          'Evidence attached to an incident (legal holds override)', 2555, 'ARCHIVE'),
  ('DETECTION_OBSERVATION',      'Sampled track positions',                               30,   'DELETE'),
  ('DETECTION_EVENT',            'Tracks and zone events not linked to an alert',         180,  'DELETE'),
  ('CAMERA_HEALTH',              'Camera health events',                                  90,   'DELETE'),
  ('SYSTEM_EVENT',               'Platform system events',                                90,   'DELETE'),
  ('ALERT',                      'Alerts, deliveries and status history',                 2555, 'ARCHIVE'),
  ('INCIDENT',                   'Incidents, notes and status history',                   2555, 'ARCHIVE'),
  ('AUDIT',                      'Audit log (never deleted by the application)',          2555, 'ARCHIVE');

-- Evidence the retention job may act on now: past its period and not under any legal hold.
create function ibvap.evidence_due_for_retention(p_as_of timestamptz default now())
  returns table (evidence_id uuid, code text, data_class text, action text)
  language sql stable
  security definer
  set search_path = ibvap, pg_temp
  as $$
  select e.id, e.code, p.data_class, p.action
  from ibvap.evidence e
  join ibvap.retention_policies p on p.data_class = case
       when e.incident_id is not null then 'EVIDENCE_INCIDENT'
       when e.kind = 'CLIP' then 'VIDEO_CLIP_UNLINKED'
       else 'EVIDENCE_SNAPSHOT_UNLINKED' end
  where p.retain_days is not null
    and e.purged_at is null
    and e.captured_at < p_as_of - make_interval(days => p.retain_days)
    and not ibvap.is_under_legal_hold(e.id)
$$;

-- The retention job's only way to act on evidence. The worker deletes the stored
-- object first, then calls this to tombstone the row and record custody.
-- Rows are never deleted: the hash and chain of custody outlive the media.
create function ibvap.purge_evidence(p_id uuid, p_as_of timestamptz default now())
  returns timestamptz
  language plpgsql
  security definer
  set search_path = ibvap, pg_temp
  as $$
declare
  policy_class text;
begin
  if ibvap.current_actor_type() <> 'SYSTEM' then
    raise exception 'evidence is purged only by the retention job' using errcode = 'IB403';
  end if;
  if ibvap.is_under_legal_hold(p_id) then
    raise exception 'evidence % is under legal hold', p_id using errcode = 'IB004';
  end if;
  select d.data_class into policy_class from ibvap.evidence_due_for_retention(p_as_of) d where d.evidence_id = p_id;
  if policy_class is null then
    raise exception 'evidence % is not due for retention', p_id using errcode = 'IB422';
  end if;
  update ibvap.evidence set purged_at = now() where id = p_id;
  perform ibvap.record_custody(p_id, 'RETENTION_DELETED', jsonb_build_object('policy', policy_class, 'as_of', p_as_of));
  return now();
end
$$;

-- ---------------------------------------------------------------------------
-- Audit log: append-only, hash-chained.
-- ---------------------------------------------------------------------------

create table ibvap.audit_log (
  id          bigint generated always as identity primary key,
  -- Position in the hash chain. Assigned under a lock in commit order, so it is
  -- gap-free and ordered even when identity values are not.
  chain_seq   bigint not null unique,
  at          timestamptz not null default clock_timestamp(),
  actor_type  text not null check (actor_type in ('USER', 'EDGE', 'SYSTEM')),
  actor_id    uuid,
  action      text not null check (action ~ '^[a-z_]+\.[a-z_.]+$'),
  entity_type text not null check (length(entity_type) between 1 and 60),
  entity_id   text,
  before      jsonb,
  after       jsonb,
  request_id  text,
  ip          inet,
  prev_hash   char(64) not null check (prev_hash ~ '^[0-9a-f]{64}$'),
  row_hash    char(64) not null check (row_hash ~ '^[0-9a-f]{64}$')
);
create index audit_log_entity_idx on ibvap.audit_log (entity_type, entity_id, at desc);
create index audit_log_actor_idx on ibvap.audit_log (actor_id, at desc);
create index audit_log_at_brin on ibvap.audit_log using brin (at);

create function ibvap.audit_row_hash(a ibvap.audit_log) returns char(64)
  language sql immutable
  as $$
  select encode(sha256(convert_to(concat_ws('|',
    a.prev_hash, a.chain_seq::text, to_char(a.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    a.actor_type, coalesce(a.actor_id::text, ''), a.action, a.entity_type, coalesce(a.entity_id, ''),
    coalesce(a.before::text, ''), coalesce(a.after::text, ''), coalesce(a.request_id, ''),
    coalesce(host(a.ip), '')), 'UTF8')), 'hex')::char(64)
$$;

create function ibvap.audit_log_chain() returns trigger
  language plpgsql
  as $$
declare
  last_seq bigint;
  last_hash char(64);
begin
  -- Serialise chain extension. Held to end of transaction.
  perform pg_advisory_xact_lock(hashtext('ibvap.audit_log.chain'));
  select chain_seq, row_hash into last_seq, last_hash
    from ibvap.audit_log order by chain_seq desc limit 1;
  new.chain_seq := coalesce(last_seq, 0) + 1;
  new.prev_hash := coalesce(last_hash, repeat('0', 64));
  new.at := clock_timestamp();
  new.row_hash := ibvap.audit_row_hash(new);
  return new;
end
$$;
create trigger audit_log_chain before insert on ibvap.audit_log
  for each row execute function ibvap.audit_log_chain();
create trigger audit_log_append_only before update or delete on ibvap.audit_log
  for each row execute function ibvap.reject_mutation();
create trigger audit_log_no_truncate before truncate on ibvap.audit_log
  for each statement execute function ibvap.reject_mutation();

-- Recompute the chain. Returns ok=false and the first broken position on tampering.
create function ibvap.verify_audit_chain()
  returns table (ok boolean, rows_checked bigint, first_bad_seq bigint)
  language plpgsql stable
  security definer
  set search_path = ibvap, pg_temp
  as $$
declare
  r ibvap.audit_log;
  expected_prev char(64) := repeat('0', 64);
  expected_seq bigint := 1;
  n bigint := 0;
begin
  for r in select * from ibvap.audit_log order by chain_seq loop
    n := n + 1;
    if r.chain_seq <> expected_seq or r.prev_hash <> expected_prev or r.row_hash <> ibvap.audit_row_hash(r) then
      return query select false, n, r.chain_seq;
      return;
    end if;
    expected_prev := r.row_hash;
    expected_seq := expected_seq + 1;
  end loop;
  return query select true, n, null::bigint;
end
$$;

-- Semantic audit entries written by the API (e.g. video.view, evidence.download).
create function ibvap.audit(p_action text, p_entity_type text, p_entity_id text, p_detail jsonb default null)
  returns bigint
  language plpgsql
  security definer
  set search_path = ibvap, pg_temp
  as $$
declare
  new_id bigint;
begin
  insert into ibvap.audit_log (actor_type, actor_id, action, entity_type, entity_id, after, request_id, ip)
  values (ibvap.current_actor_type(), ibvap.current_actor_id(), p_action, p_entity_type, p_entity_id,
          p_detail, ibvap.ctx('request_id'), ibvap.ctx('ip')::inet)
  returning id into new_id;
  return new_id;
end
$$;

-- Automatic before/after audit of every important table.
create function ibvap.audit_row_change() returns trigger
  language plpgsql
  security definer
  set search_path = ibvap, pg_temp
  as $$
declare
  b jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  a jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  eid text;
begin
  if tg_op = 'UPDATE' and b - 'updated_at' - 'version' = a - 'updated_at' - 'version' then
    return null;  -- no meaningful change
  end if;
  eid := coalesce(a ->> 'id', b ->> 'id', a ->> 'code', b ->> 'code', a ->> 'data_class', b ->> 'data_class',
                  concat_ws(':', coalesce(a, b) ->> 'user_id', coalesce(a, b) ->> 'role_code', coalesce(a, b) ->> 'site_id',
                                 coalesce(a, b) ->> 'incident_id', coalesce(a, b) ->> 'alert_id'));
  insert into ibvap.audit_log (actor_type, actor_id, action, entity_type, entity_id, before, after, request_id, ip)
  values (ibvap.current_actor_type(), ibvap.current_actor_id(),
          tg_table_name || '.' || lower(tg_op), tg_table_name, eid, b, a,
          ibvap.ctx('request_id'), ibvap.ctx('ip')::inet);
  return null;
end
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'sites', 'users', 'user_roles', 'user_site_scopes', 'edge_nodes', 'cameras', 'zones',
    'alerts', 'alert_deliveries', 'incidents', 'incident_alerts', 'incident_notes',
    'evidence', 'legal_holds', 'retention_policies'] loop
    execute format('create trigger %I after insert or update or delete on ibvap.%I
                    for each row execute function ibvap.audit_row_change()', t || '_audit', t);
  end loop;
end
$$;

-- ---------------------------------------------------------------------------
-- Idempotency and jobs
-- ---------------------------------------------------------------------------

-- Every edge event is applied at most once.
create table ibvap.edge_event_receipts (
  edge_node_id uuid not null references ibvap.edge_nodes (id),
  event_id     uuid not null,
  kind         text not null check (kind in ('track.upsert', 'zone.event', 'alert.raise', 'camera.health', 'evidence.captured')),
  received_at  timestamptz not null default now(),
  primary key (edge_node_id, event_id)
);
create index edge_event_receipts_received_brin on ibvap.edge_event_receipts using brin (received_at);

-- Operator write requests carrying an Idempotency-Key replay the stored response.
create table ibvap.api_idempotency_keys (
  actor_id            uuid not null,
  key                 text not null check (length(key) between 8 and 200),
  -- SHA-256 of method + path + body; reusing a key with a different request is rejected.
  request_fingerprint char(64) not null check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  status_code         smallint check (status_code between 100 and 599),
  response            jsonb,
  created_at          timestamptz not null default now(),
  expires_at          timestamptz not null default now() + interval '24 hours',
  primary key (actor_id, key),
  check (expires_at > created_at)
);
create index api_idempotency_keys_expiry_idx on ibvap.api_idempotency_keys (expires_at);

-- Transactional outbox for the worker (alert fan-out, retention, verification).
create table ibvap.outbox (
  id           bigint generated always as identity primary key,
  kind         text not null check (kind ~ '^[a-z]+\.[a-z_]+$'),
  payload      jsonb not null check (jsonb_typeof(payload) = 'object'),
  dedupe_key   text unique check (length(dedupe_key) between 1 and 300),
  run_after    timestamptz not null default now(),
  attempts     smallint not null default 0 check (attempts >= 0),
  max_attempts smallint not null default 8 check (max_attempts between 1 and 50),
  locked_until timestamptz,
  last_error   text check (length(last_error) <= 2000),
  created_at   timestamptz not null default now(),
  completed_at timestamptz,
  check (attempts <= max_attempts)
);
create index outbox_ready_idx on ibvap.outbox (run_after) where completed_at is null;

create table ibvap.notification_subscriptions (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references ibvap.users (id) on delete cascade,
  channel       text not null check (channel in ('CONSOLE', 'SMS', 'PAGER', 'EMAIL')),
  min_severity  text not null references ibvap.severities (code),
  site_id       uuid references ibvap.sites (id),
  -- Reference to a contact held in Keycloak user attributes / a directory. Not a phone number.
  contact_ref   text check (length(contact_ref) <= 200),
  created_at    timestamptz not null default now(),
  unique nulls not distinct (user_id, channel, site_id)
);
