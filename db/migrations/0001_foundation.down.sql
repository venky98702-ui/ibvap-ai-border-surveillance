-- Rollback 0001_foundation. Development/staging only (see db/README.md, "Rollback policy").
drop schema if exists ibvap cascade;
-- Group roles are cluster-wide and may be shared with other databases; they are
-- intentionally left in place. Drop them manually if this was the only database:
--   drop role if exists ibvap_app; drop role if exists ibvap_readonly;
