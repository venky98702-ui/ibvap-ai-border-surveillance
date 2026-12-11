-- 0002_identity_rbac
-- Users (linked to Keycloak), roles, permissions, site scoping.
-- Authentication: Keycloak (OIDC). Authorisation: this database. A role or
-- permission sent by a client is never trusted (ADR 0004).

create table ibvap.sites (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique check (code ~ '^[A-Z0-9][A-Z0-9-]{1,31}$'),
  name        text not null check (length(name) between 1 and 120),
  sector      text not null check (length(sector) between 1 and 40),
  lat         numeric(9, 6) check (lat between -90 and 90),
  lng         numeric(9, 6) check (lng between -180 and 180),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  version     integer not null default 1
);
create trigger sites_touch before update on ibvap.sites for each row execute function ibvap.touch_row();

create table ibvap.users (
  id            uuid primary key default gen_random_uuid(),
  -- Identity comes from Keycloak: (issuer, subject) is the stable link. No passwords here.
  idp_issuer    text not null check (idp_issuer ~ '^https?://'),
  idp_subject   text not null check (length(idp_subject) between 1 and 255),
  email         text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  full_name     text not null check (length(full_name) between 1 and 200),
  active        boolean not null default true,
  last_login_at timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  version       integer not null default 1,
  unique (idp_issuer, idp_subject)
);
create unique index users_email_lower_key on ibvap.users (lower(email));
create trigger users_touch before update on ibvap.users for each row execute function ibvap.touch_row();

create table ibvap.roles (
  code        text primary key check (code in ('ADMIN', 'COMMANDER', 'OPERATOR', 'ANALYST')),
  name        text not null,
  description text not null,
  rank        smallint not null unique check (rank between 1 and 9)
);

create table ibvap.permissions (
  code        text primary key check (code ~ '^[a-z]+(\.[a-z_]+)+$'),
  description text not null,
  -- Sensitive permissions are highlighted in admin UIs and always audited.
  sensitive   boolean not null default false
);

create table ibvap.role_permissions (
  role_code       text not null references ibvap.roles (code) on delete cascade,
  permission_code text not null references ibvap.permissions (code) on delete cascade,
  primary key (role_code, permission_code)
);

create table ibvap.user_roles (
  user_id    uuid not null references ibvap.users (id) on delete cascade,
  role_code  text not null references ibvap.roles (code),
  granted_by uuid references ibvap.users (id),
  granted_at timestamptz not null default now(),
  primary key (user_id, role_code)
);
create index user_roles_role_idx on ibvap.user_roles (role_code);

-- Users without the sites.all permission only see the sites listed here.
create table ibvap.user_site_scopes (
  user_id    uuid not null references ibvap.users (id) on delete cascade,
  site_id    uuid not null references ibvap.sites (id) on delete cascade,
  granted_by uuid references ibvap.users (id),
  granted_at timestamptz not null default now(),
  primary key (user_id, site_id)
);
create index user_site_scopes_site_idx on ibvap.user_site_scopes (site_id);

-- ---------------------------------------------------------------------------
-- Reference data: roles and permissions are part of the schema contract.
-- contracts/openapi.yaml references these codes in x-permission; the test suite
-- fails if the two drift apart.
-- ---------------------------------------------------------------------------

insert into ibvap.roles (code, name, description, rank) values
  ('ADMIN',     'Administrator', 'Platform administration: users, roles, cameras, retention, audit. Full operational access.', 1),
  ('COMMANDER', 'Commander',     'Commands a sector: resolves incidents, edits zones, places legal holds, exports evidence.', 2),
  ('OPERATOR',  'Operator',      'Monitors feeds and works alerts and incidents. Cannot change configuration or resolve incidents.', 3),
  ('ANALYST',   'Analyst',       'Read-only analysis across all sites, including audited evidence download. No operational actions.', 4);

insert into ibvap.permissions (code, description, sensitive) values
  ('sites.all',            'See every site (otherwise only sites in user_site_scopes)', false),
  ('cameras.read',         'List cameras and their health', false),
  ('cameras.write',        'Register and update cameras', true),
  ('video.view',           'Open live or recorded video (each session is audited)', true),
  ('zones.read',           'View virtual zones', false),
  ('zones.write',          'Create, edit and deactivate virtual zones', true),
  ('tracks.read',          'View tracked objects', false),
  ('alerts.read',          'View alerts and their history', false),
  ('alerts.create',        'Raise a manual alert', false),
  ('alerts.ack',           'Acknowledge an alert', false),
  ('alerts.investigate',   'Take ownership of an alert investigation', false),
  ('alerts.resolve',       'Resolve an alert', false),
  ('alerts.escalate',      'Raise severity or escalation level; reopen a resolved alert', false),
  ('alerts.broadcast',     'Distribute an alert to other operators and channels', false),
  ('incidents.read',       'View incidents, notes and history', false),
  ('incidents.create',     'Open an incident and link alerts', false),
  ('incidents.update',     'Acknowledge or start investigating an incident', false),
  ('incidents.resolve',    'Resolve, mark false positive, or reopen an incident', true),
  ('incidents.note',       'Add operator notes to an incident', false),
  ('evidence.read',        'View evidence metadata', false),
  ('evidence.download',    'Obtain a signed download URL (each issue is a custody event)', true),
  ('evidence.review',      'Mark evidence verified or flagged', false),
  ('evidence.legal_hold',  'Place or release a legal hold', true),
  ('analytics.read',       'View historical analytics', false),
  ('system.read',          'View system and edge-node health', false),
  ('audit.read',           'Read the audit log', true),
  ('users.manage',         'Provision users, assign roles and site scopes', true),
  ('retention.manage',     'Edit retention policies (approval fields required)', true);

-- Role → permission matrix. Documented in docs/architecture/roles-and-permissions.md.
insert into ibvap.role_permissions (role_code, permission_code)
select 'ADMIN', code from ibvap.permissions;

insert into ibvap.role_permissions (role_code, permission_code)
select 'COMMANDER', unnest(array[
  'cameras.read', 'video.view', 'zones.read', 'zones.write', 'tracks.read',
  'alerts.read', 'alerts.create', 'alerts.ack', 'alerts.investigate', 'alerts.resolve', 'alerts.escalate', 'alerts.broadcast',
  'incidents.read', 'incidents.create', 'incidents.update', 'incidents.resolve', 'incidents.note',
  'evidence.read', 'evidence.download', 'evidence.review', 'evidence.legal_hold',
  'analytics.read', 'system.read'
]);

insert into ibvap.role_permissions (role_code, permission_code)
select 'OPERATOR', unnest(array[
  'cameras.read', 'video.view', 'zones.read', 'tracks.read',
  'alerts.read', 'alerts.create', 'alerts.ack', 'alerts.investigate', 'alerts.resolve', 'alerts.escalate', 'alerts.broadcast',
  'incidents.read', 'incidents.create', 'incidents.update', 'incidents.note',
  'evidence.read', 'analytics.read', 'system.read'
]);

insert into ibvap.role_permissions (role_code, permission_code)
select 'ANALYST', unnest(array[
  'sites.all', 'cameras.read', 'zones.read', 'tracks.read',
  'alerts.read', 'incidents.read', 'evidence.read', 'evidence.download',
  'analytics.read', 'system.read'
]);

-- ---------------------------------------------------------------------------
-- Authorisation helpers (used by RLS policies and transition triggers)
-- ---------------------------------------------------------------------------

-- Permissions of the current actor. SYSTEM (migrations, worker) holds all; EDGE holds none
-- (edge writes are authorised by dedicated policies on the ingest tables, not by permissions).
create function ibvap.has_permission(p_code text) returns boolean
  language sql stable
  security definer
  set search_path = ibvap, pg_temp
  as $$
  select case ibvap.current_actor_type()
    when 'SYSTEM' then true
    when 'USER' then exists (
      select 1
      from ibvap.user_roles ur
      join ibvap.role_permissions rp on rp.role_code = ur.role_code
      join ibvap.users u on u.id = ur.user_id
      where ur.user_id = ibvap.current_actor_id()
        and u.active
        and rp.permission_code = p_code)
    else false
  end
$$;

create function ibvap.can_access_site(p_site uuid) returns boolean
  language sql stable
  security definer
  set search_path = ibvap, pg_temp
  as $$
  select ibvap.current_actor_type() = 'SYSTEM'
      or ibvap.has_permission('sites.all')
      or exists (select 1 from ibvap.user_site_scopes s
                 where s.user_id = ibvap.current_actor_id() and s.site_id = p_site)
$$;

create function ibvap.require_permission(p_code text) returns void
  language plpgsql stable
  as $$
begin
  if not ibvap.has_permission(p_code) then
    raise exception 'permission % required', p_code using errcode = 'IB403';
  end if;
end
$$;

-- No one, including ADMIN, may change their own roles or site scopes.
create function ibvap.guard_self_grant() returns trigger
  language plpgsql
  as $$
declare
  target uuid := coalesce(new.user_id, old.user_id);
begin
  if ibvap.current_actor_type() = 'USER' and target = ibvap.current_actor_id() then
    raise exception 'users cannot change their own roles or site scopes' using errcode = 'IB403';
  end if;
  if ibvap.current_actor_type() = 'USER' then
    perform ibvap.require_permission('users.manage');
  end if;
  return coalesce(new, old);
end
$$;
create trigger user_roles_guard before insert or update or delete on ibvap.user_roles
  for each row execute function ibvap.guard_self_grant();
create trigger user_site_scopes_guard before insert or update or delete on ibvap.user_site_scopes
  for each row execute function ibvap.guard_self_grant();

-- Login resolution for the API (runs before an actor is set).
-- Links a verified Keycloak identity to a user row. Unknown identities are
-- provisioned with NO roles, so they can authenticate but do nothing until an
-- administrator assigns a role. Inactive users are refused.
create function ibvap.resolve_login(p_issuer text, p_subject text, p_email text, p_full_name text)
  returns table (user_id uuid, active boolean, roles text[], permissions text[], site_ids uuid[])
  language plpgsql
  security definer
  set search_path = ibvap, pg_temp
  as $$
declare
  uid uuid;
begin
  insert into ibvap.users (idp_issuer, idp_subject, email, full_name, last_login_at)
  values (p_issuer, p_subject, p_email, p_full_name, now())
  on conflict (idp_issuer, idp_subject) do update
    set last_login_at = now(), email = excluded.email, full_name = excluded.full_name
  returning ibvap.users.id into uid;

  return query
  select u.id, u.active,
         coalesce(array(select ur.role_code from ibvap.user_roles ur where ur.user_id = u.id order by 1), '{}'),
         coalesce(array(select distinct rp.permission_code
                        from ibvap.user_roles ur join ibvap.role_permissions rp using (role_code)
                        where ur.user_id = u.id and u.active order by 1), '{}'),
         coalesce(array(select s.site_id from ibvap.user_site_scopes s where s.user_id = u.id), '{}')
  from ibvap.users u where u.id = uid;
end
$$;
