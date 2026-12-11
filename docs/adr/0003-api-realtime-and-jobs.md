# ADR 0003 — One operator API, Server-Sent Events, PostgreSQL outbox; no Redis yet

Status: **Accepted** (Phase 5A, 25 Nov 2026)

## Decision
1. **A single versioned REST API (`/v1`, FastAPI) is the only way clients reach the data.**
   - All writes go through it, so validation, authorisation, idempotency and audit context live in one place.
   - The contract is `contracts/openapi.yaml`. The test suite checks it against the database (permissions, enums) and against the existing frontend broadcast transport.
2. **Live updates use Server-Sent Events** (`GET /v1/events/stream`):
   - Traffic is one-way, server → browser.
   - SSE works through HTTP proxies and reconnects natively with `Last-Event-ID`.
   - Postgres `LISTEN/NOTIFY` (raised by triggers in Phase 5E) feeds it.
   - Events are filtered per operator exactly like the REST reads.
3. **Background work uses a transactional outbox** (`ibvap.outbox`). Rows are written in the same transaction as the change that needs them, and the worker claims them with `FOR UPDATE SKIP LOCKED`. It covers:
   - alert fan-out;
   - evidence verification;
   - retention;
   - partition maintenance.
4. **Redis is not used.** Postgres already covers every current need:
   - queue: `outbox`;
   - pub/sub: `LISTEN/NOTIFY`;
   - idempotency: unique keys and `api_idempotency_keys`;
   - rate limiting: per instance at first.

   Revisit only on measured need: more SSE connections than one API instance can hold, sustained queue throughput above about 100 jobs/s, or a need for shared rate-limit state across instances.

## Error contract
RFC 9457 problem details. Database error codes map to HTTP:

| SQLSTATE | Meaning | HTTP |
|---|---|---|
| `IB001` | Illegal status transition | 409 |
| `IB002` | Immutable field changed | 409 |
| `IB003` | Append-only table modified | 500 (a bug; never expected from the API) |
| `IB004` | Legal hold prevents the action | 409 |
| `IB403` | Permission denied (trigger) | 403 |
| `42501` | Permission denied (grant/RLS) | 403 (or 404 for reads, to avoid revealing existence) |
| `IB409` | Version conflict (`If-Match`) | 412 |
| `IB422`, `23514` | Business rule / check constraint | 422 |
| `23505` | Duplicate | 409 (or idempotent replay where documented) |
| `23503` | Missing reference | 422 |
| `P0002` | Not found | 404 |

## Consequences
- One place to secure, rate-limit and observe.
- SSE needs sticky routing or a fan-out layer once there is more than one API instance. `LISTEN/NOTIFY` on every instance provides the fan-out, so no broker is needed.

## Alternatives rejected
- **Direct database access from the browser** (PostgREST/Supabase style): pushes workflow and audit rules into policies alone and widens the attack surface.
- **WebSockets:** bidirectional traffic is not needed.
- **Kafka/RabbitMQ:** operational weight without a current requirement.
