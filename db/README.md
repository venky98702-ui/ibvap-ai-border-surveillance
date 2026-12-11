# IBVAP database

PostgreSQL 16 schema for the IBVAP operational platform (Phase 5A).
Decisions: [ADR 0005 conventions](../docs/adr/0005-database-conventions.md),
[0004 authorisation](../docs/adr/0004-identity-and-authorisation.md),
[0008 retention](../docs/adr/0008-evidence-retention-legal-hold.md),
[0009 audit](../docs/adr/0009-audit-log.md).
Generated references: [ER diagram](../docs/architecture/database-er.md),
[roles and permissions](../docs/architecture/roles-and-permissions.md).

## Layout
```
db/
  migrations/NNNN_name.sql        forward migration (one transaction each)
  migrations/NNNN_name.down.sql   rollback (development/staging only)
  seed/demo_seed.sql              demonstration data (source = DEMO)
  scripts/migrate.mjs             runner: migrateUp / migrateDown / seedDemo
  scripts/generate-docs.mjs       writes docs/architecture/*.md from the schema
  tests/                          PGlite tests (PostgreSQL 16 + 19)
```

| Migration | Contents |
|---|---|
| 0001_foundation | Schema, group roles (`ibvap_app`, `ibvap_readonly`), request context, code counters, partition helper |
| 0002_identity_rbac | Sites, users (Keycloak link), roles, permissions, matrix, site scopes, `resolve_login`, self-grant guard |
| 0003_cameras_health | Edge nodes, cameras (LIVE/DEMO), health events (partitioned), system events |
| 0004_zones_detection | Zones + versions, tracks, observations (partitioned), zone events |
| 0005_alerts_incidents | Alerts, transitions + history, deliveries, incidents, transitions + history, links, notes |
| 0006_evidence_audit_retention | Evidence + custody, legal holds, retention policies, purge, audit log (hash chain), idempotency, outbox |
| 0007_security | Grants, default privileges, RLS policies, edge camera scoping |

## Commands
```bash
pnpm db:test          # migrations, rollback, seed, constraints, RLS, workflows, audit — on PG 16 and PG 19
pnpm contracts:test   # OpenAPI + edge schema validity and parity with the database
pnpm test:backend     # both
pnpm db:docs          # regenerate docs/architecture/*.md after changing migrations
```
Tests run in-process on [PGlite](https://pglite.dev) (PostgreSQL compiled to WebAssembly). No Docker
or server is needed. `@electric-sql/pglite@0.2.17` is PostgreSQL **16.4** (the approved target);
`pglite-pg19` re-runs everything on PostgreSQL 19 to catch forward-compatibility issues.

## Applying to a real PostgreSQL 16 server (Phase 5B)
The SQL files are the source of truth. Until the Python runner exists:
```bash
# as the schema owner (NOT a superuser in production), one transaction per file:
for f in db/migrations/0*_*.sql; do
  case "$f" in *.down.sql) continue;; esac
  psql "$DATABASE_URL" --single-transaction -v ON_ERROR_STOP=1 -f "$f"
done
```
Phase 5B adds a Python runner with the same rules as `scripts/migrate.mjs`:
- record each migration in `ibvap_meta.schema_migrations` with its SHA-256;
- refuse edited migrations;
- apply one transaction per file.

Create login roles outside migrations and grant the group roles:
```sql
create role ibvap_api login password :'from-secret-store' in role ibvap_app;
```

## Rules for changing the schema
1. **Never edit an applied migration.** Add `NNNN_next.sql` plus `NNNN_next.down.sql`. The runner rejects edited files (checksum).
2. Keep each migration transactional, and avoid long locks on big tables. Use `create index concurrently` in its own non-transactional migration once tables hold real data.
3. Use expand/contract for anything a running API depends on.
4. Add or change a closed value list (`CHECK ... in (...)`)? Update `contracts/openapi.yaml`. `pnpm contracts:test` fails until they match.
5. Add a table holding operator actions? Attach `ibvap.audit_row_change()` (see 0006), add RLS policies (see 0007), and run `pnpm db:docs`.
6. **Never add face, biometric or identity columns** (ADR 0007). A test enforces this.

## Rollback policy
- `down` scripts are for development and staging. They are tested: full rollback, partial rollback, re-apply.
- **Production is forward-fix only.** Several down scripts drop data, and `0006` drops the audit log. The production recovery path is point-in-time restore (Phase 5G runbook).

## Request context (how the API must call the database)
Inside each request transaction:
```sql
set local role ibvap_app;
select set_config('ibvap.actor_type', 'USER', true),       -- USER | EDGE | SYSTEM
       set_config('ibvap.actor_id',   :user_or_edge_id, true),
       set_config('ibvap.request_id', :request_id, true),
       set_config('ibvap.ip',         :client_ip, true),
       set_config('ibvap.user_agent', :user_agent, true);
```
Use the `ibvap.transition_alert/escalate_alert/transition_incident(id, to, expected_version, note…)`
functions for workflow changes. They give optimistic concurrency (`IB409` → HTTP 412) and
attach the note to the history row.

## Demo seed
`demo_seed.sql` ports `src/services/demoData.ts`:
- 6 sites, 4 users (one per role), 6 cameras, 3 zones, 5 tracks, 5 alerts, 3 incidents, 3 evidence records;
- final states are reached through the real workflow functions, so history and audit rows are genuine;
- everything is marked DEMO: cameras `mode = 'DEMO'`, other rows `source = 'DEMO'`;
- evidence hashes are SHA-256 of a demo label, and no media exists.

The seed refuses to load twice. **Do not load it into production.**
