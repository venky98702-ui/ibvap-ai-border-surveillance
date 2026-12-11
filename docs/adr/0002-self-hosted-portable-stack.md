# ADR 0002 — Self-hosted, provider-independent stack

Status: **Accepted**, with one open item (object storage server). Phase 5A, 25 Nov 2026.

## Context
The approved deployment targets are Indian government cloud infrastructure or on-premises servers.
Nothing may tie the platform to a single provider.

## Decision
| Concern | Choice | Portability rule |
|---|---|---|
| Database | **PostgreSQL 16** | Plain SQL migrations; no provider extensions. Only built-in features: `gen_random_uuid()`, `sha256()`, RLS, declarative partitioning, `NULLS NOT DISTINCT` |
| Identity | **Keycloak** (OIDC) | The API verifies standard JWTs through JWKS. Any OIDC provider could replace Keycloak without schema changes (`users.idp_issuer` + `idp_subject`) |
| Operator API | **FastAPI** (Python 3.12) | Container image; no serverless-specific APIs |
| Object storage | **Any S3-compatible store** | Code uses only the S3 API: put, get, presigned URLs, object lock, lifecycle. No vendor SDK features |
| Jobs and live updates | PostgreSQL (`outbox`, `LISTEN/NOTIFY`) | No additional broker (ADR 0003) |
| Video relay | MediaMTX (MIT) | Standard RTSP/WebRTC/HLS |

## Open item: the object storage server (verified 25 Nov 2026)
The approval named "MinIO or compatible S3 object storage". Checking the upstream repository found:
- `minio/minio` is **archived**, and its README states "This repository is no longer maintained".
- The community edition is distributed **as source only**; prebuilt binaries are no longer published.
- The server is **AGPL-3.0**. Supported builds are the commercial "AIStor" editions.

Because the platform depends only on the S3 API, this does not block Phase 5A or 5B; local development
can use any S3-compatible server. **Before production, the operating authority must choose one of:**
1. MinIO AIStor under a commercial licence.
2. A maintained open-source S3 server. SeaweedFS is **Apache-2.0** and was actively maintained when checked. Ceph RGW has mixed licensing; GitHub reports `NOASSERTION`, so it needs legal review.
3. The government cloud's native S3-compatible object service. This must support **object lock (WORM)**, which evidence integrity requires (ADR 0008).

## Consequences
- No managed-service lock-in. The same artefacts run in a government cloud or a server room.
- The team operates PostgreSQL, Keycloak and object storage itself: backups, upgrades, monitoring (Phase 5G runbooks).
- The frontend's existing Supabase Auth integration (`src/hooks/useAuth.tsx`, `src/lib/supabase.ts`) is **superseded** by Keycloak OIDC in Phase 5G. Supabase is not part of the approved stack.

## Alternatives rejected
- **Managed Supabase plus Vercel:** US-headquartered SaaS; conflicts with the approved hosting decision.
- **A cloud provider's proprietary database or identity:** prevents migration between providers.
