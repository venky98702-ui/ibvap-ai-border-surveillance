# ADR 0001 — Hybrid edge/cloud architecture, and demo mode as a separate mode

Status: **Accepted** (Phase 5A, 25 Nov 2026)

## Context
Border posts have cameras on local networks and thin, intermittent uplinks (4G, satellite).
Operators work from command centres and need a shared, live view across posts.
The current repository is a frontend prototype whose video is prerecorded demo clips.

## Decision
1. **The edge node owns video and inference.** Each post (or sector hub) runs an `ibvap-edge` service:
   - stream ingest with health, heartbeat and reconnect;
   - detection, tracking and the zone/behaviour rules;
   - a SQLite outbox and a rolling clip buffer.

   Raw video never leaves the site.
2. **The cloud owns shared state.** It runs PostgreSQL, the operator API, alert distribution, incidents, evidence metadata and storage, analytics and audit.
3. **What goes up:** events (tracks, zone events, alerts, health), snapshots and incident clips. Uploads are batched, idempotent and resumable after outages.
4. **Live video:** served on demand from the edge, via a MediaMTX relay or VPN, as WebRTC/HLS. Every viewing session is audited.
5. **Demo mode stays a separate operating mode.** Demo data is not a flag scattered through the code:
   - Cameras carry `mode = 'LIVE' | 'DEMO'`. A database constraint forbids a LIVE camera backed by prerecorded media (`cameras_live_not_file`).
   - Tracks, alerts, incidents and evidence carry `source = 'DEMO'` when they are demonstration data, and the API returns that source so clients must label it.
   - In the frontend, demo mode remains an in-browser data source. Phase 5G adds the live source behind the same hooks.

## Consequences
- The edge must work offline: the outbox holds events (target 7 days), and the clip buffer holds 72 hours provisionally.
- Ingest must be idempotent: `edge_event_receipts`, plus `alerts.idempotency_key = edge_node_id:event_id`.
- Two deployables to operate (edge, cloud) instead of one.
- Demo data can never be mistaken for operational data in the database or the API.

## Alternatives rejected
- **Stream all video to the cloud for inference:** the uplinks cannot carry it, and it centralises sensitive raw footage.
- **Edge-only (no central platform):** no multi-operator view, no central audit, no cross-site analytics.
