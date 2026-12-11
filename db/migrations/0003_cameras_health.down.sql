-- Rollback 0003_cameras_health. Development/staging only.
drop table if exists ibvap.system_events cascade;
drop table if exists ibvap.camera_health_events cascade;
drop function if exists ibvap.apply_camera_health();
drop table if exists ibvap.cameras;
drop table if exists ibvap.edge_nodes;
