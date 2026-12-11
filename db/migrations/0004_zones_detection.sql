-- 0004_zones_detection
-- Virtual zones (versioned), tracked objects, sampled observations, zone events.
--
-- Scope (ADR 0007): object class, position, confidence, zone membership and
-- dwell time only. No face crops, embeddings, biometric templates or identities.

-- A polygon is a JSON array of 3..64 points {x, y} normalised to 0..1 of the frame.
create function ibvap.valid_polygon(p jsonb) returns boolean
  language sql immutable
  as $$
  select jsonb_typeof(p) = 'array'
     and jsonb_array_length(p) between 3 and 64
     and not exists (
       select 1 from jsonb_array_elements(p) pt
       -- CASE fixes evaluation order: never cast a non-number.
       where case
               when jsonb_typeof(pt) <> 'object' then true
               when jsonb_typeof(pt -> 'x') is distinct from 'number'
                 or jsonb_typeof(pt -> 'y') is distinct from 'number' then true
               else (pt ->> 'x')::numeric not between 0 and 1
                 or (pt ->> 'y')::numeric not between 0 and 1
             end)
$$;

-- A bounding box {x, y, w, h}, normalised 0..1, inside the frame.
create function ibvap.valid_bbox(b jsonb) returns boolean
  language sql immutable
  as $$
  select case
    when jsonb_typeof(b) is distinct from 'object' then false
    when jsonb_typeof(b -> 'x') is distinct from 'number' or jsonb_typeof(b -> 'y') is distinct from 'number'
      or jsonb_typeof(b -> 'w') is distinct from 'number' or jsonb_typeof(b -> 'h') is distinct from 'number' then false
    else (b ->> 'x')::numeric >= 0 and (b ->> 'y')::numeric >= 0
     and (b ->> 'w')::numeric > 0 and (b ->> 'h')::numeric > 0
     and (b ->> 'x')::numeric + (b ->> 'w')::numeric <= 1.0001
     and (b ->> 'y')::numeric + (b ->> 'h')::numeric <= 1.0001
  end
$$;

create table ibvap.zones (
  id             uuid primary key default gen_random_uuid(),
  camera_id      uuid not null references ibvap.cameras (id),
  name           text not null check (length(name) between 1 and 80),
  type           text not null check (type in ('SAFE', 'WARNING', 'RESTRICTED', 'CRITICAL')),
  polygon        jsonb not null check (ibvap.valid_polygon(polygon)),
  risk_weight    smallint not null check (risk_weight between 1 and 10),
  -- Dwell time that raises a LOITER event; null disables loitering detection for the zone.
  loiter_seconds integer check (loiter_seconds between 5 and 86400),
  active         boolean not null default true,
  created_by     uuid references ibvap.users (id),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  version        integer not null default 1,
  unique (camera_id, name)
);
create index zones_camera_active_idx on ibvap.zones (camera_id) where active;
create trigger zones_touch before update on ibvap.zones for each row execute function ibvap.touch_row();

-- Every zone version is kept: alerts reference the zone, and investigators need
-- the geometry that was in force when the alert fired.
create table ibvap.zone_versions (
  zone_id     uuid not null references ibvap.zones (id),
  version     integer not null,
  snapshot    jsonb not null,
  changed_by  uuid references ibvap.users (id),
  changed_at  timestamptz not null default now(),
  primary key (zone_id, version)
);
create trigger zone_versions_append_only before update or delete on ibvap.zone_versions
  for each row execute function ibvap.reject_mutation();

create function ibvap.snapshot_zone() returns trigger
  language plpgsql
  security definer
  set search_path = ibvap, pg_temp
  as $$
begin
  insert into ibvap.zone_versions (zone_id, version, snapshot, changed_by)
  values (new.id, new.version, to_jsonb(new) - 'created_at' - 'updated_at',
          case when ibvap.current_actor_type() = 'USER' then ibvap.current_actor_id() end);
  return null;
end
$$;
create trigger zones_snapshot after insert or update on ibvap.zones
  for each row execute function ibvap.snapshot_zone();

-- One row per tracked object, maintained by the edge node.
create table ibvap.tracks (
  id             uuid primary key default gen_random_uuid(),
  camera_id      uuid not null references ibvap.cameras (id),
  -- The edge tracker's id ("P-021"). Trackers reuse ids, so it is unique per first_seen_at.
  edge_track_id  text not null check (edge_track_id ~ '^[A-Z]{1,3}-[0-9]{1,6}$'),
  object_class   text not null check (object_class in
                   ('person', 'car', 'motorcycle', 'bus', 'truck', 'bicycle', 'animal', 'unknown')),
  status         text not null default 'ACTIVE' check (status in ('ACTIVE', 'LOST', 'CLOSED')),
  current_zone_id uuid references ibvap.zones (id),
  max_confidence real not null check (max_confidence between 0 and 1),
  risk_level     text not null default 'LOW' check (risk_level in ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  threat_score   smallint check (threat_score between 0 and 100),
  model_name     text not null check (length(model_name) between 1 and 80),
  model_version  text not null check (length(model_version) between 1 and 80),
  source         text not null check (source in ('EDGE', 'DEMO')),
  first_seen_at  timestamptz not null,
  last_seen_at   timestamptz not null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  version        integer not null default 1,
  unique (camera_id, edge_track_id, first_seen_at),
  check (last_seen_at >= first_seen_at)
);
create index tracks_active_idx on ibvap.tracks (camera_id, last_seen_at desc) where status = 'ACTIVE';
create trigger tracks_touch before update on ibvap.tracks for each row execute function ibvap.touch_row();

-- Sampled positions (not every frame). Highest-volume table: monthly partitions,
-- provisional 30-day retention (DETECTION_OBSERVATION).
create table ibvap.track_observations (
  id          bigint generated always as identity,
  track_id    uuid not null references ibvap.tracks (id),
  observed_at timestamptz not null,
  bbox        jsonb not null check (ibvap.valid_bbox(bbox)),
  confidence  real not null check (confidence between 0 and 1),
  zone_id     uuid references ibvap.zones (id),
  primary key (id, observed_at)
) partition by range (observed_at);
create table ibvap.track_observations_default partition of ibvap.track_observations default;
create index track_observations_track_idx on ibvap.track_observations (track_id, observed_at);

-- Behaviour events derived from zone membership.
create table ibvap.zone_events (
  id            bigint generated always as identity primary key,
  track_id      uuid not null references ibvap.tracks (id),
  zone_id       uuid not null references ibvap.zones (id),
  zone_version  integer not null,
  kind          text not null check (kind in ('ENTER', 'EXIT', 'LOITER', 'RESTRICTED_VIOLATION')),
  dwell_seconds integer check (dwell_seconds >= 0),
  occurred_at   timestamptz not null,
  received_at   timestamptz not null default now(),
  foreign key (zone_id, zone_version) references ibvap.zone_versions (zone_id, version),
  check (kind <> 'LOITER' or dwell_seconds is not null)
);
create index zone_events_track_idx on ibvap.zone_events (track_id, occurred_at);
create index zone_events_zone_idx on ibvap.zone_events (zone_id, occurred_at desc);
