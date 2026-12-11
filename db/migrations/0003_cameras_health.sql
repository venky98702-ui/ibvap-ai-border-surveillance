-- 0003_cameras_health
-- Edge nodes, cameras, camera health and system events.

create table ibvap.edge_nodes (
  id                uuid primary key default gen_random_uuid(),
  site_id           uuid not null references ibvap.sites (id),
  name              text not null check (length(name) between 1 and 80),
  -- SHA-256 fingerprint of the node's mTLS client certificate (lower-case hex).
  cert_fingerprint  text not null unique check (cert_fingerprint ~ '^[0-9a-f]{64}$'),
  software_version  text,
  model_name        text,
  model_version     text,
  status            text not null default 'PROVISIONED'
                    check (status in ('PROVISIONED', 'ONLINE', 'DEGRADED', 'OFFLINE', 'REVOKED')),
  last_heartbeat_at timestamptz,
  revoked_at        timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  version           integer not null default 1,
  unique (site_id, name),
  check ((status = 'REVOKED') = (revoked_at is not null))
);
create trigger edge_nodes_touch before update on ibvap.edge_nodes for each row execute function ibvap.touch_row();

create table ibvap.cameras (
  id                uuid primary key default gen_random_uuid(),
  code              text not null unique check (code ~ '^CAM-[0-9]{2,4}$'),
  site_id           uuid not null references ibvap.sites (id),
  edge_node_id      uuid references ibvap.edge_nodes (id),
  name              text not null check (length(name) between 1 and 120),
  location          text check (length(location) <= 200),
  type              text not null check (type in ('RGB', 'THERMAL', 'NIGHT_VISION', 'PTZ', 'VEHICLE')),
  -- LIVE = a real camera stream processed by an edge node.
  -- DEMO = demonstration media. Never presented as a live feed (ADR 0001).
  mode              text not null check (mode in ('LIVE', 'DEMO')),
  stream_kind       text not null check (stream_kind in ('RTSP', 'ONVIF', 'HTTP', 'FILE', 'NONE')),
  -- Name of a credential held on the edge node (keyring / secrets manager).
  -- Never the stream URL, never a password: the checks reject URL-like values.
  stream_secret_ref text check (
    stream_secret_ref is null
    or (stream_secret_ref ~ '^[A-Za-z0-9._/-]{1,200}$' and stream_secret_ref !~ '://')),
  demo_media_path   text check (demo_media_path is null or demo_media_path ~ '^/[A-Za-z0-9._/-]+$'),
  nominal_fps       smallint check (nominal_fps between 1 and 120),
  resolution        text check (resolution ~ '^[0-9]{2,5}x[0-9]{2,5}$'),
  status            text not null default 'UNKNOWN'
                    check (status in ('ONLINE', 'DEGRADED', 'OFFLINE', 'UNKNOWN')),
  status_changed_at timestamptz,
  ai_enabled        boolean not null default true,
  lat               numeric(9, 6) check (lat between -90 and 90),
  lng               numeric(9, 6) check (lng between -180 and 180),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  version           integer not null default 1,
  -- Prerecorded media can never back a LIVE camera.
  constraint cameras_live_not_file check (not (mode = 'LIVE' and stream_kind = 'FILE')),
  constraint cameras_demo_media_only_demo check (demo_media_path is null or mode = 'DEMO'),
  -- A LIVE camera with a network stream must be assigned to an edge node.
  constraint cameras_live_needs_edge check (
    not (mode = 'LIVE' and stream_kind in ('RTSP', 'ONVIF', 'HTTP') and edge_node_id is null))
);
create index cameras_site_idx on ibvap.cameras (site_id);
create index cameras_edge_idx on ibvap.cameras (edge_node_id);
create trigger cameras_touch before update on ibvap.cameras for each row execute function ibvap.touch_row();

-- Camera health: one row per observed status change or periodic probe.
-- High volume: monthly partitions, provisional 90-day retention (CAMERA_HEALTH).
create table ibvap.camera_health_events (
  id           bigint generated always as identity,
  camera_id    uuid not null references ibvap.cameras (id),
  status       text not null check (status in ('ONLINE', 'DEGRADED', 'OFFLINE', 'UNKNOWN')),
  reason       text check (length(reason) <= 500),
  observed_fps real check (observed_fps >= 0),
  latency_ms   integer check (latency_ms >= 0),
  occurred_at  timestamptz not null,
  received_at  timestamptz not null default now(),
  primary key (id, occurred_at)
) partition by range (occurred_at);
create table ibvap.camera_health_events_default partition of ibvap.camera_health_events default;
create index camera_health_events_camera_idx on ibvap.camera_health_events (camera_id, occurred_at desc);

-- Keep cameras.status in step with the newest health event (late, out-of-order events are ignored).
create function ibvap.apply_camera_health() returns trigger
  language plpgsql
  security definer
  set search_path = ibvap, pg_temp
  as $$
begin
  update ibvap.cameras c
     set status = new.status, status_changed_at = new.occurred_at
   where c.id = new.camera_id
     and (c.status_changed_at is null or c.status_changed_at <= new.occurred_at)
     and c.status is distinct from new.status;
  return null;
end
$$;
create trigger camera_health_apply after insert on ibvap.camera_health_events
  for each row execute function ibvap.apply_camera_health();

-- Platform events (edge node connect/disconnect, model load, worker faults).
create table ibvap.system_events (
  id          bigint generated always as identity,
  source      text not null check (source ~ '^[a-z][a-z0-9_.:-]{1,79}$'),
  level       text not null check (level in ('DEBUG', 'INFO', 'WARN', 'ERROR', 'CRITICAL')),
  code        text not null check (code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  edge_node_id uuid references ibvap.edge_nodes (id),
  camera_id   uuid references ibvap.cameras (id),
  detail      jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  occurred_at timestamptz not null default now(),
  primary key (id, occurred_at)
) partition by range (occurred_at);
create table ibvap.system_events_default partition of ibvap.system_events default;
create index system_events_level_idx on ibvap.system_events (level, occurred_at desc);
