# IBVAP API contracts

| File | What it defines |
|---|---|
| `openapi.yaml` | OpenAPI 3.1: operator API (Keycloak JWT), edge API (mTLS), SSE stream, health probes |
| `edge-events.schema.json` | JSON Schema 2020-12 for `POST /v1/edge/events` batches, with worked examples |
| `tests/contracts.test.mjs` | Validity, plus parity with the database and the existing frontend |

**Status:** contract only. Nothing implements it yet (Phase 5B onwards).

## What the tests guarantee (`pnpm contracts:test`)
- `openapi.yaml` validates against the official OpenAPI 3.1 schema, and every internal `$ref` resolves.
- Every operation has a unique `operationId` and an `x-permission`. Every permission code exists in `ibvap.permissions`, and every database permission (except the `sites.all` scope) is used by some endpoint.

  Special values:
  - `authenticated`: any signed-in user;
  - `public`: health probes;
  - `internal-network`: `/metrics`;
  - `edge.node`: an mTLS-authenticated edge node.
- Authentication per surface:
  - `/v1/edge/*` uses mTLS only;
  - probes are unauthenticated;
  - everything else uses Keycloak bearer auth and documents 401.
- Every versioned update requires `If-Match`.
- `BroadcastRequest` and `BroadcastReceipt` have exactly the fields of the TypeScript interfaces in `src/services/alertBroadcast.ts`, so the frontend's existing HTTP transport works unchanged.
- Every enum equals the database's `CHECK` list: statuses, severities, classes, zone types, sources, roles, retention classes, custody actions.
- The edge schema accepts its examples. It rejects extra fields (for example a `faceCrop` or `identity` field), an `objectClass` of `face`, out-of-frame boxes, LOITER without dwell time, and events without an id.

## Conventions
- **Versioning:** URL major version (`/v1`). Additive changes (new optional fields, endpoints or enum values) are minor. Anything else needs `/v2`.
- **Concurrency:** responses carry `ETag: "<version>"`; updates send `If-Match`. A stale version returns 412.
- **Idempotency:** `Idempotency-Key` on writes. It is stored for 24 h in `ibvap.api_idempotency_keys` together with a fingerprint of the request; reusing a key with a different request returns 422. For broadcasts, the key is the alert id.
- **Errors:** RFC 9457 problem details with `code` (the SQLSTATE or `IB…` code). The mapping is in [ADR 0003](../docs/adr/0003-api-realtime-and-jobs.md#error-contract).
- **Visibility:** reads of rows outside the operator's sites return 404, not 403, so existence is not revealed.
- **Demo data:** objects carry `source` (and cameras `mode`). Clients must label `DEMO` data visibly.
- **Out of scope:** facial images, biometric data and identities ([ADR 0007](../docs/adr/0007-no-biometric-identification.md)).

## Generating clients (Phase 5B/5G)
- TypeScript types for the frontend: `openapi-typescript contracts/openapi.yaml -o src/types/api.generated.ts`.
- Python models for the API and edge: `datamodel-code-generator`, from the same file.

Generated code is never edited by hand. Change the contract, then regenerate.
