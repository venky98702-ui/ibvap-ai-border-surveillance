# IBVAP — Production readiness audit

Audit date: 24 Nov 2026. Scope: the React console in `src/` after the Step 1–4 refinement passes.

**Verdict: not production-ready.** The console is a well-tested front end running on demo data. It has no detection pipeline, no persistent data store, no alert distribution, no camera registry and no evidence storage. Everything that would make it operational is a backend that does not exist yet. The interface is honest about this: no control claims an effect it does not have.

---

## 1. Functional audit

Legend:
- **Working**: does what it says. "Session" means the state is in browser memory and is lost on reload.
- **Simulated**: works against demo data or a simulator, and the UI labels it as such.
- **Backend required**: the control is visible but disabled, with the reason stated.
- **Broken**: none found after this pass.

### Shell and navigation
| Element | Status | Notes |
|---|---|---|
| Sidebar nav (11 links) | Working | |
| Collapse / expand sidebar | Working | Desktop |
| Mobile drawer: open, close, Escape, backdrop | Working | Modal: focus trapped, focus restored, page behind inert |
| Header system status | Working | Reports standing faults (CAM-06 offline) and live faults (feed loss, failed broadcast) |
| Sign out | Working | |
| Lazy page loading state | Working | |

### Command Center
| Element | Status | Notes |
|---|---|---|
| Run demo / Pause / Resume / Reset / Run again | Working | 10-step scenario. Leaving the page pauses it rather than restarting it |
| KPIs | Working | Derived from the tracks and alerts on screen. Uptime and AI confidence are simulated values |
| Alert ACK | Working (session) | Shared with Threat Intelligence |
| Alert VIEW | Working | Opens the linked incident. Alerts with no incident say "No incident yet" |
| Broadcast status and RETRY | Simulated | Labelled `SIMULATED BROADCAST · NOT SENT`. A live transport plugs in with no UI change (§4) |
| Recent incidents rows | Working | Open that incident |
| VIEW ALL → / ALL → | Working | |
| Critical alert tone | Working | Web Audio. Controlled by Settings |

### Camera feeds (Command Center, Live Surveillance)
| Element | Status | Notes |
|---|---|---|
| Video playback | Simulated | Looped demo clips, not RTSP/WebRTC streams |
| Detection boxes and labels | Simulated | Driven by the demo scenario, not a model |
| Zone overlay | Working (session) | Drawn from the camera's configured zones; Virtual Zones edits apply live |
| FACE analysis | Simulated | Random result, labelled "DEMO — Simulated result" |
| Fullscreen | Working | Modal |
| Digital PTZ | Working | Pans and zooms *this view only*; labelled "DIGITAL PTZ · VIEW ONLY". No camera control API |
| Reconnect / RETRY CONNECTION | Working | Real media-error handling with backoff |

### Live Surveillance
| Element | Status | Notes |
|---|---|---|
| Sector filters, Grid / Single, camera list, tile → single view | Working | |
| + ADD CAMERA | Backend required | Form shows the required fields; submit is disabled and the reason is stated |

### Threat Intelligence
| Element | Status | Notes |
|---|---|---|
| ACKNOWLEDGE → INVESTIGATE → RESOLVE | Working (session) | Four distinct states: `ACTIVE`, `ACKNOWLEDGED`, `INVESTIGATING`, `RESOLVED`, each styled differently. (INVESTIGATE was previously a no-op) |
| VIEW INC-… | Working | Hidden, with an explanation, when no incident is linked |
| Alert sound on/off | Working | Same preference as Settings. (Previously "ALERTS MUTED" muted nothing) |
| `?alert=` deep link | Working | |

### Incident Management
| Element | Status | Notes |
|---|---|---|
| Risk and status filters, clear filters | Working | |
| VIEW, ACK, INVESTIGATE, RESOLVE | Working (session) | RESOLVE added for investigations |
| `?open=INC-…` deep link | Working | Used by Command Center, Threat Intelligence and Evidence. Unknown codes are reported |
| Operator notes | Working (session) | Labelled "Saved for this session only". (Previously discarded on close) |

### Evidence Vault
| Element | Status | Notes |
|---|---|---|
| Filters | Working | |
| VIEW | Working | Opens the record. States that no media is stored. (Previously did nothing) |
| METADATA | Working | Downloads JSON |
| INCIDENT | Working | Opens the linked incident. (Previously did nothing) |
| Integrity hash | Simulated | Truncated demo value, labelled as such |

### Other pages
| Page / element | Status | Notes |
|---|---|---|
| Camera Network table and cards | Simulated data | |
| Camera Network + ADD CAMERA | Backend required | Same dialog as Live Surveillance |
| Analytics charts | Simulated | Labelled "Static demo dataset" |
| Virtual Zones: camera tabs, zone on/off, + ADD ZONE | Working (session) | Changes reach the camera overlays. New zones are a default square; vertex editing is not implemented |
| Border Map: markers, camera list, popup | Working | Markers are keyboard buttons; Escape closes the popup |
| System Health | Simulated | Labelled "Demo values" |
| Settings: 5 preferences | Working | Each has a stated, verified effect. Staged until SAVE; persisted to `localStorage` on this device |
| Settings: RESTORE DEFAULTS | Working | |
| Settings: profile | Read-only | Identity belongs to the auth provider. (Editable fields that saved nothing were removed) |

### Authentication
| Flow | Status | Notes |
|---|---|---|
| Sign in, Google, sign up, password reset | Backend required | Implemented against Supabase Auth. With no Supabase environment, each shows "Supabase not configured". (Sign-up with Google previously failed silently) |
| Demo mode | Working | |
| Protected-route redirect | Working | |

### Fixed in this pass
These controls previously lied or did nothing:
- Threat Intelligence INVESTIGATE
- Threat Intelligence VIEW and the mute toggle
- Evidence Vault VIEW and INCIDENT
- Both ADD CAMERA forms (closed as if they had saved)
- Every Settings toggle and SAVE
- Settings profile fields (looked editable, saved nothing)
- Incident notes (discarded on close)
- Sign-up with Google (failed silently)
- Zone toggles (had no effect on the feeds)
- PTZ (labelled as if it controlled the camera)
- The broadcast message, which claimed delivery to all operators

---

## 2. Accessibility results

Tooling: axe-core 4 with the WCAG 2.0, 2.1 and 2.2 A and AA rule sets, plus keyboard-only Playwright scripts.

| Check | Result |
|---|---|
| axe on 12 screens × 2 widths (1440, 390) | 0 violations |
| axe with each dialog open (6 dialogs) | 0 violations |
| Focus moves into each dialog on open | Pass, 6/6 |
| Tab and Shift+Tab contained (12–20 presses) | Pass, 6/6 |
| Escape closes | Pass, 6/6 |
| Focus returns to the trigger | Pass, 6/6 |
| Background inert / pointer blocked | Pass, 6/6 |
| Dialogs have accessible names | Pass, 6/6 |
| Reduced motion: no long or infinite animations | Pass |
| Text under 11px / horizontal scroll (11 pages × 3 sizes) | None |

The six dialogs tested: incident detail, evidence detail, both Add Camera dialogs, fullscreen camera, and the mobile navigation drawer.

**Not automated:**
- Testing with real screen readers (NVDA, JAWS, VoiceOver). The roles, names and live regions are in place, but nobody has listened to them.
- Use at 200% and 400% zoom.
- Windows High Contrast mode.

---

## 3. Bundle and asset analysis

| | Before | After |
|---|---|---|
| Initial JS (gzip) | 868 kB (247 kB) | 340 kB (105 kB) |
| Recharts and d3 / redux / immer | In the initial bundle | Separate chunk (338 kB), loaded only by Analytics and System Health |
| Other pages | In the initial bundle | 2–11 kB chunks, loaded on first visit |
| Vite chunk-size warning | Yes | No |

The initial bundle now contains `react-dom` (202 kB), the app shell and Command Center (77 kB), `react-router` (38 kB) and `lucide-react` (7 kB). Supabase is tree-shaken out when its environment variables are absent; it adds about 100 kB when configured.

**Video is now the largest cost.** The five demo clips total 17.9 MB, and Live Surveillance loads all of them together.

| Clip | Current | Re-encoded, H.264 CRF 20 | SSIM |
|---|---|---|---|
| cam01 | 6.3 MB (6.3 Mbps) | 2.2 MB | 0.995 |
| cam03 | 5.7 MB | 5.1 MB | 0.995 |
| cam02 | 2.1 MB | 2.0 MB | 0.995 |

Recommendations (not applied; these are your source assets):
1. Re-encode cam01 at CRF 20, which saves 4 MB with no visible loss.
2. Strip the unused AAC audio tracks; every feed plays muted.
3. Pause off-screen tiles using `IntersectionObserver`.
4. In production, replace the MP4 loops with HLS or WebRTC streams.

**Rendering:** the clock re-renders only itself every second. Command Center re-renders every 5 seconds while simulated metrics are on. Overlay label layout is O(labels²) per render, which is negligible at the current volume.

---

## 4. Backend integration requirements

### Alert distribution (`src/services/alertBroadcast.ts`)

**Current behaviour.** `simulatedTransport` waits 900 ms. It resolves while the browser is online and throws a retryable error when offline. Nothing leaves the browser, and the UI says so.

**To go live.** Set `VITE_ALERT_API_URL`. The console then calls:

```
POST {VITE_ALERT_API_URL}/alerts/{alertId}/broadcasts
Authorization: Bearer <Supabase access token>
Idempotency-Key: <alertId>
Content-Type: application/json

{ alertId, idempotencyKey, severity, title, description, cameraId, sector?, trackingId?, occurredAt }
```

| Response | Console behaviour |
|---|---|
| `201 {deliveryId, acceptedAt, recipients?}` | SENT; shows "DELIVERED TO OPERATORS" |
| `409 {deliveryId, …}` | Treated as already delivered (idempotent replay) |
| `5xx`, `429`, `408`, network error | Retried, 3 attempts with 1 s then 2 s backoff, same key |
| `400`, `422`, `401`, `403` | FAILED immediately, with a reason |

The client also de-duplicates: a second send of an alert that is already in flight joins the pending request instead of sending again. All of this is verified against a mocked server.

**Server responsibilities:**
- **Persistence.** An `alert_deliveries` table with `alert_id`, a unique `idempotency_key`, `status` (`queued`, `sending`, `delivered`, `failed`), `attempts`, `last_error`, `created_at`, `delivered_at` and `recipients`. Write the row *before* fan-out, so a crash cannot lose or duplicate a delivery.
- **Fan-out.** Supabase Realtime or WebSocket to the other consoles, plus at least one out-of-band channel (SMS or pager) for CRITICAL alerts. Retry it server-side with a dead-letter queue.
- **Status back to the console.** Push delivery-state changes, so a SENT alert can later show "delivered to N of M consoles". Expose `GET /alerts/{id}/broadcasts`.
- **Failure reporting.** A failed fan-out must reach operators through a second path, not only the console that raised the alert. The console already marks the alert FAILED, offers RETRY and raises a header fault.

### Other backends required
| Capability | Needed for |
|---|---|
| Detection service (model inference on camera streams) | Real detections, tracks and alerts. Today the demo scenario generates them |
| Operations API: alerts, incidents, tracks, zones, notes (persisted, audited, multi-user, realtime) | Replacing `OperationsProvider`'s in-memory seed data |
| Camera registry and stream ingest (RTSP → HLS/WebRTC, health heartbeats) | ADD CAMERA, real feeds, real camera status |
| Evidence storage: immutable object store, server-side SHA-256, chain of custody | Evidence media and real integrity verification |
| Telemetry | System Health and Analytics |
| PTZ control API (ONVIF) | Real camera pan, tilt and zoom (today it is digital, view-only) |
| Supabase Auth with roles (operator, commander, analyst, admin) and row-level security | Real sign-in. Roles exist in types but nothing enforces them |

---

## 5. Blockers for production deployment

1. **No real data path.** Detections, tracks, alerts, incidents, evidence, camera status, analytics and health are all demo data.
2. **No persistence or shared state.** Session state is per browser tab, so two operators never see each other's actions.
3. **Alert distribution is simulated.** This is the single highest-risk gap for a security product.
4. **Authentication is not configured, and authorisation is absent.** There are no role checks, no row-level security and no audit trail of operator actions.
5. **No evidence integrity.** Hashes are placeholders, and there is no media storage or chain of custody.
6. **Operational readiness.** There is no error monitoring, structured logging, CSP or security headers, or uptime and alerting on the console itself.
7. **Testing infrastructure.** The browser suites live outside the repo. They need to be committed, run in CI, and extended to screen-reader checks.
8. **Video.** Large MP4 loops would need to become live, adaptive streams.
