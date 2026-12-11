-- Rollback 0002_identity_rbac. Development/staging only.
drop function if exists ibvap.resolve_login(text, text, text, text);
drop function if exists ibvap.guard_self_grant() cascade;
drop function if exists ibvap.require_permission(text);
drop function if exists ibvap.can_access_site(uuid);
drop function if exists ibvap.has_permission(text);
drop table if exists ibvap.user_site_scopes;
drop table if exists ibvap.user_roles;
drop table if exists ibvap.role_permissions;
drop table if exists ibvap.permissions;
drop table if exists ibvap.roles;
drop table if exists ibvap.users;
drop table if exists ibvap.sites;
