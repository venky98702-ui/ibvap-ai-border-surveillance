# ADR 0005 — Database conventions and migration practice

Status: **Accepted** (Phase 5A, 25 Nov 2026)

## Conventions
| Topic | Rule |
|---|---|
| Schema | Everything in `ibvap`; migration bookkeeping in `ibvap_meta.schema_migrations` |
| Keys | `uuid` primary keys (`gen_random_uuid()`); `bigint identity` for append-only/high-volume rows |
| Timestamps | `timestamptz` only. Mutable tables have `created_at`, `updated_at` and `version` (incremented by trigger) |
| Closed value sets | `text` + `CHECK (col in (...))`, not PostgreSQL enums, so values can be added in a plain migration. The contract tests compare these lists with OpenAPI |
| Workflows | Allowed transitions are **data** (`alert_status_transitions`, `incident_status_transitions`) with the required permission; a trigger enforces them and writes history in the same transaction |
| Optimistic concurrency | Writes go through `transition_*()` functions with the expected `version`. A stale version raises `IB409` → HTTP 412 |
| Idempotency | Unique keys: `alerts.idempotency_key`, `alert_deliveries.idempotency_key`, the `edge_event_receipts` PK, the `api_idempotency_keys` PK |
| Append-only | History, notes, custody, audit and zone versions: a trigger rejects UPDATE/DELETE (`IB003`) and the app role has no grant |
| Human codes | `INC-YYYY-NNNN`, `EVD-YYYY-NNNN` from `next_code()` (row-locked counter: no gaps, no duplicates) |
| Volume | `track_observations`, `camera_health_events` and `system_events` are range-partitioned monthly. `ensure_monthly_partitions()` creates partitions ahead; a default partition catches stragglers |
| Secrets | Never stored. `cameras.stream_secret_ref` names a credential held on the edge; a `CHECK` rejects URL-like values |

## Migration practice
- **Files:** `db/migrations/NNNN_name.sql` plus `NNNN_name.down.sql`. The runner refuses a migration without its rollback file.
- **One transaction per migration**, including its `schema_migrations` row, so a failure leaves nothing half-applied.
- **Applied migrations are immutable.** The runner stores a SHA-256 of each file and stops if an applied file changes. Fix forward with a new migration.
- **Expand/contract for live changes** (from 5B): add nullable column → backfill → enforce → drop the old column in a later release.
- **Rollback policy:**
  - `down` scripts exist for development and staging, and are tested: full and partial rollback, then re-apply.
  - **Production is forward-fix only.** Down scripts can drop data (0006 drops the audit log) and must never run against real data.
  - The production recovery path is point-in-time restore (Phase 5G).
- **Engines tested:**
  - **PostgreSQL 16.4** (target) and **PostgreSQL 19** (forward compatibility), both through PGlite.
  - Phase 5B re-runs the same suite against a real PostgreSQL 16 server.

## Consequences
- Workflow rules hold for every client, including scripts and future services, not only the API.
- Trigger logic must stay small and tested; it is covered by `db/tests/migrations.test.mjs`.
