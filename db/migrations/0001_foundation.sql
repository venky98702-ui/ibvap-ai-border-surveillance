-- 0001_foundation
-- Schema, group roles, request context, shared helpers.
-- See docs/adr/0005-database-conventions.md.

create schema if not exists ibvap;
comment on schema ibvap is
  'IBVAP operational data. Person detection, tracking and zone/behaviour events only. '
  'Facial recognition, biometric identification, face matching and identity profiling are out of scope '
  'and must not be added (ADR 0007).';

-- Group roles. Login users are created by infrastructure and granted one of these.
-- NOLOGIN: these roles hold privileges; they never authenticate directly.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'ibvap_app') then
    create role ibvap_app nologin;          -- the FastAPI service and worker
  end if;
  if not exists (select 1 from pg_roles where rolname = 'ibvap_readonly') then
    create role ibvap_readonly nologin;     -- reporting / analytics replicas
  end if;
end
$$;

grant usage on schema ibvap to ibvap_app, ibvap_readonly;

-- ---------------------------------------------------------------------------
-- Request context
--
-- The API sets these per transaction with set_config(..., true) (SET LOCAL):
--   ibvap.actor_type  USER | EDGE | SYSTEM
--   ibvap.actor_id    users.id (USER) or edge_nodes.id (EDGE)
--   ibvap.request_id  correlation id from the HTTP request
--   ibvap.ip          client address
--   ibvap.note        optional free text attached to a status transition
--
-- Row-level security, permission checks and audit attribution all read from here.
-- The database trusts the API to set them; RLS is defence in depth against API
-- query bugs, not against a compromised API (ADR 0004).
-- ---------------------------------------------------------------------------

create function ibvap.ctx(key text) returns text
  language sql stable
  as $$ select nullif(current_setting('ibvap.' || key, true), '') $$;

create function ibvap.current_actor_type() returns text
  language sql stable
  as $$ select coalesce(ibvap.ctx('actor_type'), 'SYSTEM') $$;

create function ibvap.current_actor_id() returns uuid
  language sql stable
  as $$ select ibvap.ctx('actor_id')::uuid $$;

-- ---------------------------------------------------------------------------
-- Error codes raised by IBVAP triggers (mapped to HTTP in contracts/README.md)
--   IB001 illegal status transition      -> 409
--   IB002 immutable field changed         -> 409
--   IB003 append-only table modified      -> 409 (should never reach a client)
--   IB004 legal hold prevents deletion    -> 409
--   IB403 permission denied                -> 403
--   IB409 version conflict (If-Match)      -> 412
--   IB422 business rule violated           -> 422
-- ---------------------------------------------------------------------------

-- updated_at + optimistic-concurrency version on every mutable table.
create function ibvap.touch_row() returns trigger
  language plpgsql
  as $$
begin
  new.updated_at := now();
  new.version := old.version + 1;
  return new;
end
$$;

-- Generic guard for append-only tables (history, notes, custody, audit).
create function ibvap.reject_mutation() returns trigger
  language plpgsql
  as $$
begin
  raise exception '% is append-only (% rejected)', tg_table_name, tg_op
    using errcode = 'IB003';
end
$$;

-- Yearly human-readable codes: INC-2026-0001, EVD-2026-0001.
-- Row lock on the counter serialises concurrent callers without gaps or duplicates.
create table ibvap.code_counters (
  prefix     text     not null check (prefix ~ '^[A-Z]{3}$'),
  year       smallint not null check (year between 2000 and 2999),
  last_value integer  not null default 0 check (last_value >= 0),
  primary key (prefix, year)
);

create function ibvap.next_code(p_prefix text, p_at timestamptz) returns text
  language plpgsql
  security definer
  set search_path = ibvap, pg_temp
  as $$
declare
  y smallint := extract(year from p_at at time zone 'UTC');
  n integer;
begin
  insert into ibvap.code_counters (prefix, year, last_value)
  values (p_prefix, y, 1)
  on conflict (prefix, year) do update set last_value = ibvap.code_counters.last_value + 1
  returning last_value into n;
  return format('%s-%s-%s', p_prefix, y, lpad(n::text, 4, '0'));
end
$$;

-- Monthly range partitions for high-volume time-series tables.
-- Creates partitions for [from_month, from_month + months) if missing.
create function ibvap.ensure_monthly_partitions(parent regclass, from_month date, months integer)
  returns integer
  language plpgsql
  as $$
declare
  i integer;
  start_d date;
  end_d date;
  part_name text;
  created integer := 0;
  base text := split_part(parent::text, '.', 2);
begin
  if base = '' then base := parent::text; end if;
  for i in 0 .. months - 1 loop
    start_d := (date_trunc('month', from_month) + make_interval(months => i))::date;
    end_d := (start_d + interval '1 month')::date;
    part_name := format('%s_y%sm%s', base, to_char(start_d, 'YYYY'), to_char(start_d, 'MM'));
    if to_regclass('ibvap.' || part_name) is null then
      execute format('create table ibvap.%I partition of %s for values from (%L) to (%L)',
                     part_name, parent, start_d, end_d);
      created := created + 1;
    end if;
  end loop;
  return created;
end
$$;
