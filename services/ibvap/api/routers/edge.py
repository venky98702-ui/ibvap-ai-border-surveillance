"""Edge gateway API (mTLS via the gateway; see auth.edge_fingerprint).

Events are applied at most once (ibvap.edge_event_receipts) and each in its own savepoint,
so one bad event never rejects the batch. Original edge timestamps are preserved."""
from __future__ import annotations

import hashlib
import json as _json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response
from jsonschema import Draft202012Validator, FormatChecker
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import DBAPIError

from ibvap.api import serializers as S
from ibvap.api.context import Ctx, edge
from ibvap.api.errors import SQLSTATE_HTTP, Problem, db_message, sqlstate_of
from ibvap.api.routers._util import json, no_content, not_found
from ibvap.api.storage import evidence_key

router = APIRouter(prefix="/v1/edge")
SCHEMA_PATH = Path(__file__).resolve().parents[4] / "contracts" / "edge-events.schema.json"
_validator = Draft202012Validator(_json.loads(SCHEMA_PATH.read_text()), format_checker=FormatChecker())

RULES = {
    "minConfidence": float(os.environ.get("EDGE_MIN_CONFIDENCE", "0.45")),
    "alertCooldownSeconds": int(os.environ.get("EDGE_ALERT_COOLDOWN_SECONDS", "60")),
    "classes": ["person", "car", "motorcycle", "bus", "truck", "bicycle"],
}


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CommandAck(Strict):
    id: UUID
    status: str = Field(pattern="^(DONE|FAILED)$")
    detail: str | None = Field(default=None, max_length=500)


class Heartbeat(Strict):
    sentAt: datetime
    softwareVersion: str = Field(max_length=80)
    modelName: str | None = Field(default=None, max_length=80)
    modelVersion: str | None = Field(default=None, max_length=80)
    outboxDepth: int = Field(ge=0)
    gpuUtilisation: float | None = Field(default=None, ge=0, le=1)
    diskFreeBytes: int | None = Field(default=None, ge=0)
    clockSkewMs: int | None = None
    ackedCommands: list[CommandAck] = Field(default_factory=list, max_length=100)


class EvidenceRequest(Strict):
    eventId: UUID
    cameraId: UUID
    trackEdgeId: str | None = Field(default=None, pattern=r"^[A-Z]{1,3}-[0-9]{1,6}$")
    alertEventId: UUID | None = None
    kind: str = Field(pattern="^(SNAPSHOT|CLIP)$")
    sha256: str = Field(pattern="^[0-9a-f]{64}$")
    bytes: int = Field(ge=1, le=524_288_000)
    mimeType: str = Field(pattern="^(image/jpeg|image/png|video/mp4)$")
    capturedAt: datetime


@router.get("/config")
async def config(request: Request, c: Ctx = Depends(edge())):
    async with c.tx() as db:
        cams = await db.all("select id, code, stream_kind, stream_secret_ref, ai_enabled, nominal_fps from ibvap.cameras "
                            "where edge_node_id = :n and mode = 'LIVE' order by code", n=c.actor.id)
        zones = await db.all("select z.id, z.camera_id, z.version, z.type, z.polygon, z.loiter_seconds from ibvap.zones z "
                             "join ibvap.cameras c on c.id = z.camera_id where c.edge_node_id = :n and z.active", n=c.actor.id)
        commands = await db.all("update ibvap.edge_commands set status = 'SENT', sent_at = coalesce(sent_at, now()) "
                                "where edge_node_id = :n and status in ('QUEUED', 'SENT') returning id, camera_id, kind", n=c.actor.id)
    cameras = [{"cameraId": str(cm["id"]), "code": cm["code"], "streamKind": cm["stream_kind"],
                "streamSecretRef": cm["stream_secret_ref"], "aiEnabled": cm["ai_enabled"],
                "inferenceFps": min(int(os.environ.get("EDGE_INFERENCE_FPS", "5")), cm["nominal_fps"] or 30),
                "zones": [{"zoneId": str(z["id"]), "version": z["version"], "type": z["type"], "polygon": z["polygon"],
                           "loiterSeconds": z["loiter_seconds"]} for z in zones if z["camera_id"] == cm["id"]]} for cm in cams]
    body = {"edgeNodeId": str(c.actor.id), "cameras": cameras, "rules": RULES}
    version = hashlib.sha256(_json.dumps(body, sort_keys=True).encode()).hexdigest()[:16]
    body["configVersion"] = version
    body["commands"] = [{"id": str(x["id"]), "cameraId": str(x["camera_id"]), "kind": x["kind"]} for x in commands]
    if not commands and request.headers.get("if-none-match", "").strip('"') == version:
        return Response(status_code=304, headers={"ETag": f'"{version}"'})
    return json(body) if not commands else Response(_json.dumps(body), media_type="application/json")


@router.post("/heartbeat")
async def heartbeat(body: Heartbeat, c: Ctx = Depends(edge())):
    async with c.tx() as db:
        await db.exec("""update ibvap.edge_nodes set status = 'ONLINE', last_heartbeat_at = now(), software_version = :sv,
            model_name = coalesce(:mn, model_name), model_version = coalesce(:mv, model_version) where id = :id""",
                      sv=body.softwareVersion, mn=body.modelName, mv=body.modelVersion, id=c.actor.id)
        for ack in body.ackedCommands:
            await db.exec("update ibvap.edge_commands set status = :s, detail = :d, completed_at = now() "
                          "where id = :id and edge_node_id = :n", s=ack.status, d=ack.detail, id=ack.id, n=c.actor.id)
    return no_content()


# ---------------------------------------------------------------- event ingest
async def _track_id(db, camera: str, edge_track: str, first_seen: str) -> Any:
    return await db.val("select id from ibvap.tracks where camera_id = :c and edge_track_id = :e and first_seen_at = :f",
                        c=camera, e=edge_track, f=datetime.fromisoformat(first_seen.replace("Z", "+00:00")))


def _ts(v: str) -> datetime:
    return datetime.fromisoformat(v.replace("Z", "+00:00"))


async def _apply(db, node: UUID, ev: dict) -> None:
    kind, cam = ev["kind"], ev["cameraId"]
    if not await db.val("select 1 from ibvap.cameras where id = :c and edge_node_id = :n", c=cam, n=node):
        raise Problem(403, "Forbidden", "camera is not assigned to this edge node", "IB403")
    if kind == "camera.health":
        await db.exec("insert into ibvap.camera_health_events (camera_id, status, reason, observed_fps, latency_ms, occurred_at) "
                      "values (:c, :s, :r, :f, :l, :at)", c=cam, s=ev["status"], r=ev.get("reason"), f=ev.get("observedFps"),
                      l=ev.get("latencyMs"), at=_ts(ev["occurredAt"]))
    elif kind == "track.upsert":
        t = ev["track"]
        tid = await db.val("""insert into ibvap.tracks (camera_id, edge_track_id, object_class, status, current_zone_id, max_confidence,
                risk_level, threat_score, model_name, model_version, source, first_seen_at, last_seen_at)
            values (:c, :e, :oc, :st, :z, :mc, coalesce(:rl, 'LOW'), :ts, :mn, :mv, 'EDGE', :fs, :ls)
            on conflict (camera_id, edge_track_id, first_seen_at) do update set
              status = excluded.status, current_zone_id = excluded.current_zone_id,
              max_confidence = greatest(ibvap.tracks.max_confidence, excluded.max_confidence),
              risk_level = excluded.risk_level, threat_score = excluded.threat_score,
              last_seen_at = greatest(ibvap.tracks.last_seen_at, excluded.last_seen_at)
            returning id""", c=cam, e=t["edgeTrackId"], oc=t["objectClass"], st=t["status"], z=t.get("currentZoneId"),
                           mc=t["maxConfidence"], rl=t.get("riskLevel"), ts=t.get("threatScore"), mn=t["model"]["name"],
                           mv=t["model"]["version"], fs=_ts(t["firstSeenAt"]), ls=_ts(t["lastSeenAt"]))
        if o := ev.get("observation"):
            await db.exec("insert into ibvap.track_observations (track_id, observed_at, bbox, confidence, zone_id) "
                          "values (:t, :at, cast(:b as jsonb), :cf, :z)", t=tid, at=_ts(o["observedAt"]), b=_json.dumps(o["bbox"]),
                          cf=o["confidence"], z=o.get("zoneId"))
    elif kind == "zone.event":
        tid = await _track_id(db, cam, ev["edgeTrackId"], ev["firstSeenAt"])
        if not tid:
            raise Problem(422, "Unknown track", "send track.upsert before zone events for a track", "23503")
        await db.exec("insert into ibvap.zone_events (track_id, zone_id, zone_version, kind, dwell_seconds, occurred_at) "
                      "values (:t, :z, :v, :k, :d, :at)", t=tid, z=ev["zoneId"], v=ev["zoneVersion"], k=ev["zoneEventKind"],
                      d=ev.get("dwellSeconds"), at=_ts(ev["occurredAt"]))
    elif kind == "alert.raise":
        tid = await _track_id(db, cam, ev["edgeTrackId"], ev["trackFirstSeenAt"]) if ev.get("edgeTrackId") and ev.get("trackFirstSeenAt") else None
        reasons = ev.get("reasons") or []
        await db.exec("""insert into ibvap.alerts (idempotency_key, source, site_id, camera_id, track_id, zone_id, rule, severity,
                title, description, confidence, occurred_at)
            values (:k, 'EDGE', ibvap.camera_site(cast(:c as uuid)), :c, :t, :z, :r, :s, :ti, :d, :cf, :at)
            on conflict (idempotency_key) do nothing""", k=f"{node}:{ev['eventId']}", c=cam, t=tid, z=ev.get("zoneId"),
                      r=ev["rule"], s=ev["severity"], ti=ev["title"], d=(ev.get("description") or "; ".join(reasons))[:4000],
                      cf=ev["confidence"], at=_ts(ev["occurredAt"]))
    elif kind == "evidence.captured":
        pass  # informational; the evidence row is created by POST /v1/edge/evidence


@router.post("/events")
async def ingest(request: Request, c: Ctx = Depends(edge())):
    raw = await request.body()
    if len(raw) > 1_048_576:
        raise Problem(413, "Too large", "max 1 MB per batch")
    try:
        batch = _json.loads(raw)
    except ValueError as e:
        raise Problem(400, "Bad request", "body is not JSON") from e
    errors = sorted(_validator.iter_errors(batch), key=lambda e: list(e.path))
    if errors and not (isinstance(batch, dict) and isinstance(batch.get("events"), list)):
        raise Problem(422, "Invalid batch", errors[0].message)
    results = []
    async with c.tx() as db:
        if batch.get("edgeNodeId") != str(c.actor.id):
            raise Problem(403, "Forbidden", "edgeNodeId does not match the client certificate")
        for ev in batch["events"]:
            eid = ev.get("eventId") if isinstance(ev, dict) else None
            item_errors = list(_validator.iter_errors({"edgeNodeId": batch["edgeNodeId"], "events": [ev]}))
            if item_errors:
                results.append({"eventId": eid or "00000000-0000-0000-0000-000000000000", "outcome": "rejected",
                                "problem": {"type": "about:blank", "title": "Invalid event", "status": 422,
                                            "detail": item_errors[0].message[:300]}})
                continue
            nested = await db.conn.begin_nested()
            try:
                fresh = await db.val("insert into ibvap.edge_event_receipts (edge_node_id, event_id, kind) values (:n, :e, :k) "
                                     "on conflict do nothing returning 1", n=c.actor.id, e=eid, k=ev["kind"])
                if not fresh:
                    await nested.rollback()
                    results.append({"eventId": eid, "outcome": "duplicate"})
                    continue
                await _apply(db, c.actor.id, ev)
                await nested.commit()
                results.append({"eventId": eid, "outcome": "applied"})
            except (Problem, DBAPIError) as e:
                await nested.rollback()
                if isinstance(e, Problem):
                    status, title, detail = e.status, e.title, e.detail
                else:
                    state = sqlstate_of(e)
                    status, title = SQLSTATE_HTTP.get(state or "", (500, "Database error"))
                    detail = db_message(e)
                results.append({"eventId": eid, "outcome": "rejected",
                                "problem": {"type": "about:blank", "title": title, "status": status, "detail": (detail or "")[:300]}})
    return json({"results": results})


# ---------------------------------------------------------------- evidence upload
@router.post("/evidence")
async def request_upload(body: EvidenceRequest, c: Ctx = Depends(edge())):
    store = c.app.state.store
    async with c.tx() as db:
        cam = await db.one("select c.id, c.code, s.code as site_code from ibvap.cameras c join ibvap.sites s on s.id = c.site_id "
                           "where c.id = :c and c.edge_node_id = :n", c=body.cameraId, n=c.actor.id)
        if not cam:
            raise Problem(403, "Forbidden", "camera is not assigned to this edge node", "IB403")
        ext = {"image/jpeg": "jpg", "image/png": "png", "video/mp4": "mp4"}[body.mimeType]
        key = f"{cam['site_code']}/{cam['code']}/{body.capturedAt:%Y/%m/%d}/{body.eventId}.{ext}"
        bucket = c.app.state.settings.evidence_bucket
        tid = None
        if body.trackEdgeId:
            tid = await db.val("select id from ibvap.tracks where camera_id = :c and edge_track_id = :e order by first_seen_at desc limit 1",
                               c=body.cameraId, e=body.trackEdgeId)
        alert = None
        if body.alertEventId:
            alert = await db.val("select id from ibvap.alerts where idempotency_key = :k", k=f"{c.actor.id}:{body.alertEventId}")
        row = await db.one("select id, code, uploaded_at, sha256 from ibvap.evidence where storage_bucket = :b and storage_key = :k",
                           b=bucket, k=key)
        if row is None:
            row = await db.one("""insert into ibvap.evidence (source, site_id, alert_id, camera_id, track_id, kind, storage_bucket,
                    storage_key, sha256, bytes, mime_type, captured_at)
                values ('EDGE', ibvap.camera_site(cast(:c as uuid)), :a, :c, :t, :k, :b, :key, :h, :n, :m, :at)
                returning id, code, uploaded_at, sha256""", c=body.cameraId, a=alert, t=tid, k=body.kind, b=bucket, key=key,
                               h=body.sha256, n=body.bytes, m=body.mimeType, at=body.capturedAt)
            await db.val("select ibvap.record_custody(:e, 'CAPTURED', jsonb_build_object('edgeEventId', cast(:ev as text)))",
                         e=row["id"], ev=str(body.eventId))
        elif row["sha256"].strip() != body.sha256:
            raise Problem(409, "Conflict", "evidence for this event was registered with a different hash")
        if row["uploaded_at"] is not None:
            raise Problem(409, "Conflict", "evidence already uploaded")
    url = store.presign_put(key, body.mimeType, expires=600)
    return json({"evidenceId": str(row["id"]), "code": row["code"], "uploadUrl": url,
                 "expiresAt": S.iso(datetime.now(timezone.utc) + timedelta(seconds=600))}, 201)


@router.post("/evidence/{evidenceId}/finalize")
async def finalize(evidenceId: UUID, c: Ctx = Depends(edge())):
    store = c.app.state.store
    async with c.tx() as db:
        row = await db.one("select e.* from ibvap.evidence e join ibvap.cameras c on c.id = e.camera_id "
                           "where e.id = :id and c.edge_node_id = :n", id=evidenceId, n=c.actor.id)
        if not row:
            raise not_found("evidence")
        if row["verification_status"] != "PENDING":
            return json({"verificationStatus": row["verification_status"]})
        info = store.stat_and_hash(row["storage_key"])
        if info is None:
            raise Problem(409, "Not uploaded", "no object found at the upload location")
        ok = info.sha256 == row["sha256"].strip() and info.size == row["bytes"]
        status = "VERIFIED" if ok else "MISMATCH"
        await db.exec("update ibvap.evidence set uploaded_at = now(), verification_status = :s, verified_at = now() where id = :id",
                      s=status, id=evidenceId)
        await db.val("select ibvap.record_custody(:e, 'UPLOADED', jsonb_build_object('bytes', cast(:b as bigint)))", e=evidenceId, b=info.size)
        await db.val("select ibvap.record_custody(:e, :a, jsonb_build_object('serverSha256', cast(:h as text), 'edgeSha256', cast(:x as text)))",
                     e=evidenceId, a="VERIFIED" if ok else "VERIFICATION_FAILED", h=info.sha256, x=row["sha256"].strip())
        retain = await db.val("select retain_days from ibvap.retention_policies where data_class = :d",
                              d="EVIDENCE_INCIDENT" if row["incident_id"] else
                              ("VIDEO_CLIP_UNLINKED" if row["kind"] == "CLIP" else "EVIDENCE_SNAPSHOT_UNLINKED"))
    if ok and retain:
        store.lock(row["storage_key"], row["captured_at"] + timedelta(days=retain), legal_hold=False)
    return json({"verificationStatus": status})
