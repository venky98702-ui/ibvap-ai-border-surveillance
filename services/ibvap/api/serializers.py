"""Database rows -> contract shapes (contracts/openapi.yaml). camelCase, ISO-8601 timestamps."""
from __future__ import annotations

import base64
import json
from datetime import datetime
from typing import Any
from uuid import UUID

from ibvap.api.errors import Problem


def iso(v: datetime | None) -> str | None:
    return v.isoformat().replace("+00:00", "Z") if v else None


def sid(v: UUID | None) -> str | None:
    return str(v) if v else None


def num(v: Any) -> float | None:
    return float(v) if v is not None else None


# --- pagination: keyset on (timestamp, id) -------------------------------------------

def encode_cursor(ts: datetime, id_: Any) -> str:
    raw = json.dumps([ts.isoformat(), str(id_)]).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(cursor: str | None) -> tuple[str, str] | None:
    if not cursor:
        return None
    try:
        pad = "=" * (-len(cursor) % 4)
        ts, id_ = json.loads(base64.urlsafe_b64decode(cursor + pad))
        datetime.fromisoformat(ts)
        return ts, id_
    except Exception as e:  # noqa: BLE001
        raise Problem(400, "Bad request", "invalid cursor") from e


def page(rows: list[dict], limit: int, ts_key: str, item: Any) -> dict:
    more = len(rows) > limit
    rows = rows[:limit]
    return {"items": [item(r) for r in rows],
            "nextCursor": encode_cursor(rows[-1][ts_key], rows[-1]["id"]) if more and rows else None}


# --- entities ------------------------------------------------------------------------

def camera(r: dict) -> dict:
    return {
        "id": sid(r["id"]), "code": r["code"], "siteId": sid(r["site_id"]), "siteCode": r.get("site_code"),
        "sector": r.get("sector"), "edgeNodeId": sid(r["edge_node_id"]), "name": r["name"], "location": r["location"],
        "type": r["type"], "mode": r["mode"], "streamKind": r["stream_kind"], "nominalFps": r["nominal_fps"],
        "resolution": r["resolution"], "status": r["status"], "statusChangedAt": iso(r["status_changed_at"]),
        "aiEnabled": r["ai_enabled"], "lat": num(r["lat"]), "lng": num(r["lng"]), "version": r["version"],
    }


def health_event(r: dict) -> dict:
    return {"cameraId": sid(r["camera_id"]), "status": r["status"], "reason": r["reason"],
            "observedFps": num(r["observed_fps"]), "latencyMs": r["latency_ms"], "occurredAt": iso(r["occurred_at"])}


def zone(r: dict) -> dict:
    return {"id": sid(r["id"]), "cameraId": sid(r["camera_id"]), "name": r["name"], "type": r["type"],
            "polygon": r["polygon"], "riskWeight": r["risk_weight"], "loiterSeconds": r["loiter_seconds"],
            "active": r["active"], "version": r["version"], "updatedAt": iso(r["updated_at"])}


def zone_snapshot(s: dict) -> dict:
    return {"id": s["id"], "cameraId": s["camera_id"], "name": s["name"], "type": s["type"], "polygon": s["polygon"],
            "riskWeight": s["risk_weight"], "loiterSeconds": s.get("loiter_seconds"), "active": s["active"],
            "version": s["version"]}


def track(r: dict) -> dict:
    return {"id": sid(r["id"]), "cameraId": sid(r["camera_id"]), "cameraCode": r.get("camera_code"),
            "edgeTrackId": r["edge_track_id"], "objectClass": r["object_class"], "status": r["status"],
            "currentZoneId": sid(r["current_zone_id"]), "maxConfidence": num(r["max_confidence"]),
            "riskLevel": r["risk_level"], "threatScore": r["threat_score"], "modelName": r["model_name"],
            "modelVersion": r["model_version"], "source": r["source"], "firstSeenAt": iso(r["first_seen_at"]),
            "lastSeenAt": iso(r["last_seen_at"])}


def observation(r: dict) -> dict:
    return {"observedAt": iso(r["observed_at"]), "bbox": r["bbox"], "confidence": num(r["confidence"]),
            "zoneId": sid(r["zone_id"])}


def alert(r: dict) -> dict:
    return {
        "id": sid(r["id"]), "source": r["source"], "siteId": sid(r["site_id"]), "sector": r.get("sector"),
        "cameraId": sid(r["camera_id"]), "cameraCode": r.get("camera_code"), "trackId": sid(r["track_id"]),
        "trackEdgeId": r.get("edge_track_id"), "zoneId": sid(r["zone_id"]), "incidentCode": r.get("incident_code"),
        "rule": r["rule"], "severity": r["severity"], "status": r["status"], "escalationLevel": r["escalation_level"],
        "title": r["title"], "description": r["description"], "confidence": num(r["confidence"]),
        "occurredAt": iso(r["occurred_at"]), "raisedAt": iso(r["raised_at"]), "acknowledgedAt": iso(r["acknowledged_at"]),
        "acknowledgedBy": sid(r["acknowledged_by"]), "resolvedAt": iso(r["resolved_at"]), "resolvedBy": sid(r["resolved_by"]),
        "version": r["version"],
    }


def alert_history(r: dict) -> dict:
    return {"fromStatus": r["from_status"], "toStatus": r["to_status"], "fromSeverity": r["from_severity"],
            "toSeverity": r["to_severity"], "fromEscalation": r["from_escalation"], "toEscalation": r["to_escalation"],
            "actorType": r["actor_type"], "actorId": sid(r["actor_id"]), "note": r["note"], "at": iso(r["at"])}


def delivery(r: dict) -> dict:
    return {"id": sid(r["id"]), "channel": r["channel"], "recipient": r["recipient"], "status": r["status"],
            "attempts": r["attempts"], "lastError": r["last_error"], "deliveredAt": iso(r["delivered_at"])}


def incident(r: dict) -> dict:
    return {
        "id": sid(r["id"]), "code": r["code"], "source": r["source"], "siteId": sid(r["site_id"]), "sector": r.get("sector"),
        "status": r["status"], "riskLevel": r["risk_level"], "riskScore": r["risk_score"], "threatType": r["threat_type"],
        "primaryCameraId": sid(r["primary_camera_id"]), "cameraCode": r.get("camera_code"),
        "primaryTrackId": sid(r["primary_track_id"]), "trackEdgeId": r.get("edge_track_id"),
        "aiReasons": r["ai_reasons"] or [], "ownerId": sid(r["owner_id"]), "openedAt": iso(r["opened_at"]),
        "resolvedAt": iso(r["resolved_at"]), "resolution": r["resolution"],
        "alertIds": [str(x) for x in (r.get("alert_ids") or [])], "evidenceCodes": list(r.get("evidence_codes") or []),
        "underLegalHold": bool(r.get("under_hold")), "version": r["version"],
    }


def incident_history(r: dict) -> dict:
    return {"fromStatus": r["from_status"], "toStatus": r["to_status"], "actorType": r["actor_type"],
            "actorId": sid(r["actor_id"]), "note": r["note"], "at": iso(r["at"])}


def note(r: dict) -> dict:
    return {"id": sid(r["id"]), "authorType": r["author_type"], "authorId": sid(r["author_id"]),
            "authorName": r.get("author_name"), "body": r["body"], "createdAt": iso(r["created_at"])}


def evidence(r: dict) -> dict:
    return {
        "id": sid(r["id"]), "code": r["code"], "source": r["source"], "siteId": sid(r["site_id"]),
        "incidentCode": r.get("incident_code"), "cameraId": sid(r["camera_id"]), "cameraCode": r.get("camera_code"),
        "trackId": sid(r["track_id"]), "trackEdgeId": r.get("edge_track_id"), "kind": r["kind"], "sha256": r["sha256"].strip(),
        "bytes": r["bytes"], "mimeType": r["mime_type"], "capturedAt": iso(r["captured_at"]), "uploadedAt": iso(r["uploaded_at"]),
        "verificationStatus": r["verification_status"], "reviewStatus": r["review_status"],
        "underLegalHold": bool(r.get("under_hold")), "purged": r["purged_at"] is not None, "version": r["version"],
    }


def custody(r: dict) -> dict:
    return {"action": r["action"], "actorType": r["actor_type"], "actorId": sid(r["actor_id"]),
            "ip": str(r["ip"]) if r["ip"] else None, "detail": r["detail"] or {}, "at": iso(r["at"])}


def legal_hold(r: dict) -> dict:
    return {"id": sid(r["id"]), "incidentCode": r.get("incident_code"), "evidenceCode": r.get("evidence_code"),
            "reason": r["reason"], "authorityRef": r["authority_ref"], "placedBy": sid(r["placed_by"]),
            "placedAt": iso(r["placed_at"]), "releasedBy": sid(r["released_by"]), "releasedAt": iso(r["released_at"]),
            "releaseReason": r["release_reason"], "version": r["version"]}


def retention(r: dict) -> dict:
    return {"dataClass": r["data_class"], "description": r["description"], "retainDays": r["retain_days"],
            "action": r["action"], "approvalStatus": r["approval_status"], "approvedBy": r["approved_by"],
            "approvalReference": r["approval_reference"], "approvedAt": iso(r["approved_at"]), "version": r["version"]}


def audit_entry(r: dict) -> dict:
    return {"chainSeq": r["chain_seq"], "at": iso(r["at"]), "actorType": r["actor_type"], "actorId": sid(r["actor_id"]),
            "action": r["action"], "entityType": r["entity_type"], "entityId": r["entity_id"], "before": r["before"],
            "after": r["after"], "requestId": r["request_id"], "ip": str(r["ip"]) if r["ip"] else None,
            "rowHash": r["row_hash"].strip()}


def user_summary(r: dict) -> dict:
    return {"id": sid(r["id"]), "email": r["email"], "fullName": r["full_name"], "active": r["active"],
            "roles": list(r["roles"] or []), "siteIds": [str(x) for x in (r["site_ids"] or [])],
            "lastLoginAt": iso(r["last_login_at"])}
