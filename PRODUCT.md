# Product
<!-- impeccable:product-schema 1 -->

## Platform
web

## Users
- **Operators** (role `OPERATOR`) monitor live camera feeds and work alerts and incidents during long shifts in a dim, 24/7 border control room, on large desk or wall monitors (1440–1920 px wide). They need to see what changed and what is most severe at a glance, often from a distance.
- **Commanders** (`COMMANDER`) command a sector: resolve incidents, edit virtual zones, place legal holds and export evidence.
- **Analysts** (`ANALYST`) have read-only access across sites for historical analysis, including audited evidence download.
- **Administrators** (`ADMIN`) manage users, roles, cameras, retention and the audit log.

Source: `docs/architecture/roles-and-permissions.md` (generated from the database).

## Product Purpose
IBVAP (Intelligent Border Video Analytics Platform) turns existing CCTV infrastructure into an AI-assisted border surveillance and threat-intelligence console. It detects and tracks objects and behaviour, monitors virtual restricted zones, scores risk, raises alerts, preserves evidence and helps trained human operators understand incidents quickly. It is a decision-support system: AI proposes, humans decide.

Success for the interface: an operator recognises a new critical threat within seconds, knows what to do next, and never mistakes an equipment fault for a threat (or the reverse).

## Positioning
Decision support built on cameras a border site already owns, with explainable, behaviour-based risk (zone entry, restricted-zone violation, loitering) and a tamper-evident evidence chain, deliberately without identifying people.

## Operating Context
- Dim control room, continuous operation, long shifts; the console stays open all day.
- **Appearance: light mode is a product requirement** (29 Nov 2026). Only video and footage stay dark.
- Live video arrives through a MediaMTX gateway (WHEP/WebRTC with HLS fallback); updates stream over SSE.
- Incidents move through NEW → ACKNOWLEDGED → INVESTIGATING → RESOLVED / FALSE_POSITIVE; evidence moves through review and may be placed on legal hold.
- A DEMO mode runs entirely on in-browser simulated data and must always be visibly marked as demo; live and demo data never mix.

## Capabilities and Constraints
- Authentication is Keycloak. Self-registration, Google sign-in and in-app password reset are **not** offered: accounts and recovery are managed by administrators in Keycloak.
- Authorisation comes from the database (`GET /v1/me`), never from token claims. The UI may show or disable controls by permission, but the server is the authority.
- Permission-aware UI: controls a role lacks are shown disabled with the reason (the permission required), not hidden. Keyboard shortcuts run the same permission check as the buttons.
- Demo session: the demo user carries the database's OPERATOR grant under its authoritative names (for example `alerts.ack`), for display. Because demo has no server, every demo action stays available for the walkthrough. Live sessions use only the permissions returned by `GET /v1/me`; nothing in demo mode affects live authorisation.
- **No biometric identification** (ADR 0007): no facial recognition, face matching or identity profiling. Track IDs such as `P-021` are session-local and carry no identity.
- Backend contracts (`contracts/`) are not changed to accommodate the interface.
- Terminology: alert, incident, track, zone (SAFE / WARNING / RESTRICTED / CRITICAL), sector, camera, evidence, chain of custody, legal hold, acknowledge.

## Brand Commitments
- Name: IBVAP, "Intelligent Border Video Analytics Platform".
- Severity semantics are fixed: red CRITICAL, orange HIGH, amber MEDIUM, green LOW. Equipment and system faults use violet and are never shown in a threat colour.

## Evidence on Hand
- Demo dataset in `src/services/demoData.ts`, and demo footage for the camera feeds.
- No real customer names, deployments, metrics or testimonials exist; do not invent them.

## Product Principles
1. Severity first: the most urgent unhandled item is always the most visible thing on screen.
2. Truthful state: live, demo, degraded and offline are never ambiguous, and nothing is shown as delivered, healthy or live unless it is.
3. Human control: AI output is explained and proposed; acknowledgement and resolution are explicit operator actions.
4. Calm at rest: when nothing is wrong, the console is quiet, so that change is noticeable.

## Accessibility & Inclusion
WCAG 2.2 AA. Long-shift readability in low light; full keyboard operation; reduced-motion respected without losing state changes; colour never the only carrier of severity or status.
