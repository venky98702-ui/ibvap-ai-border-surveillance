# ADR 0007 — No facial recognition or biometric identification

Status: **Accepted** (Phase 5A, 25 Nov 2026). Changing it requires a new ADR and legal approval.

## Decision
The platform detects and tracks **objects and behaviour**. It does not identify people. Explicitly excluded:
- facial recognition;
- biometric identification;
- face matching against any list;
- identity profiling.

In scope: person and vehicle detection, object tracking with session-local track ids such as `P-021` (no identity), zone entry, restricted-zone violation, loitering and other behaviour-based events.

## Enforcement (so the exclusion cannot erode quietly)
| Layer | Mechanism |
|---|---|
| Database | No face, biometric, embedding or identity columns. `tracks.object_class` is a closed list without `face`. A test fails if any column name matches `face\|biometric\|embedding\|recogni\|identity_match\|watchlist\|person_name` |
| Edge contract | `contracts/edge-events.schema.json` closes every object with `additionalProperties: false`. Tests show a `faceCrop` or `identity` field, or `objectClass: "face"`, is rejected |
| API contract | No identity fields; a test checks the schemas. `aiReasons` are documented as behaviour/zone/confidence only |
| Seed data | The demo incident reason "No authorized identity match" was **not** ported to the database (a test asserts no AI reason mentions identity) |
| Evidence | Snapshots and clips are scene evidence linked to an incident. No face crops are extracted or stored |

## Frontend items to remove before live mode (Phase 5G)
The current frontend demo (runtime code; not modified in Phase 5A) still contains:
- `FaceAnalysisPanel` in `src/components/SurveillanceVideo.tsx`: a random "AUTHORIZED / UNKNOWN" face result, labelled demo;
- the demo scenario step "Face analysis result — UNKNOWN PERSON — No authorized identity match" (`src/pages/CommandCenter.tsx`);
- the incident reason "No authorized identity match" (`src/services/demoData.ts`);
- `DEMO_IDENTITIES` in `src/services/demoData.ts`.

Phase 5G removes these from every build. They must not exist in live mode in any form.

## Consequences
- Operators confirm who a person is through human procedures (patrol response), recorded as incident notes.
- Any future identification capability needs a lawful basis, a data-protection impact assessment, bias testing and a new ADR.
