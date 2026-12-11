# ADR 0008 — Evidence integrity, configurable retention and legal holds

Status: **Accepted** (Phase 5A, 25 Nov 2026). Retention **values** are provisional; see below.

## Evidence integrity
- **SHA-256 is computed on the edge node at capture**, before upload, and stored in `evidence.sha256`. The server re-hashes the stored object when the upload is finalised (`verification_status`: `PENDING` → `VERIFIED` or `MISMATCH`, Phase 5F).
- **Immutable fields** (trigger, `IB002`): code, source, site, camera, track, kind, bucket, storage key, hash, size, MIME type and capture time. An evidence item cannot move to another incident.
- **Chain of custody** (`evidence_custody_events`, append-only) records:
  - capture, upload and verification;
  - every view;
  - every signed download URL;
  - export, legal hold placed or released, and retention.

  Actor and IP come from the request context, never the caller.
- Object storage must support **object lock (WORM)**, in compliance mode for incident evidence (ADR 0002).

## Retention: configuration, not code
- `ibvap.retention_policies` holds one row per data class:
  - video clips and snapshots not linked to an incident;
  - incident evidence;
  - detection observations and events;
  - camera health and system events;
  - alerts, incidents and audit.
- **Every value ships as `PROVISIONAL` — pending approval by the operating authority.** None is final.
- Approving requires `approved_by`, `approval_reference` and `approved_at` (a `CHECK` constraint).
- Changing the period or action of an approved policy **resets it to PROVISIONAL**, unless a new approval reference is supplied in the same change.
- The audit log can never be configured for deletion: `AUDIT` must be `ARCHIVE` (a `CHECK` constraint).

| Data class (provisional defaults) | Days | Action |
|---|---|---|
| VIDEO_CLIP_UNLINKED, EVIDENCE_SNAPSHOT_UNLINKED, DETECTION_OBSERVATION | 30 | DELETE |
| CAMERA_HEALTH, SYSTEM_EVENT | 90 | DELETE |
| DETECTION_EVENT | 180 | DELETE |
| EVIDENCE_INCIDENT, ALERT, INCIDENT, AUDIT | 2555 (~7 y) | ARCHIVE |

## Retention never destroys the record
- Evidence rows are **never deleted**. The retention job deletes the stored object, then calls `ibvap.purge_evidence()`, which:
  - accepts only the SYSTEM actor;
  - refuses evidence under any active legal hold (`IB004`);
  - refuses evidence not yet due (`IB422`);
  - sets `purged_at` as a tombstone (it cannot be undone);
  - writes a `RETENTION_DELETED` custody event.

  The hash and custody trail outlive the media.
- Partitioned high-volume tables are aged out by detaching and dropping monthly partitions (Phase 5F worker).

## Legal holds
- **Scope:** a hold covers an incident (all its evidence) or a single evidence item.
- **Who:** placing or releasing needs `evidence.legal_hold` (COMMANDER, ADMIN).
- **Placing:** requires a reason and an `authority_ref` (case number or court order).
- **Releasing** is final, recorded once with a release reason. Hold terms are immutable, and holds are never deleted.
- **Effect:** `is_under_legal_hold()` overrides every retention policy. `evidence_due_for_retention()` never returns held items.

## Consequences
- The operating authority must approve the values in `retention_policies` before production (Phase 5G blocker).
- Purged evidence still appears in listings with `purged = true`. Download returns 410 Gone.
