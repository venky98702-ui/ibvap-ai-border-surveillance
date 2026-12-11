-- Demo seed: the frontend's src/services/demoData.ts, ported to the database.
--
-- Everything here is DEMONSTRATION data:
--   * cameras are mode = 'DEMO' (FILE / NONE streams), never LIVE;
--   * tracks, alerts, incidents and evidence have source = 'DEMO';
--   * evidence hashes are SHA-256 of a demo label, and no media object exists
--     (verification_status stays PENDING);
--   * users have no credentials here (identity lives in Keycloak).
-- Load only into development or demonstration databases (db/scripts/seed.mjs refuses twice).
--
-- Runs as the migration owner with actor_type SYSTEM. Final states are reached by
-- transitioning through the real workflow, so history and audit rows are genuine.

select set_config('ibvap.actor_type', 'SYSTEM', true),
       set_config('ibvap.request_id', 'demo-seed', true);

-- Sites: one per demo sector ------------------------------------------------
insert into ibvap.sites (id, code, name, sector, lat, lng) values
  ('00000000-0000-4000-8000-00000000a004', 'SEC-A04', 'Sector A-04 — Alpha Gate',        'A-04', 23.450000, 71.230000),
  ('00000000-0000-4000-8000-00000000b002', 'SEC-B02', 'Sector B-02 — Eastern Perimeter',  'B-02', 23.460000, 71.250000),
  ('00000000-0000-4000-8000-00000000c007', 'SEC-C07', 'Sector C-07 — Vehicle Checkpoint', 'C-07', 23.440000, 71.220000),
  ('00000000-0000-4000-8000-00000000d003', 'SEC-D03', 'Sector D-03 — South Perimeter',    'D-03', 23.430000, 71.240000),
  ('00000000-0000-4000-8000-00000000e001', 'SEC-E01', 'Sector E-01 — West Watch',         'E-01', 23.470000, 71.210000),
  ('00000000-0000-4000-8000-00000000f000', 'SEC-F00', 'Sector F-00 — Reserve',            'F-00', 23.480000, 71.260000);

-- Users: one per role. Identities are placeholders on a reserved .invalid domain.
insert into ibvap.users (id, idp_issuer, idp_subject, email, full_name) values
  ('00000000-0000-4000-8000-000000000a01', 'https://keycloak.demo.invalid/realms/ibvap', 'demo-admin',     'admin@ibvap.demo',     'Demo Administrator'),
  ('00000000-0000-4000-8000-000000000c01', 'https://keycloak.demo.invalid/realms/ibvap', 'demo-commander', 'commander@ibvap.demo', 'Demo Commander'),
  ('00000000-0000-4000-8000-000000000001', 'https://keycloak.demo.invalid/realms/ibvap', 'demo-operator',  'operator@ibvap.demo',  'Demo Operator'),
  ('00000000-0000-4000-8000-000000000e01', 'https://keycloak.demo.invalid/realms/ibvap', 'demo-analyst',   'analyst@ibvap.demo',   'Demo Analyst');
insert into ibvap.user_roles (user_id, role_code) values
  ('00000000-0000-4000-8000-000000000a01', 'ADMIN'),
  ('00000000-0000-4000-8000-000000000c01', 'COMMANDER'),
  ('00000000-0000-4000-8000-000000000001', 'OPERATOR'),
  ('00000000-0000-4000-8000-000000000e01', 'ANALYST');
-- Commander and operator work the five active sectors; ADMIN and ANALYST hold sites.all.
insert into ibvap.user_site_scopes (user_id, site_id)
select u.id, s.id
from (values ('00000000-0000-4000-8000-000000000c01'::uuid), ('00000000-0000-4000-8000-000000000001'::uuid)) u(id)
cross join ibvap.sites s
where s.code <> 'SEC-F00';

-- Cameras: DEMO mode. CAM-06 has no media at all ---------------------------
insert into ibvap.cameras (id, code, site_id, name, location, type, mode, stream_kind, demo_media_path, nominal_fps, resolution, lat, lng) values
  ('00000000-0000-4000-8000-0000000ca001', 'CAM-01', '00000000-0000-4000-8000-00000000a004', 'ALPHA GATE NORTH',  'North Gate Checkpoint', 'RGB',          'DEMO', 'FILE', '/videos/cam01.mp4',       30, '1920x1080', 23.450000, 71.230000),
  ('00000000-0000-4000-8000-0000000ca002', 'CAM-02', '00000000-0000-4000-8000-00000000b002', 'EASTERN PERIMETER', 'Eastern Fence Line',    'RGB',          'DEMO', 'FILE', '/videos/cam02.mp4',       25, '1920x1080', 23.460000, 71.250000),
  ('00000000-0000-4000-8000-0000000ca003', 'CAM-03', '00000000-0000-4000-8000-00000000c007', 'VEHICLE CHECKPOINT','Main Vehicle Entry',    'VEHICLE',      'DEMO', 'FILE', '/videos/cam03.mp4',       30, '2560x1440', 23.440000, 71.220000),
  ('00000000-0000-4000-8000-0000000ca004', 'CAM-04', '00000000-0000-4000-8000-00000000d003', 'THERMAL PERIMETER', 'South Thermal Array',   'THERMAL',      'DEMO', 'FILE', '/videos/thermal.mp4',     15, '640x480',   23.430000, 71.240000),
  ('00000000-0000-4000-8000-0000000ca005', 'CAM-05', '00000000-0000-4000-8000-00000000e001', 'NIGHT WATCH TOWER', 'West Watch Tower',      'NIGHT_VISION', 'DEMO', 'FILE', '/videos/nightvision.mp4', 20, '1280x720',  23.470000, 71.210000),
  ('00000000-0000-4000-8000-0000000ca006', 'CAM-06', '00000000-0000-4000-8000-00000000f000', 'RESERVE CAMERA',    'Reserve Position',      'RGB',          'DEMO', 'NONE', null,                      null, null,      23.480000, 71.260000);

-- Status comes from health events, as it will in production.
insert into ibvap.camera_health_events (camera_id, status, reason, observed_fps, occurred_at) values
  ('00000000-0000-4000-8000-0000000ca001', 'ONLINE',  'demo media playing', 30, now() - interval '1 minute'),
  ('00000000-0000-4000-8000-0000000ca002', 'ONLINE',  'demo media playing', 25, now() - interval '1 minute'),
  ('00000000-0000-4000-8000-0000000ca003', 'ONLINE',  'demo media playing', 30, now() - interval '1 minute'),
  ('00000000-0000-4000-8000-0000000ca004', 'ONLINE',  'demo media playing', 15, now() - interval '1 minute'),
  ('00000000-0000-4000-8000-0000000ca005', 'ONLINE',  'demo media playing', 20, now() - interval '1 minute'),
  ('00000000-0000-4000-8000-0000000ca006', 'OFFLINE', 'no stream configured', null, '2026-09-05T22:10:00Z');

-- Zones on CAM-01 (frontend uses 0..100; stored normalised 0..1) -------------
insert into ibvap.zones (id, camera_id, name, type, polygon, risk_weight, loiter_seconds) values
  ('00000000-0000-4000-8000-0000000020e1', '00000000-0000-4000-8000-0000000ca001', 'SAFE PERIMETER',        'SAFE',
   '[{"x":0,"y":0},{"x":0.3,"y":0},{"x":0.3,"y":1},{"x":0,"y":1}]', 1, null),
  ('00000000-0000-4000-8000-0000000020e2', '00000000-0000-4000-8000-0000000ca001', 'WARNING BUFFER',        'WARNING',
   '[{"x":0.3,"y":0},{"x":0.6,"y":0},{"x":0.6,"y":1},{"x":0.3,"y":1}]', 3, 300),
  ('00000000-0000-4000-8000-0000000020e3', '00000000-0000-4000-8000-0000000ca001', 'RESTRICTED ZONE ALPHA', 'RESTRICTED',
   '[{"x":0.6,"y":0},{"x":1,"y":0},{"x":1,"y":1},{"x":0.6,"y":1}]', 8, 15);

-- Tracks. model_name says plainly these did not come from a detector.
insert into ibvap.tracks (id, camera_id, edge_track_id, object_class, status, current_zone_id, max_confidence, risk_level, threat_score, model_name, model_version, source, first_seen_at, last_seen_at) values
  ('00000000-0000-4000-8000-00000000f021', '00000000-0000-4000-8000-0000000ca001', 'P-021', 'person', 'ACTIVE', '00000000-0000-4000-8000-0000000020e3', 0.96, 'CRITICAL', 92, 'demo-scenario', 'none', 'DEMO', now() - interval '4 minutes',  now() - interval '30 seconds'),
  ('00000000-0000-4000-8000-00000000f001', '00000000-0000-4000-8000-0000000ca004', 'T-001', 'person', 'ACTIVE', null, 0.88, 'HIGH',   75, 'demo-scenario', 'none', 'DEMO', now() - interval '10 minutes', now() - interval '1 minute'),
  ('00000000-0000-4000-8000-00000000f006', '00000000-0000-4000-8000-0000000ca003', 'V-006', 'car',    'ACTIVE', null, 0.93, 'HIGH',   68, 'demo-scenario', 'none', 'DEMO', now() - interval '25 minutes', now() - interval '2 minutes'),
  ('00000000-0000-4000-8000-00000000f019', '00000000-0000-4000-8000-0000000ca002', 'P-019', 'person', 'LOST',   null, 0.71, 'LOW',    20, 'demo-scenario', 'none', 'DEMO', now() - interval '60 minutes', now() - interval '35 minutes'),
  ('00000000-0000-4000-8000-00000000f015', '00000000-0000-4000-8000-0000000ca005', 'P-015', 'person', 'LOST',   null, 0.71, 'LOW',    15, 'demo-scenario', 'none', 'DEMO', now() - interval '50 minutes', now() - interval '44 minutes');

insert into ibvap.track_observations (track_id, observed_at, bbox, confidence, zone_id) values
  ('00000000-0000-4000-8000-00000000f021', now() - interval '3 minutes',  '{"x":0.42,"y":0.2,"w":0.11,"h":0.3}',  0.95, '00000000-0000-4000-8000-0000000020e2'),
  ('00000000-0000-4000-8000-00000000f021', now() - interval '30 seconds', '{"x":0.68,"y":0.18,"w":0.12,"h":0.3}', 0.96, '00000000-0000-4000-8000-0000000020e3');

insert into ibvap.zone_events (track_id, zone_id, zone_version, kind, dwell_seconds, occurred_at) values
  ('00000000-0000-4000-8000-00000000f021', '00000000-0000-4000-8000-0000000020e2', 1, 'ENTER', null, now() - interval '3 minutes'),
  ('00000000-0000-4000-8000-00000000f021', '00000000-0000-4000-8000-0000000020e3', 1, 'ENTER', null, now() - interval '150 seconds'),
  ('00000000-0000-4000-8000-00000000f021', '00000000-0000-4000-8000-0000000020e3', 1, 'RESTRICTED_VIOLATION', 15, now() - interval '135 seconds');

-- Alerts (raised ACTIVE, then moved through the workflow) -------------------
insert into ibvap.alerts (id, idempotency_key, source, site_id, camera_id, track_id, zone_id, rule, severity, title, description, confidence, occurred_at) values
  ('00000000-0000-4000-8000-0000000a1e01', 'demo:alert:a1', 'DEMO', '00000000-0000-4000-8000-00000000a004', '00000000-0000-4000-8000-0000000ca001', '00000000-0000-4000-8000-00000000f021', '00000000-0000-4000-8000-0000000020e3',
   'RESTRICTED_ZONE', 'CRITICAL', 'RESTRICTED ZONE INTRUSION', 'Unknown person P-021 entered restricted zone ALPHA-GATE-NORTH. Tracking active.', 0.96, now() - interval '2 minutes'),
  ('00000000-0000-4000-8000-0000000a1e02', 'demo:alert:a2', 'DEMO', '00000000-0000-4000-8000-00000000d003', '00000000-0000-4000-8000-0000000ca004', '00000000-0000-4000-8000-00000000f001', null,
   'ZONE_ENTRY', 'HIGH', 'HUMAN HEAT SIGNATURE DETECTED', 'Thermal anomaly detected in south perimeter. Track T-001 initiated.', 0.88, now() - interval '8 minutes'),
  ('00000000-0000-4000-8000-0000000a1e03', 'demo:alert:a3', 'DEMO', '00000000-0000-4000-8000-00000000b002', '00000000-0000-4000-8000-0000000ca002', '00000000-0000-4000-8000-00000000f019', null,
   'LOITERING', 'MEDIUM', 'SUSPICIOUS MOVEMENT PATTERN', 'Object P-019 exhibiting repeated loitering behavior in warning zone.', 0.79, now() - interval '15 minutes'),
  ('00000000-0000-4000-8000-0000000a1e04', 'demo:alert:a4', 'DEMO', '00000000-0000-4000-8000-00000000c007', '00000000-0000-4000-8000-0000000ca003', '00000000-0000-4000-8000-00000000f006', null,
   'ZONE_ENTRY', 'HIGH', 'UNREGISTERED VEHICLE DETECTED', 'Vehicle V-006 approaching checkpoint from restricted access road.', 0.93, now() - interval '22 minutes'),
  ('00000000-0000-4000-8000-0000000a1e05', 'demo:alert:a5', 'DEMO', '00000000-0000-4000-8000-00000000e001', '00000000-0000-4000-8000-0000000ca005', '00000000-0000-4000-8000-00000000f015', null,
   'ZONE_ENTRY', 'LOW', 'NIGHT PERIMETER MOVEMENT', 'Movement detected in sector E-01 during restricted hours.', 0.71, now() - interval '45 minutes');

select ibvap.transition_alert('00000000-0000-4000-8000-0000000a1e03', 'ACKNOWLEDGED', 1, 'demo seed');
select ibvap.transition_alert('00000000-0000-4000-8000-0000000a1e05', 'ACKNOWLEDGED', 1, 'demo seed');
select ibvap.transition_alert('00000000-0000-4000-8000-0000000a1e05', 'RESOLVED', 2, 'demo seed');

-- Incidents (opened NEW, then moved through the workflow) -------------------
-- One demo AI reason ("No authorized identity match") is intentionally not ported:
-- identity matching is out of scope (ADR 0007).
insert into ibvap.incidents (id, code, source, site_id, risk_level, risk_score, threat_type, primary_camera_id, primary_track_id, ai_reasons, opened_at) values
  ('00000000-0000-4000-8000-0000000c1d03', 'INC-2026-0003', 'DEMO', '00000000-0000-4000-8000-00000000a004', 'CRITICAL', 92, 'Restricted Zone Intrusion',
   '00000000-0000-4000-8000-0000000ca001', '00000000-0000-4000-8000-00000000f021',
   '["Person entered restricted zone", "Object remained in zone >15s", "Confidence above security threshold (96%)"]', now() - interval '2 minutes'),
  ('00000000-0000-4000-8000-0000000c1d02', 'INC-2026-0002', 'DEMO', '00000000-0000-4000-8000-00000000d003', 'HIGH', 75, 'Thermal Intrusion',
   '00000000-0000-4000-8000-0000000ca004', '00000000-0000-4000-8000-00000000f001',
   '["Human heat signature in perimeter zone", "After-hours detection", "Movement toward fence line"]', now() - interval '8 minutes'),
  ('00000000-0000-4000-8000-0000000c1d01', 'INC-2026-0001', 'DEMO', '00000000-0000-4000-8000-00000000b002', 'MEDIUM', 48, 'Loitering — Warning Zone',
   '00000000-0000-4000-8000-0000000ca002', '00000000-0000-4000-8000-00000000f019',
   '["Repeated movement pattern in warning zone", "Duration >5 minutes"]', now() - interval '45 minutes');

select ibvap.transition_incident('00000000-0000-4000-8000-0000000c1d02', 'ACKNOWLEDGED', 1, 'Operator acknowledged');
select ibvap.transition_incident('00000000-0000-4000-8000-0000000c1d02', 'INVESTIGATING', 2, 'Investigation initiated');
select ibvap.transition_incident('00000000-0000-4000-8000-0000000c1d01', 'ACKNOWLEDGED', 1, 'Operator acknowledged');
select ibvap.transition_incident('00000000-0000-4000-8000-0000000c1d01', 'INVESTIGATING', 2, 'Operator investigated');
select ibvap.transition_incident('00000000-0000-4000-8000-0000000c1d01', 'RESOLVED', 3, 'Resolved on site', 'Maintenance personnel; verified on site by patrol.');

insert into ibvap.incident_alerts (incident_id, alert_id) values
  ('00000000-0000-4000-8000-0000000c1d03', '00000000-0000-4000-8000-0000000a1e01'),
  ('00000000-0000-4000-8000-0000000c1d02', '00000000-0000-4000-8000-0000000a1e02'),
  ('00000000-0000-4000-8000-0000000c1d01', '00000000-0000-4000-8000-0000000a1e03');

insert into ibvap.incident_notes (incident_id, body) values
  ('00000000-0000-4000-8000-0000000c1d02', 'Heat signature confirmed. Response unit notified.'),
  ('00000000-0000-4000-8000-0000000c1d01', 'Verified as maintenance worker by patrol.');

-- Evidence: metadata only. Hash = SHA-256 of a demo label; no object is stored.
insert into ibvap.evidence (id, code, source, site_id, incident_id, camera_id, track_id, kind, storage_bucket, storage_key, sha256, bytes, mime_type, captured_at) values
  ('00000000-0000-4000-8000-0000000e1d03', 'EVD-2026-0003', 'DEMO', '00000000-0000-4000-8000-00000000a004', '00000000-0000-4000-8000-0000000c1d03',
   '00000000-0000-4000-8000-0000000ca001', '00000000-0000-4000-8000-00000000f021', 'SNAPSHOT', 'ibvap-evidence-demo', 'demo/EVD-2026-0003.jpg',
   encode(sha256(convert_to('IBVAP DEMO EVIDENCE EVD-2026-0003', 'UTF8')), 'hex'), 1, 'image/jpeg', now() - interval '2 minutes'),
  ('00000000-0000-4000-8000-0000000e1d02', 'EVD-2026-0002', 'DEMO', '00000000-0000-4000-8000-00000000d003', '00000000-0000-4000-8000-0000000c1d02',
   '00000000-0000-4000-8000-0000000ca004', '00000000-0000-4000-8000-00000000f001', 'SNAPSHOT', 'ibvap-evidence-demo', 'demo/EVD-2026-0002.jpg',
   encode(sha256(convert_to('IBVAP DEMO EVIDENCE EVD-2026-0002', 'UTF8')), 'hex'), 1, 'image/jpeg', now() - interval '8 minutes'),
  ('00000000-0000-4000-8000-0000000e1d01', 'EVD-2026-0001', 'DEMO', '00000000-0000-4000-8000-00000000b002', '00000000-0000-4000-8000-0000000c1d01',
   '00000000-0000-4000-8000-0000000ca002', '00000000-0000-4000-8000-00000000f019', 'SNAPSHOT', 'ibvap-evidence-demo', 'demo/EVD-2026-0001.jpg',
   encode(sha256(convert_to('IBVAP DEMO EVIDENCE EVD-2026-0001', 'UTF8')), 'hex'), 1, 'image/jpeg', now() - interval '45 minutes');

update ibvap.evidence set review_status = 'VERIFIED', reviewed_at = now()
 where code in ('EVD-2026-0002', 'EVD-2026-0001');

insert into ibvap.evidence_custody_events (evidence_id, action, actor_type, detail)
select id, 'CAPTURED', 'SYSTEM', jsonb_build_object('note', 'demo seed: metadata only, no media object')
from ibvap.evidence where source = 'DEMO';

-- Explicit codes were used above: advance the counters past them.
insert into ibvap.code_counters (prefix, year, last_value)
select split_part(code, '-', 1), split_part(code, '-', 2)::smallint, max(split_part(code, '-', 3)::integer)
from (select code from ibvap.incidents union all select code from ibvap.evidence) c
group by 1, 2
on conflict (prefix, year) do update set last_value = greatest(ibvap.code_counters.last_value, excluded.last_value);

insert into ibvap.system_events (source, level, code, detail)
values ('db.seed', 'INFO', 'DEMO_SEED_LOADED', jsonb_build_object('note', 'Demonstration data. Not operational.'));
