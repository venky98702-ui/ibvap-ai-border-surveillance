# Phase 5A — status and hand-off

Completed 25 Nov 2026. Scope: architecture decisions, API contracts, database schema, migrations,
demo seed and migration tests. **No backend service runs yet, and no frontend runtime code changed.**

## Exit criteria
| # | Criterion | Result | Evidence |
|---|---|---|---|
| 1 | All migrations execute successfully | ✅ | 7 migrations apply on PostgreSQL 16.4 and 19; no-op on re-run; full and partial rollback, then re-apply |
| 2 | Database constraints verified | ✅ | `db/tests/migrations.test.mjs`: checks, FKs, transitions, immutability, append-only, RLS, edge scoping, legal hold, retention, partitions |
| 3 | Role permissions documented | ✅ | [roles-and-permissions.md](architecture/roles-and-permissions.md), generated from the schema; drift-tested |
| 4 | API contracts complete | ✅ | `contracts/openapi.yaml` (52 paths, 60 operations, 73 schemas) and `contracts/edge-events.schema.json`; validated and parity-tested |
| 5 | Audit logging schema tested | ✅ | Automatic before/after rows, attribution, append-only for every role, hash chain verify and tamper detection |
| 6 | Demo seed works | ✅ | Loads through the real workflow; matches `src/services/demoData.ts`; labelled DEMO throughout; refuses to load twice |
| 7 | Automated migration tests pass | ✅ | `pnpm test:backend`: **111 / 111** |
| 8 | Enough for another developer to implement 5B | ✅ | This document, `db/README.md`, `contracts/README.md`, ADRs 0001–0009 |

## Test results (25 Nov 2026)
| Suite | Result |
|---|---|
| `pnpm test:backend` (migrations × 2 engines, docs drift, contracts) | 111 passed, 0 failed (≈ 82 s) |
| Frontend type-check and production build | Pass. No `src/` file changed |
| Frontend Step 4 suite (functional + modal accessibility), Step 2 regression, axe WCAG 2.2 AA | 105/105 · pass · 0 violations |

## Created files
```
docs/adr/0001-hybrid-edge-cloud.md          docs/adr/0006-detection-stack.md
docs/adr/0002-self-hosted-portable-stack.md docs/adr/0007-no-biometric-identification.md
docs/adr/0003-api-realtime-and-jobs.md      docs/adr/0008-evidence-retention-legal-hold.md
docs/adr/0004-identity-and-authorisation.md docs/adr/0009-audit-log.md
docs/adr/0005-database-conventions.md
docs/architecture/database-er.md            (generated)
docs/architecture/roles-and-permissions.md  (generated)
docs/PHASE5A_STATUS.md
contracts/openapi.yaml  contracts/edge-events.schema.json  contracts/README.md  contracts/tests/contracts.test.mjs
db/migrations/0001…0007 (*.sql + *.down.sql)  db/seed/demo_seed.sql  db/README.md
db/scripts/migrate.mjs  db/scripts/generate-docs.mjs
db/tests/helpers.mjs  db/tests/migrations.test.mjs  db/tests/docs.test.mjs
.env.example
```
Modified:
- `package.json`: dev dependencies and scripts only;
- `pnpm-lock.yaml`;
- `.gitignore`: `!.env.example`;
- `README.md`: links;
- `docs/PHASE5_ARCHITECTURE_AUDIT.md`: superseded-decisions note.

New dev dependencies, all test-only and none shipped to the browser:
- `@electric-sql/pglite@0.2.17` (PostgreSQL 16.4) and `pglite-pg19` (PostgreSQL 19);
- `@seriousme/openapi-schema-validator`;
- `ajv`, `ajv-formats`;
- `yaml`.

## Problems found and fixed during 5A
These would have shipped without the tests:
1. **Edge nodes could write data for any camera.** Ingest policies are now scoped to cameras assigned to the sending node, and edge nodes can no longer modify camera rows at all.
2. **Evidence retention would have broken the chain of custody.** It deleted rows that custody events reference, and the app role could not delete them anyway. Retention now tombstones the row (`purged_at`) through `purge_evidence()` and keeps the hash and custody trail.
3. **New functions would have been executable by `PUBLIC` by default.** Default privileges now revoke that for future migrations.
4. Rollback ordering bugs in 0006 (dependent function and table drops).
5. Polygon and bounding-box validators could throw on non-numeric input instead of rejecting it. Evaluation order is now fixed with `CASE`.

## What is NOT done (by design, later phases)
- No running API, worker, edge service, Keycloak realm, object store or real PostgreSQL server (5B–5G).
- The migrations have not yet run on a real PostgreSQL 16 server. PGlite is real PostgreSQL in WebAssembly, but 5B must re-run the suite on a server.
- No real concurrency test: PGlite is single-connection. Incident/evidence code counters and the audit chain lock are designed for concurrency but are untested under it until 5B.
- No detector, no camera ingest, no live video.
- The frontend still runs entirely on its in-browser demo data.

## Blockers and decisions outstanding
| Item | Owner | Blocks |
|---|---|---|
| **Object storage server.** `minio/minio` is archived and no longer maintained; the community edition is source-only (AGPL-3.0). Choose AIStor (commercial), SeaweedFS (Apache-2.0) or the government cloud's S3 service with object lock (ADR 0002) | Operating authority | 5F (evidence), production |
| **Retention values.** All ten are PROVISIONAL (ADR 0008) | Operating authority | Production |
| **Model licence gate.** YOLOX code is Apache-2.0, but the pretrained weights carry no stated licence, COCO terms need review, and the ONNX Runtime licence could not be fetched here (ADR 0006) | Legal + 5D | 5D adoption |
| **Frontend identity-matching remnants.** Face analysis panel, "No authorized identity match" step and reason, `DEMO_IDENTITIES` (ADR 0007) | 5G | Live mode |
| Frontend Supabase auth superseded by Keycloak (ADR 0002) | 5G | Live sign-in |
| Hardware benchmark before procurement | 5D | Procurement |
| Note: the frontend bundle is now 299.5 kB (was 340 kB) with no source change, because pnpm reinstalled `node_modules` exactly from `pnpm-lock.yaml` (previously npm-resolved). All frontend suites pass on it | — | — |

## Hand-off: how to implement Phase 5B
**Goal:** a running FastAPI service with Keycloak authentication, `/v1/me`, RBAC enforcement, audit context and health probes. The frontend is unchanged; demo mode stays the default.

1. **Local stack**: `infra/docker-compose.dev.yml` with:
   - PostgreSQL 16;
   - Keycloak (realm `ibvap`, clients `ibvap-console` public and `ibvap-api` bearer-only, four demo users matching `db/seed/demo_seed.sql` subjects `demo-admin`, `demo-commander`, `demo-operator`, `demo-analyst`, issuer set accordingly);
   - an S3-compatible store (development only, pending the storage decision).
2. **Migrations on a real server:**
   - port `db/scripts/migrate.mjs` to Python (same rules: checksums, one transaction per file, refuse edited files);
   - run it as the schema owner;
   - re-run `db/tests` against the server. Add a `pg` adapter to `helpers.mjs`, or port the tests to pytest; **both engines must stay green**.
3. **Service skeleton** `services/api` (FastAPI, Pydantic v2, SQLAlchemy 2 async or asyncpg):
   - generate models from `contracts/openapi.yaml`;
   - middleware for request id and structured JSON logs.
4. **Auth:**
   - verify the JWT against Keycloak JWKS (issuer, audience, expiry);
   - call `ibvap.resolve_login(iss, sub, email, name)`;
   - per request: `SET LOCAL ROLE ibvap_app` plus the `set_config` calls in `db/README.md`.
5. **Authorisation:**
   - enforce `x-permission` from the contract in a dependency;
   - map SQLSTATEs to problem details (ADR 0003 table);
   - return 404 for rows hidden by RLS.
6. **Endpoints for 5B:**
   - `GET /v1/me`, `/healthz`, `/readyz`, `/metrics`;
   - read-only `GET /v1/cameras`, `/v1/alerts`, `/v1/incidents` against the seed;
   - `POST /v1/alerts/{id}/acknowledge`, as the first write, proving the history, audit and `If-Match` path end to end.
7. **Tests:**
   - pytest with a disposable database;
   - contract tests with Schemathesis against `openapi.yaml`;
   - authorisation matrix tests per role;
   - move the frontend Playwright suites from the scratchpad into `tests/e2e/` and add CI (GitHub Actions or the target's CI): type-check, build, `pnpm test:backend`, API tests and e2e.
8. **Frontend:** add a data-source boundary (demo by default) without changing behaviour. The live source is wired in 5G.
9. **Exit:**
   - role comes from the server;
   - unauthenticated and unauthorised requests are rejected (tested);
   - an acknowledgement writes history and audit;
   - demo mode is unchanged;
   - all suites are green.
