# Phase 5 — Architecture audit and proposal

Status: **approved with changes (25 Nov 2026); superseded where noted below.** Historical record of the proposal.

> **Superseded by the Phase 5A decisions.** Where this proposal and an ADR differ, the ADR wins:
> - Identity is **Keycloak**, not Supabase Auth ([ADR 0002](adr/0002-self-hosted-portable-stack.md), [0004](adr/0004-identity-and-authorisation.md)).
> - Hosting is self-hosted (government cloud or on-premises); managed Supabase and Vercel are not used.
> - The detector candidate is **YOLOX** behind an interchangeable interface ([ADR 0006](adr/0006-detection-stack.md)).
> - Face analysis is excluded entirely ([ADR 0007](adr/0007-no-biometric-identification.md)).
> - Retention values are provisional configuration ([ADR 0008](adr/0008-evidence-retention-legal-hold.md)).
> - The authoritative ER diagram is generated from the schema: [database-er.md](architecture/database-er.md). The diagram below is the earlier proposal.
Date: 24 Nov 2026. Inputs: the repository at the end of Step 4, `README.md`, the original platform specification (`src/imports/pasted_text/ibvap-platform-prompt.md`), and `docs/PRODUCTION_READINESS.md`.

Contents
1. Existing frontend architecture
2. State management
3. Existing API integrations
4. Camera and video architecture
5. Demo vs live: what is real today
6. Proposed architecture
7. Database design (ER diagram)
8. API specification
9. Technology stack
10. Hardware and infrastructure
11. Security risks
12. Phased roadmap
13. Reuse map
14. Phase 5A implementation plan
15. Decisions needed before Phase 5A

---

## 1. Existing frontend architecture

| Aspect | Current state |
|---|---|
| Build | Vite 8, React 19, TypeScript 5.7, Tailwind v4. Single-page app with route-level code splitting (initial bundle 340 kB) |
| Hosting | `vercel.json` rewrites every path to `index.html` (static SPA) |
| Routing | `react-router-dom` 7. Public routes: `/login`, `/signup`, `/forgot-password`. The 11 console routes sit under `ProtectedRoute` → `Layout` |
| Layout providers | `SystemStatusProvider` (fault registry) → `OperationsProvider` (shared session data) → `FleetFaultReporter` → `LayoutShell` |
| Shared modules | `lib/semantics.ts` (colour meaning), `components/ui.tsx`, `components/Modal.tsx` (focus trap, inert), `components/SurveillanceVideo.tsx` (feed state machine plus overlay layout) |
| Services | `services/demoData.ts` (seed data), `services/alertBroadcast.ts` (transport interface: simulated and HTTP) |
| Tests | 4 Playwright suites (105 + regression checks) and axe-core. **They live outside the repository**, in a scratchpad |

**No backend code exists in the repository**: no SQL, no Python, no `supabase/` directory, no OpenAPI. The README describes Supabase plus FastAPI plus YOLO as the intended design and lists endpoints, but none of it is implemented.

## 2. State management

| State | Where it lives | Lifetime |
|---|---|---|
| Auth user | `hooks/useAuth.tsx` (React state; Supabase session if configured) | Supabase session or demo flag |
| Alerts, incidents, tracks, zones, demo progress | `hooks/useOperations.tsx` (React context, seeded from `demoData.ts`) | Browser memory; lost on reload |
| Console preferences | `hooks/useSettings.ts` (`useSyncExternalStore` + `localStorage`) | Per device |
| System faults | `hooks/useSystemStatus.tsx` (registry; components report and clear) | Browser memory |
| Page-local data | `CameraNetwork`, `LiveSurveillance`, `BorderMap`, `SystemHealth`, `Analytics`, `EvidenceVault` and `Layout` read `DEMO_*` constants **directly** | Static |

**Consequence for Phase 5:** the shape of the state (the `Operations` interface plus the fault registry) is a good seam, but seven files bypass it and import demo constants directly. Every data read needs to go through one data-source boundary before live data can replace demo data.

## 3. Existing API integrations

| Integration | Status |
|---|---|
| Supabase Auth: password sign-in, Google OAuth, sign-up, reset | Implemented in `useAuth.tsx`; inactive (no env). **Role is hard-coded to `"OPERATOR"` on the client**; no profile or role lookup |
| Supabase DB / Storage / Realtime | Not used anywhere |
| Alert distribution | `alertBroadcast.ts`: `POST {VITE_ALERT_API_URL}/alerts/{id}/broadcasts` with `Idempotency-Key`, 3-attempt backoff, 409 replay and in-flight de-duplication. Verified against a mock; no server exists |
| AI service (`VITE_AI_API_URL` in README) | Referenced in README only; no client code |
| WebSocket `/ws/events` | Referenced in README/spec only |

## 4. Camera and video architecture

- `SurveillanceVideo` plays `<video src="/videos/*.mp4" loop>`: five 8-second, 720p demo clips (17.9 MB) shipped in `public/`. CAM-06 has no source and is `OFFLINE`.
- Its **feed state machine is real and reusable**: `connecting → live → reconnecting (backoff 1.5/3/6 s) → disconnected`, plus `unavailable` and `simulated`. It reports faults to the header.
- **Overlays** are absolutely positioned HTML labels over a 0–100 SVG coordinate space with collision-aware placement. They take `Detection[]` and zones as props, so they are agnostic to where detections come from.
- PTZ is a CSS transform of the local view (labelled "DIGITAL PTZ · VIEW ONLY").
- No RTSP, no WebRTC/HLS, no camera control, no frame timestamps. Overlay boxes are not synchronised to video time, because demo detections come from a script.

## 5. Demo vs live: what is real today

| Capability | Today | Status |
|---|---|---|
| Video | Looped MP4 demo clips | Demo |
| Detections, tracks, zone entries | Scripted 10-step scenario | Demo |
| Face analysis | `Math.random()` result | Demo, and **must not exist in live mode** (see §11) |
| Alerts and incident workflow | Real UI state machine; in-memory | Session only |
| Alert distribution | Simulated transport (HTTP transport ready) | Demo |
| Camera health | Static `status` field plus real `<video>` error handling | Partly real (browser playback only) |
| Analytics, System Health | Static or random numbers, labelled | Demo |
| Evidence | Metadata only; truncated placeholder hashes | Demo |
| Auth | Supabase client wired, not configured; demo bypass | Not live |
| Settings | Persisted per device; real effects | Real (client only) |

---

## 6. Proposed architecture

```mermaid
flowchart TB
  subgraph SITE["Border site (edge node, one per post / sector)"]
    CAM["IP / RTSP cameras<br/>(ONVIF, thermal, NV)"] -->|RTSP over isolated VLAN| ING
    subgraph EDGE["ibvap-edge (Python service)"]
      ING["Stream ingest<br/>PyAV/FFmpeg + NVDEC<br/>health, heartbeats, reconnect"] --> DET["Detector<br/>ONNX/TensorRT"]
      DET --> TRK["Tracker<br/>ByteTrack"]
      TRK --> ZON["Zone engine<br/>enter / exit / loiter / restricted"]
      ZON --> RUL["Event rules<br/>severity, de-dupe, escalation"]
      RUL --> OUT[("Outbox<br/>SQLite WAL")]
      ING --> CLIP[("Rolling clip buffer<br/>72 h")]
      RUL -->|snapshot + clip on alert| CLIP
    end
    CAM --> MTX["MediaMTX<br/>RTSP → WebRTC / LL-HLS"]
  end

  OUT -->|"HTTPS + mTLS, batched, idempotent"| GW
  CLIP -->|"presigned upload + SHA-256"| OBJ
  MTX -.->|"on-demand live view via relay / VPN"| UI

  subgraph CLOUD["Central platform (cloud or government data centre)"]
    GW["ibvap-api (FastAPI)<br/>edge ingest · operator API · SSE"] --> PG[("PostgreSQL 16<br/>RLS · audit · outbox")]
    GW --> OBJ[("Object storage<br/>S3-compatible, object lock")]
    PG -->|LISTEN/NOTIFY| GW
    WRK["ibvap-worker<br/>alert fan-out, retention, evidence verify"] --> PG
    WRK --> NOTI["Notification channels<br/>console push · SMS · pager · email"]
    AUTH["Identity provider<br/>Supabase Auth (GoTrue) or Keycloak — OIDC JWT"]
  end

  UI["Operator dashboard<br/>(existing React app)"] -->|"REST + SSE, JWT"| GW
  UI -->|login| AUTH
  GW -->|verify JWT via JWKS| AUTH
```

### Key decisions (proposed)

1. **The edge owns all video and inference.** Raw video never goes to the cloud. Only events, snapshots and incident clips are uploaded. Border uplinks (4G, satellite) are thin and intermittent, so the edge must keep working offline: an outbox holds events, and a rolling buffer holds video.
2. **A single operator API (FastAPI) in front of Postgres.** The frontend talks to one versioned REST API plus a Server-Sent Events stream. All writes go through the API, so validation, RBAC, workflow rules and audit logging live in one place. Postgres row-level security stays enabled as defence in depth.
3. **SSE rather than WebSockets** for live updates. Traffic is server → browser only. SSE works through proxies, reconnects automatically with `Last-Event-ID`, and needs no extra infrastructure. Postgres `LISTEN/NOTIFY` feeds it.
4. **No Redis at first.** Postgres covers the actual requirements:
   - job queue: an `outbox` table with `FOR UPDATE SKIP LOCKED`;
   - pub/sub: `LISTEN/NOTIFY`;
   - idempotency: unique constraints.

   Revisit only if one API instance cannot hold the SSE fan-out, or the job queue exceeds about 100 jobs/s.
5. **A portable stack.** Postgres, any S3-compatible store and any OIDC provider. Supabase (already in the frontend and the spec) can be the managed option *or* self-hosted. The same design runs on-premises or in a government cloud if data-residency rules require it.
6. **Demo mode is a separate data source**, not a flag sprinkled through the code. The existing demo scenario keeps running against an in-browser source, and live mode uses the API. Production builds can compile demo mode out.

---

## 7. Database design

PostgreSQL 16. UUID primary keys unless noted. Every table has `created_at timestamptz not null default now()`; mutable tables also have `updated_at` and a `version int` used for optimistic concurrency (`If-Match`).

```mermaid
erDiagram
  ROLES ||--o{ ROLE_PERMISSIONS : grants
  PERMISSIONS ||--o{ ROLE_PERMISSIONS : in
  USERS ||--o{ USER_ROLES : has
  ROLES ||--o{ USER_ROLES : assigned
  USERS ||--o{ USER_SITE_SCOPES : "scoped to"
  SITES ||--o{ USER_SITE_SCOPES : ""
  SITES ||--o{ EDGE_NODES : hosts
  SITES ||--o{ CAMERAS : contains
  EDGE_NODES ||--o{ CAMERAS : processes
  CAMERAS ||--o{ CAMERA_HEALTH_EVENTS : reports
  EDGE_NODES ||--o{ SYSTEM_EVENTS : emits
  CAMERAS ||--o{ ZONES : defines
  ZONES ||--o{ ZONE_VERSIONS : "history"
  CAMERAS ||--o{ TRACKS : observes
  TRACKS ||--o{ TRACK_OBSERVATIONS : sampled
  TRACKS ||--o{ ZONE_EVENTS : triggers
  ZONES ||--o{ ZONE_EVENTS : ""
  TRACKS ||--o{ ALERTS : raises
  ZONES ||--o{ ALERTS : ""
  CAMERAS ||--o{ ALERTS : ""
  ALERTS ||--o{ ALERT_STATUS_HISTORY : "state changes"
  ALERTS ||--o{ ALERT_DELIVERIES : "fan-out"
  INCIDENTS ||--o{ INCIDENT_ALERTS : groups
  ALERTS ||--o{ INCIDENT_ALERTS : ""
  INCIDENTS ||--o{ INCIDENT_STATUS_HISTORY : ""
  INCIDENTS ||--o{ INCIDENT_NOTES : "append-only"
  INCIDENTS ||--o{ EVIDENCE : "supported by"
  TRACKS ||--o{ EVIDENCE : depicts
  EVIDENCE ||--o{ EVIDENCE_CUSTODY_EVENTS : "chain of custody"
  USERS ||--o{ AUDIT_LOG : performs
  USERS ||--o{ NOTIFICATION_SUBSCRIPTIONS : wants

  USERS {
    uuid id PK "= auth provider subject"
    text email UK
    text full_name
    bool active
    timestamptz last_login_at
  }
  ROLES {
    smallint id PK
    text code UK "ADMIN|COMMANDER|OPERATOR|ANALYST"
  }
  PERMISSIONS {
    text code PK "alerts.ack, zones.write, evidence.download …"
  }
  SITES {
    uuid id PK
    text code UK
    text name
    text sector
    numeric lat
    numeric lng
  }
  EDGE_NODES {
    uuid id PK
    uuid site_id FK
    text name
    text cert_fingerprint UK
    text software_version
    timestamptz last_heartbeat_at
    text status
  }
  CAMERAS {
    uuid id PK
    text code UK "CAM-01"
    uuid site_id FK
    uuid edge_node_id FK
    text type
    text stream_secret_ref "never the URL"
    int nominal_fps
    text resolution
    text status
    bool ai_enabled
    int version
  }
  CAMERA_HEALTH_EVENTS {
    bigint id PK
    uuid camera_id FK
    text status
    text reason
    real observed_fps
    int latency_ms
    timestamptz occurred_at
  }
  ZONES {
    uuid id PK
    uuid camera_id FK
    text name
    text type "SAFE|WARNING|RESTRICTED|CRITICAL"
    jsonb polygon "normalised 0..1"
    smallint risk_weight
    int loiter_seconds
    bool active
    int version
  }
  ZONE_VERSIONS {
    uuid zone_id FK
    int version
    jsonb snapshot
    uuid changed_by
    timestamptz changed_at
  }
  TRACKS {
    uuid id PK
    uuid camera_id FK
    text edge_track_id "P-021"
    text object_class
    real max_confidence
    text risk_level
    smallint threat_score
    text model_version
    timestamptz first_seen_at
    timestamptz last_seen_at
    text status
  }
  TRACK_OBSERVATIONS {
    bigint id PK
    uuid track_id FK
    timestamptz observed_at
    jsonb bbox
    real confidence
    uuid zone_id
  }
  ZONE_EVENTS {
    bigint id PK
    uuid track_id FK
    uuid zone_id FK
    text kind "ENTER|EXIT|LOITER"
    int dwell_seconds
    timestamptz occurred_at
  }
  ALERTS {
    uuid id PK
    text idempotency_key UK
    uuid camera_id FK
    uuid track_id FK
    uuid zone_id FK
    text source "EDGE|OPERATOR|DEMO"
    text rule
    text severity
    text status
    smallint escalation_level
    text title
    text description
    timestamptz raised_at
    int version
  }
  ALERT_STATUS_HISTORY {
    bigint id PK
    uuid alert_id FK
    text from_status
    text to_status
    uuid actor_id
    text note
    timestamptz at
  }
  ALERT_DELIVERIES {
    uuid id PK
    uuid alert_id FK
    text channel
    text recipient
    text idempotency_key UK
    text status
    int attempts
    text last_error
    timestamptz delivered_at
  }
  INCIDENTS {
    uuid id PK
    text code UK "INC-2026-0004"
    text status
    text risk_level
    smallint risk_score
    text threat_type
    uuid primary_camera_id FK
    uuid owner_id FK
    timestamptz opened_at
    timestamptz resolved_at
    text resolution
    int version
  }
  INCIDENT_ALERTS {
    uuid incident_id FK
    uuid alert_id FK
  }
  INCIDENT_STATUS_HISTORY {
    bigint id PK
    uuid incident_id FK
    text from_status
    text to_status
    uuid actor_id
    timestamptz at
  }
  INCIDENT_NOTES {
    uuid id PK
    uuid incident_id FK
    uuid author_id FK
    text body
    timestamptz created_at
  }
  EVIDENCE {
    uuid id PK
    text code UK
    uuid incident_id FK
    uuid camera_id FK
    uuid track_id FK
    text kind "SNAPSHOT|CLIP"
    text storage_key
    char64 sha256 "computed at edge"
    bigint bytes
    timestamptz captured_at
    text review_status
    bool legal_hold
  }
  EVIDENCE_CUSTODY_EVENTS {
    bigint id PK
    uuid evidence_id FK
    text action "UPLOADED|VERIFIED|VIEWED|DOWNLOADED|EXPORTED"
    uuid actor_id
    inet ip
    timestamptz at
  }
  AUDIT_LOG {
    bigint id PK
    text actor_type "USER|EDGE|SYSTEM"
    uuid actor_id
    text action
    text entity_type
    uuid entity_id
    jsonb before
    jsonb after
    inet ip
    text request_id
    char64 prev_hash
    timestamptz at
  }
  SYSTEM_EVENTS {
    bigint id PK
    text source
    text level
    text code
    jsonb detail
    timestamptz at
  }
  NOTIFICATION_SUBSCRIPTIONS {
    uuid user_id FK
    text channel
    text min_severity
    uuid site_id
  }
```

Also: an `outbox` table for worker jobs (`id`, `kind`, `payload jsonb`, `run_after`, `attempts`, `locked_until`). It is not drawn, because it is infrastructure rather than domain data.

### Integrity rules
- **Idempotency:**
  - `alerts.idempotency_key` is the edge-generated `{edge_node_id}:{event_uuid}`, so a replayed upload cannot create a second alert;
  - `alert_deliveries.idempotency_key` is `{alert_id}:{channel}:{recipient}`;
  - `incidents.code` is generated by a sequence per year.
- **State machines in the database:** `CHECK` constraints plus a transition function reject illegal moves (for example `RESOLVED → ACKNOWLEDGED`). Each transition writes its `*_status_history` row **in the same transaction**.
- **Append-only tables:** `audit_log`, `incident_notes`, `*_status_history` and `evidence_custody_events`. `UPDATE` and `DELETE` are revoked from the application role, and `audit_log.prev_hash` chains each row to the previous one, so tampering is detectable.
- **Secrets stay out of the database.** `cameras.stream_secret_ref` points to a credential held on the edge node (OS keyring or a secrets manager). RTSP URLs with passwords never reach the database or the browser.

### Indexes (initial)
| Table | Indexes |
|---|---|
| `alerts` | `(status, severity, raised_at desc)`, `(camera_id, raised_at desc)`, `(track_id)` |
| `incidents` | `(status, opened_at desc)`, `(owner_id) where status in ('NEW','ACKNOWLEDGED','INVESTIGATING')` |
| `tracks` | `(camera_id, last_seen_at desc) where status = 'ACTIVE'` |
| `track_observations` | `(track_id, observed_at)`; BRIN on `observed_at` |
| `camera_health_events` | `(camera_id, occurred_at desc)`; BRIN on `occurred_at` |
| `audit_log` | `(entity_type, entity_id, at desc)`, `(actor_id, at desc)`; BRIN on `at` |
| `evidence` | `(incident_id)`, `(sha256)` |

### Retention (proposed defaults; the operating authority must confirm them)
| Data | Retention | Mechanism |
|---|---|---|
| `track_observations` | 30 days | Monthly partitions, dropped by the worker |
| `camera_health_events`, `system_events` | 90 days | Monthly partitions |
| Tracks and zone events not linked to an alert | 180 days | Worker purge |
| Alerts, incidents, notes, history | 7 years | Archived, not deleted |
| Evidence linked to an incident | Per legal hold; otherwise 7 years | Object lock (compliance mode) |
| Evidence not linked to an incident | 30 days | Bucket lifecycle rule |
| Edge clip buffer | 72 hours rolling | Edge disk |
| `audit_log` | 7 years minimum; never purged by the application | Partitioned, archived |

---

## 8. API specification (v1)

Base path `/v1`. JSON throughout. Errors use RFC 9457 problem details.

**Authentication:**
- operators send `Authorization: Bearer <OIDC JWT>`;
- edge nodes use mutual TLS with a per-node client certificate.

**Write requests:**
- every write accepts an `Idempotency-Key`;
- updates to versioned records require `If-Match: <version>` and return `412` on a conflict.

**Lists** are cursor-paginated: `?cursor=&limit=`.

### Edge → cloud (mTLS; scoped to the node's own cameras)
| Method & path | Purpose |
|---|---|
| `GET /v1/edge/config` | Cameras, zones, rule thresholds and model config for this node (`ETag`) |
| `POST /v1/edge/heartbeat` | Node status, software and model versions, queue depth, GPU load |
| `POST /v1/edge/camera-health` | Batched camera status transitions |
| `POST /v1/edge/events` | Batched envelope: `track.upsert`, `zone.event`, `alert.raise`. Each item has an `event_id`; duplicates are acknowledged, not re-applied |
| `POST /v1/edge/evidence` | Returns a presigned upload URL for a snapshot or clip |
| `POST /v1/edge/evidence/{id}/finalize` | Edge-computed SHA-256; the server verifies it against the uploaded object |

### Operator API (JWT + RBAC)
| Method & path | Permission | Purpose |
|---|---|---|
| `GET /v1/me` | any | Profile, roles, permissions, site scopes (replaces the hard-coded role) |
| `GET /v1/cameras`, `GET /v1/cameras/{id}` | `cameras.read` | Includes current health |
| `POST /v1/cameras`, `PATCH /v1/cameras/{id}` | `cameras.write` (ADMIN) | Register or update. Stream credentials are set on the edge, never here |
| `GET /v1/cameras/{id}/health?from&to` | `cameras.read` | Health history |
| `POST /v1/cameras/{id}/stream-session` | `video.view` | Short-lived WebRTC (WHEP) or HLS URL. Audited |
| `GET/POST/PATCH/DELETE /v1/zones…` | `zones.write` (ADMIN, COMMANDER) | Versioned; pushed to the edge through config |
| `GET /v1/tracks?status=ACTIVE&camera_id=` | `tracks.read` | |
| `GET /v1/alerts?status&severity&camera_id&cursor` | `alerts.read` | |
| `POST /v1/alerts/{id}/acknowledge`, `/investigate`, `/resolve`, `/escalate` | `alerts.ack`, `alerts.manage` | Transition plus history plus audit, in one transaction |
| `GET /v1/alerts/{id}/history` | `alerts.read` | |
| `POST /v1/alerts/{id}/broadcasts` | `alerts.broadcast` | **Same contract as the existing `alertBroadcast.ts` HTTP transport** |
| `GET /v1/alerts/{id}/broadcasts` | `alerts.read` | Delivery status per channel |
| `GET/POST /v1/incidents`, `GET /v1/incidents/{code}` | `incidents.*` | |
| `POST /v1/incidents/{code}/transition` | `incidents.manage` | `{to, resolution?}` |
| `POST /v1/incidents/{code}/alerts` | `incidents.manage` | Link alerts |
| `GET/POST /v1/incidents/{code}/notes` | `incidents.note` | Append-only |
| `GET /v1/evidence?incident=`, `GET /v1/evidence/{code}` | `evidence.read` | |
| `POST /v1/evidence/{code}/download-url` | `evidence.download` | 60-second signed URL. Writes a custody event |
| `PATCH /v1/evidence/{code}/review` | `evidence.review` | `VERIFIED` or `FLAGGED` |
| `GET /v1/analytics/summary\|timeseries\|sectors?from&to` | `analytics.read` | Computed from stored events, not static |
| `GET /v1/system/health` | `system.read` | Edge nodes, cameras, API, database, worker, queue depth |
| `GET /v1/audit?entity_type&entity_id&actor&from&to` | `audit.read` (ADMIN) | |
| `GET /v1/events/stream` (SSE) | any authenticated | `alert.*`, `incident.*`, `track.*`, `camera.health`, `system.fault`; supports `Last-Event-ID` |

### Operations
| Path | Purpose |
|---|---|
| `GET /healthz` | Process is up |
| `GET /readyz` | Database and storage reachable, migrations current |
| `GET /metrics` | Prometheus metrics |

### Role → permission matrix (initial)
| Permission | ADMIN | COMMANDER | OPERATOR | ANALYST |
|---|:-:|:-:|:-:|:-:|
| Read cameras, alerts, incidents, tracks; view video | ✓ | ✓ | ✓ | ✓ (read-only; video optional) |
| Ack / investigate / resolve alerts; incident notes | ✓ | ✓ | ✓ | |
| Create or resolve incidents; escalate | ✓ | ✓ | ✓ (create), resolve configurable | |
| Zones write | ✓ | ✓ | | |
| Evidence download / export | ✓ | ✓ | | ✓ (audited) |
| Cameras write, users and roles, audit read | ✓ | | | |

---

## 9. Recommended technology stack

| Layer | Recommendation | Why | Alternatives considered |
|---|---|---|---|
| Frontend | **Keep**: React 19, Vite, Tailwind v4. Add TanStack Query (~13 kB gzip) for server cache, retries and invalidation | Existing app; no redesign | SWR (lighter, fewer mutation features) |
| API contracts | OpenAPI 3.1 as the source of truth; `openapi-typescript` generates frontend types | One contract for the browser, edge and tests | Hand-written types (drift) |
| Cloud API | **Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2 (async), Alembic** | Same language as the edge and ML; spec already names FastAPI | Node/Hono (would split languages) |
| Database | **PostgreSQL 16** | Relational workflow data, RLS, `LISTEN/NOTIFY`, partitioning | — |
| Identity | **Supabase Auth** (already wired; OIDC JWT) for managed hosting; **Keycloak** where on-premises or sovereign hosting is required | Both issue standard JWTs; the API verifies through JWKS either way | Custom auth (no) |
| Object storage | S3-compatible with **object lock**: Supabase Storage, AWS S3, or **MinIO** on-premises | Evidence immutability | Filesystem (no WORM) |
| Live updates | **SSE** from FastAPI, fed by `LISTEN/NOTIFY` | One-way, proxy-friendly, no extra service | Supabase Realtime (ties live updates to Supabase; still possible); WebSockets |
| Jobs | Postgres `outbox` with `SKIP LOCKED` in `ibvap-worker` | Exactly what is needed; no new infrastructure | Redis/RQ, Celery (add later only if measured) |
| Edge runtime | Python 3.12; **PyAV / FFmpeg with NVDEC**; **ONNX Runtime with the TensorRT execution provider** | Hardware decode and inference with a model-agnostic interface | **NVIDIA DeepStream** (highest stream density; adopt if needed after benchmarks) |
| Detector | Licence decision required (§15). Options: **Ultralytics YOLO11** (best tooling; AGPL-3.0 or paid enterprise licence) · **YOLOX / RTMDet** (Apache-2.0) · **RT-DETR** (Apache-2.0) · **NVIDIA PeopleNet** (TAO, for Jetson) | Person and vehicle at long range | — |
| Thermal / night vision | Fine-tune on thermal data (for example the FLIR ADAS dataset); validate separately | COCO-trained models degrade on thermal imagery | — |
| Tracker | **ByteTrack** (MIT); BoT-SORT if appearance re-ID is needed | Robust multi-object tracking, cheap | DeepSORT (older) |
| Zone engine | Shapely point-in-polygon on the track's foot-point, enter/exit hysteresis, per-zone loiter timer | Deterministic, testable | — |
| Edge buffering | SQLite (WAL) outbox, plus a rolling MP4 segment buffer | Survives reboots and uplink loss | — |
| Video to browser | **MediaMTX** (MIT) on the edge: RTSP → WebRTC (WHEP) or LL-HLS | Sub-second latency; no transcoding | go2rtc, Janus |
| Observability | Structured JSON logs, OpenTelemetry traces, Prometheus metrics, Sentry for the frontend | — | — |
| Packaging | Docker images; `docker compose` for development and edge; Kubernetes or managed containers for the cloud | — | — |

---

## 10. Hardware and infrastructure

The figures below are **planning estimates**. Phase 5D must benchmark the chosen model on the target hardware before procurement. Nothing here has been measured, because the development machine (Apple M2, 8 GB) has no NVIDIA GPU.

| Component | Planning figure |
|---|---|
| Inference rate | 5–10 fps per camera is enough for people and vehicles at border ranges (decode at full rate, infer on every 3rd–5th frame) |
| Small post (4–8 cameras) | NVIDIA Jetson Orin NX 16 GB or AGX Orin; TensorRT FP16/INT8; NVDEC decode |
| Sector hub (16–48 cameras) | 1U server, 1–2 × NVIDIA L4 (or RTX 4000 Ada), 64 GB RAM, NVMe |
| Edge storage | Around 2 Mbps per 1080p stream ≈ **21.6 GB per camera per day**. A 72-hour buffer is about 65 GB per camera, so 8 cameras need about 0.5 TB of NVMe plus headroom |
| Uplink | Events are about 1 KB each; a snapshot is about 100 kB; a 30-second incident clip is about 8 MB. Live viewing costs 1.5–4 Mbps per *watched* stream, on demand only. Plan for 4G or satellite with outages: the edge buffers about 7 days of events |
| Site | UPS sized for graceful shutdown; PoE switch; cameras on an isolated VLAN; GPS or NTP time source (evidence timestamps); ruggedised enclosure |
| Cloud (start) | Postgres 4 vCPU / 16 GB with point-in-time recovery; 2 × API instances; 1 × worker; object storage with object lock and cross-region (or cross-site) replication |
| Backup | Postgres continuous WAL archiving (PITR, RPO ≤ 5 min), a daily logical dump to a separate account, a quarterly restore drill; evidence bucket versioning plus replication |

---

## 11. Security risks

| # | Risk | Where today | Mitigation |
|---|---|---|---|
| 1 | **Client decides the role**: `useAuth` sets `role: "OPERATOR"` | `src/hooks/useAuth.tsx` | Roles come only from `GET /v1/me`; every endpoint authorises server-side; RLS as backstop |
| 2 | **Demo bypass in production**: "Enter demo mode" logs anyone into the console UI | `LoginPage`, `useAuth.enterDemo` | Build-time `VITE_DEMO_MODE`; production builds exclude the demo source and route |
| 3 | Bundled frontend env vars | `VITE_*` | Only public values (Supabase anon key, API base URL). No service keys, RTSP credentials or API secrets. Add a CI check that fails on `service_role`, `secret` or `password` in `dist/` |
| 4 | RTSP credentials | The spec suggests storing `rtsp_url` in the DB | Credentials stay on the edge (keyring or secrets manager); the DB stores a reference; RTSP never leaves the site network |
| 5 | Compromised edge node | — | Per-node mTLS certificate; the API only accepts events for that node's cameras; certificates are revocable; signed edge software updates |
| 6 | Evidence tampering | Hashes are placeholders | SHA-256 at the edge before upload; server re-hash on finalise; object lock; custody log |
| 7 | Audit tampering | — | Append-only privileges and a hash chain; ship to an external log store |
| 8 | **Face analysis** | Demo random result | Biometric identification of the public needs a specific legal basis, a data-protection assessment and bias testing. **Exclude it from live mode** until legal approval; keep the demo panel demo-only |
| 9 | AI false positives / automation bias | — | The human decides; the UI already states this. Show model version and confidence; measure precision and recall per site; no automatic response actions |
| 10 | Token theft / XSS | supabase-js keeps the session in `localStorage` | Strict CSP (no inline scripts), dependency audit, short JWT lifetime; consider a backend-for-frontend with httpOnly cookies for live deployments |
| 11 | Alert flooding / denial of service | — | Per-track and per-zone de-duplication and cooldown at the edge; rate limits on the API; escalation instead of repetition |
| 12 | Data residency | Vercel and Supabase are US-headquartered SaaS | Confirm the hosting policy with the authority. The proposed stack is fully self-hostable |
| 13 | Model licence (AGPL-3.0 for Ultralytics) | Named in the spec | Buy an enterprise licence or use Apache-2.0 models (§15) |
| 14 | Time integrity | — | GPS or NTP discipline on edge nodes; reject events with large clock skew; record both edge and server time |
| 15 | Transport | — | HTTPS only (HSTS), TLS 1.2+, mTLS for the edge, private networking between API and database |

---

## 12. Phased roadmap

Every phase ends with the frontend type-check, production build, the existing Playwright and axe suites (moved into the repository in 5B), plus that phase's backend tests, and a completed/incomplete note in `docs/`.

| Phase | Deliverables | Exit criteria |
|---|---|---|
| **5A** Architecture and database | ADRs, OpenAPI v1, edge event schema, SQL migrations, RLS, demo seed, migration tests | Migrations apply and roll forward cleanly; constraints and state machines tested; OpenAPI lints; frontend untouched and green |
| **5B** Backend foundation and auth | `services/api` (FastAPI): JWT verification, `/v1/me`, RBAC, audit middleware, health endpoints, structured logs; `docker compose` for development; frontend data-source boundary with the demo source as default; tests moved into the repo and CI | Role comes from the server; unauthenticated and unauthorised requests rejected (tested); demo mode unchanged |
| **5C** Cameras and health | `services/edge` ingest with reconnect and heartbeat; MediaMTX; `/v1/edge/*` health and config; camera APIs; `SurveillanceVideo` gains a WebRTC/HLS source | A real RTSP test stream (an FFmpeg-generated source in development) shows as live; unplugging it raises a health fault end to end |
| **5D** Detection and tracking | Detector interface, ONNX/TensorRT backends, ByteTrack, zone engine (enter, restricted, loiter), event rules, edge outbox; **benchmark report** | Measured precision and recall on a labelled clip set; fps per hardware tier; replayed uploads do not duplicate |
| **5E** Alerts and incidents | Persistent alerts and incidents with history; worker fan-out (console, plus one external channel); escalation timers; SSE stream; frontend live source for alerts and incidents | Two browsers see the same state live; every transition is in `audit_log`; delivery retries and idempotency tested |
| **5F** Evidence and analytics | Presigned upload, hash verification, custody log, download URLs; analytics queries | A tampered object fails verification; every download is logged; analytics match the raw data |
| **5G** Integration and deployment | All pages on the live source; CSP and security headers; observability; backup and restore drill; runbooks; staging and production environments | Security review; restore drill passed; load test at the target camera count |

---

## 13. Reuse map

| Existing | Verdict |
|---|---|
| `lib/semantics.ts`, `components/ui.tsx`, `components/Modal.tsx`, all styling | **Reuse unchanged** |
| `SurveillanceVideo` feed state machine, overlay layout, fault reporting | **Reuse.** Add a stream-source adapter (MP4 for demo, WHEP/HLS for live); detections arrive from SSE |
| `hooks/useOperations.tsx` (`Operations` shape, `findIncidentForAlert`) | **Reuse the interface**; the demo provider stays, and a live provider implements the same hooks over the API |
| `hooks/useSystemStatus.tsx` | **Reuse.** Live faults come from `/v1/system/health` and SSE `system.fault` |
| `services/alertBroadcast.ts` | **Reuse.** The HTTP transport already matches `POST /v1/alerts/{id}/broadcasts`; base URL becomes the API |
| `hooks/useSettings.ts` | Reuse (client preferences) |
| `types/index.ts` | Keep the names; generate from OpenAPI in 5B and alias, so the pages do not change |
| `services/demoData.ts` + Command Center demo engine | **Keep as the demo source**; also ported to `db/seed/demo_seed.sql` |
| `hooks/useAuth.tsx` | **Modify.** Role and profile from `/v1/me`; demo mode behind a build flag |
| 7 files importing `DEMO_*` directly | **Modify** to read through the data-source hooks |
| FaceAnalysisPanel | Demo only; excluded from live builds (§11-8) |

---

## 14. Phase 5A implementation plan

**Scope:** contracts and database only. **No frontend runtime code changes**, and no backend service yet. This phase is reversible: it only adds files.

### Files to create
| Path | Content |
|---|---|
| `docs/adr/0001-hybrid-edge-cloud.md` | Edge owns video and inference; events, snapshots and clips go up; offline buffering |
| `docs/adr/0002-api-realtime.md` | Single FastAPI operator API + SSE; Postgres outbox; no Redis initially |
| `docs/adr/0003-identity-and-rbac.md` | OIDC JWT (Supabase Auth or Keycloak), role → permission model, server-side authorisation |
| `docs/adr/0004-detection-stack.md` | Detector interface; model shortlist and licence decision; benchmark protocol for 5D |
| `docs/adr/0005-data-retention.md` | Retention table (§7), partitioning, legal hold |
| `contracts/openapi.yaml` | Full v1 spec from §8 with schemas, problem details, permissions as `x-permission` |
| `contracts/edge-events.schema.json` | Event envelope (`event_id`, `edge_node_id`, `camera_id`, `kind`, `occurred_at`, payload per kind) |
| `contracts/README.md` | How contracts are versioned and generated |
| `db/migrations/0001_identity.sql` | `users`, `roles`, `permissions`, `role_permissions`, `user_roles`, `user_site_scopes`; seed of roles and permissions |
| `db/migrations/0002_sites_cameras.sql` | `sites`, `edge_nodes`, `cameras`, `camera_health_events` (partitioned), `system_events` |
| `db/migrations/0003_zones_tracks.sql` | `zones`, `zone_versions`, `tracks`, `track_observations` (partitioned), `zone_events` |
| `db/migrations/0004_alerts_incidents.sql` | `alerts`, `alert_status_history`, `alert_deliveries`, `incidents`, `incident_alerts`, `incident_status_history`, `incident_notes`, code sequence, transition functions |
| `db/migrations/0005_evidence_audit.sql` | `evidence`, `evidence_custody_events`, `audit_log` (hash chain trigger), `notification_subscriptions`, `outbox` |
| `db/migrations/0006_security.sql` | Application roles, revoked `UPDATE`/`DELETE` on append-only tables, RLS policies by site scope and permission |
| `db/seed/demo_seed.sql` | `demoData.ts` ported (6 cameras, 3 zones, 5 alerts, 3 incidents, 3 evidence records), marked `source = 'DEMO'` |
| `db/tests/run.mjs` | Applies all migrations to **PGlite** (in-process Postgres, no Docker), then asserts constraints, state transitions, idempotency, append-only enforcement and RLS |
| `db/README.md` | How to run migrations locally and against Postgres 16 |
| `.env.example` | Documents public vs server-only variables; no values |

### Files to modify
| Path | Change |
|---|---|
| `package.json` | Dev-only: add `@electric-sql/pglite`, `@redocly/cli`; scripts `db:test`, `contracts:lint`. No runtime dependencies |
| `README.md` | Link to the ADRs and this audit; correct the "Technology Stack" section to match what is implemented versus planned |

### Verification at the end of 5A
1. `npm run db:test`: migrations apply in order; seeds load. It asserts that:
   - an illegal alert transition fails;
   - a duplicate `idempotency_key` is rejected;
   - `UPDATE` on `audit_log` fails for the application role;
   - RLS hides another site's rows.
2. `npm run contracts:lint`: OpenAPI is valid.
3. Frontend type-check, production build, and the Step 4 Playwright and axe suites: unchanged and green.
4. `docs/PHASE5A_STATUS.md`: completed and incomplete items.

**Known limitation:** PGlite is real Postgres compiled to WebAssembly. It covers SQL, constraints, triggers, RLS and partitioning, but not every extension. The migrations will be re-run on a real Postgres 16 server in 5B, once `docker compose` exists.

---

## 15. Decisions needed before Phase 5A

1. **Hosting and data residency.** Managed Supabase plus Vercel, or self-hosted (government cloud / on-premises) with Postgres + MinIO + Keycloak? The design works for both, but it decides the identity provider in ADR 0003.
2. **Detection model licence.** Buy an Ultralytics enterprise licence, or use an Apache-2.0 model (YOLOX, RTMDet, RT-DETR)? This affects ADR 0004 only; the edge detector interface is model-agnostic.
3. **Roles.** Keep the four existing roles (ADMIN, COMMANDER, OPERATOR, ANALYST), or reduce to the two named in the Phase 5 brief (operator, administrator)? The proposal keeps four; it is a seed-data change either way.
4. **Face analysis.** Confirm it is excluded from live mode pending legal review.
5. **Retention periods** in §7: defaults only; the operating authority must confirm them.
