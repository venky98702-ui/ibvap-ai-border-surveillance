-- Rollback 0004_zones_detection. Development/staging only.
drop table if exists ibvap.zone_events;
drop table if exists ibvap.track_observations cascade;
drop table if exists ibvap.tracks;
drop table if exists ibvap.zone_versions;
drop table if exists ibvap.zones;
drop function if exists ibvap.snapshot_zone();
drop function if exists ibvap.valid_bbox(jsonb);
drop function if exists ibvap.valid_polygon(jsonb);
