"""me, cameras, zones, tracks."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from ibvap.api import queries, serializers as S
from ibvap.api.context import Ctx, idempotency_begin, idempotency_store, user
from ibvap.api.errors import Problem
from ibvap.api.routers._util import etag_json, if_match, json, limit_param, no_content, not_found

router = APIRouter(prefix="/v1")

Polygon = Annotated[list[dict], Field(min_length=3, max_length=64)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


# ------------------------------------------------------------------ me
@router.get("/me")
async def get_me(c: Ctx = Depends(user("authenticated"))):
    async with c.tx():
        a = c.actor
    return json({"id": str(a.id), "email": a.email or "", "fullName": a.full_name or "", "roles": list(a.roles),
                 "permissions": sorted(a.permissions), "siteIds": [str(s) for s in a.site_ids],
                 "allSites": "sites.all" in a.permissions})


class SettingsBody(Strict):
    alertSound: bool | None = None
    simulatedMetrics: bool | None = None
    autoAckLow: bool | None = None
    aiOverlays: bool | None = None
    zoneOverlays: bool | None = None


@router.get("/me/settings")
async def get_settings(c: Ctx = Depends(user("authenticated"))):
    async with c.tx() as db:
        row = await db.one("select settings, version from ibvap.user_settings where user_id = :u", u=c.actor.id)
    return etag_json({"settings": row["settings"] if row else {}, "version": row["version"] if row else 0})


@router.put("/me/settings")
async def put_settings(body: SettingsBody, c: Ctx = Depends(user("authenticated"))):
    data = body.model_dump(exclude_none=True)
    async with c.tx() as db:
        row = await db.one("insert into ibvap.user_settings (user_id, settings) values (:u, cast(:s as jsonb)) "
                           "on conflict (user_id) do update set settings = excluded.settings returning settings, version",
                           u=c.actor.id, s=_dumps(data))
    return etag_json({"settings": row["settings"], "version": row["version"]})


# ------------------------------------------------------------------ cameras
class CameraCreate(Strict):
    code: str = Field(pattern=r"^CAM-[0-9]{2,4}$")
    siteId: UUID
    edgeNodeId: UUID | None = None
    name: str = Field(min_length=1, max_length=120)
    location: str | None = Field(default=None, max_length=200)
    type: Literal["RGB", "THERMAL", "NIGHT_VISION", "PTZ", "VEHICLE"]
    mode: Literal["LIVE", "DEMO"]
    streamKind: Literal["RTSP", "ONVIF", "HTTP", "NONE"]
    streamSecretRef: str | None = Field(default=None, pattern=r"^[A-Za-z0-9._/-]{1,200}$")
    nominalFps: int | None = Field(default=None, ge=1, le=120)
    resolution: str | None = Field(default=None, pattern=r"^[0-9]{2,5}x[0-9]{2,5}$")
    aiEnabled: bool = True
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)


class CameraUpdate(Strict):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    location: str | None = Field(default=None, max_length=200)
    edgeNodeId: UUID | None = None
    streamSecretRef: str | None = Field(default=None, pattern=r"^[A-Za-z0-9._/-]{1,200}$")
    aiEnabled: bool | None = None


@router.get("/cameras")
async def list_cameras(siteId: UUID | None = None, mode: Literal["LIVE", "DEMO"] | None = None,
                       cursor: str | None = None, limit: int | None = None, c: Ctx = Depends(user("cameras.read"))):
    lim = limit_param(limit)
    after = S.decode_cursor(cursor)
    async with c.tx() as db:
        rows = await db.all(queries.CAMERA_SELECT + """
          where (cast(:site as uuid) is null or c.site_id = cast(:site as uuid))
            and (cast(:mode as text) is null or c.mode = :mode)
            and (cast(:ats as timestamptz) is null or (c.created_at, c.id) > (cast(:ats as timestamptz), cast(:aid as uuid)))
          order by c.created_at, c.id limit :lim""", site=siteId, mode=mode, ats=after and after[0], aid=after and after[1], lim=lim + 1)
    return json(S.page(rows, lim, "created_at", S.camera))


@router.post("/cameras")
async def create_camera(body: CameraCreate, request: Request, c: Ctx = Depends(user("cameras.write")),
                        idempotency_key: str | None = Header(default=None)):
    async with c.tx() as db:
        if replay := await idempotency_begin(db, c, idempotency_key):
            return json(replay["body"], replay["status"])
        row = await db.one("""insert into ibvap.cameras (code, site_id, edge_node_id, name, location, type, mode, stream_kind,
                stream_secret_ref, nominal_fps, resolution, ai_enabled, lat, lng)
            values (:code, :site, :edge, :name, :loc, :type, :mode, :kind, :secret, :fps, :res, :ai, :lat, :lng) returning id""",
                           code=body.code, site=body.siteId, edge=body.edgeNodeId, name=body.name, loc=body.location, type=body.type,
                           mode=body.mode, kind=body.streamKind, secret=body.streamSecretRef, fps=body.nominalFps,
                           res=body.resolution, ai=body.aiEnabled, lat=body.lat, lng=body.lng)
        out = S.camera(await db.one(queries.CAMERA_SELECT + " where c.id = :id", id=row["id"]))
        await idempotency_store(db, c, 201, out)
    return etag_json(out, 201)


@router.get("/cameras/{cameraId}")
async def get_camera(cameraId: UUID, c: Ctx = Depends(user("cameras.read"))):
    async with c.tx() as db:
        row = await db.one(queries.CAMERA_SELECT + " where c.id = :id", id=cameraId)
    if not row:
        raise not_found("camera")
    return etag_json(S.camera(row))


@router.patch("/cameras/{cameraId}")
async def update_camera(cameraId: UUID, body: CameraUpdate, request: Request, c: Ctx = Depends(user("cameras.write"))):
    version = if_match(request)
    fields = body.model_dump(exclude_unset=True)
    if not fields:
        raise Problem(400, "Bad request", "nothing to update")
    cols = {"name": "name", "location": "location", "edgeNodeId": "edge_node_id", "streamSecretRef": "stream_secret_ref",
            "aiEnabled": "ai_enabled"}
    sets = ", ".join(f"{cols[k]} = :{k}" for k in fields)
    async with c.tx() as db:
        n = await db.exec(f"update ibvap.cameras set {sets} where id = :id and version = :v", id=cameraId, v=version, **fields)
        if n == 0:
            await _version_or_404(db, "ibvap.cameras", cameraId, "camera")
        row = await db.one(queries.CAMERA_SELECT + " where c.id = :id", id=cameraId)
    return etag_json(S.camera(row))


@router.get("/cameras/{cameraId}/health")
async def camera_health(cameraId: UUID, from_: datetime | None = Query(default=None, alias="from"), to: datetime | None = None,
                        cursor: str | None = None, limit: int | None = None, c: Ctx = Depends(user("cameras.read"))):
    lim = limit_param(limit)
    after = S.decode_cursor(cursor)
    async with c.tx() as db:
        if not await db.val("select 1 from ibvap.cameras where id = :id", id=cameraId):
            raise not_found("camera")
        rows = await db.all("""select id, camera_id, status, reason, observed_fps, latency_ms, occurred_at
            from ibvap.camera_health_events where camera_id = :id
              and (cast(:f as timestamptz) is null or occurred_at >= :f) and (cast(:t as timestamptz) is null or occurred_at < :t)
              and (cast(:ats as timestamptz) is null or (occurred_at, id) < (cast(:ats as timestamptz), cast(:aid as bigint)))
            order by occurred_at desc, id desc limit :lim""", id=cameraId, f=from_, t=to, ats=after and after[0],
                            aid=after and after[1], lim=lim + 1)
    return json(S.page(rows, lim, "occurred_at", S.health_event))


@router.post("/cameras/{cameraId}/stream-session")
async def stream_session(cameraId: UUID, request: Request, c: Ctx = Depends(user("video.view"))):
    settings = request.app.state.settings
    async with c.tx() as db:
        cam = await db.one(queries.CAMERA_SELECT + " where c.id = :id", id=cameraId)
        if not cam:
            raise not_found("camera")
        if cam["stream_kind"] == "NONE" or (cam["mode"] == "LIVE" and cam["status"] == "OFFLINE"):
            raise Problem(409, "Stream unavailable", f"{cam['code']} is {cam['status'].lower()} or has no stream")
        await db.val("select ibvap.audit('video.view', 'cameras', :id, cast(:d as jsonb))", id=str(cameraId),
                     d=_dumps({"camera": cam["code"], "mode": cam["mode"]}))
    expires = (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat().replace("+00:00", "Z")
    if cam["mode"] == "DEMO":
        return json({"protocol": "FILE", "url": cam["demo_media_path"], "expiresAt": expires, "mode": "DEMO"}, 201)
    path = cam["code"].lower()
    if settings.whep_base_url:
        return json({"protocol": "WHEP", "url": f"{settings.whep_base_url.rstrip('/')}/{path}/whep", "expiresAt": expires, "mode": "LIVE"}, 201)
    if settings.hls_base_url:
        return json({"protocol": "HLS", "url": f"{settings.hls_base_url.rstrip('/')}/{path}/index.m3u8", "expiresAt": expires, "mode": "LIVE"}, 201)
    raise Problem(503, "Video relay not configured", "set MEDIAMTX_WHEP_BASE or MEDIAMTX_HLS_BASE")


@router.post("/cameras/{cameraId}/reconnect")
async def reconnect_camera(cameraId: UUID, c: Ctx = Depends(user("cameras.control"))):
    async with c.tx() as db:
        cam = await db.one("select id, edge_node_id, mode from ibvap.cameras where id = :id", id=cameraId)
        if not cam:
            raise not_found("camera")
        if cam["mode"] != "LIVE" or not cam["edge_node_id"]:
            raise Problem(409, "Not reconnectable", "only LIVE cameras assigned to an edge node can be reconnected")
        row = await db.one("insert into ibvap.edge_commands (edge_node_id, camera_id, kind, requested_by) "
                           "values (:e, :c, 'RECONNECT', :u) returning id, status, created_at",
                           e=cam["edge_node_id"], c=cameraId, u=c.actor.id)
    return json({"commandId": str(row["id"]), "status": row["status"], "requestedAt": S.iso(row["created_at"])}, 202)


# ------------------------------------------------------------------ zones
class Point(Strict):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class ZoneCreate(Strict):
    name: str = Field(min_length=1, max_length=80)
    type: Literal["SAFE", "WARNING", "RESTRICTED", "CRITICAL"]
    polygon: list[Point] = Field(min_length=3, max_length=64)
    riskWeight: int = Field(ge=1, le=10)
    loiterSeconds: int | None = Field(default=None, ge=5, le=86400)


class ZoneUpdate(Strict):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    type: Literal["SAFE", "WARNING", "RESTRICTED", "CRITICAL"] | None = None
    polygon: list[Point] | None = Field(default=None, min_length=3, max_length=64)
    riskWeight: int | None = Field(default=None, ge=1, le=10)
    loiterSeconds: int | None = Field(default=None, ge=5, le=86400)
    active: bool | None = None


@router.get("/cameras/{cameraId}/zones")
async def list_zones(cameraId: UUID, active: bool | None = None, c: Ctx = Depends(user("zones.read"))):
    async with c.tx() as db:
        if not await db.val("select 1 from ibvap.cameras where id = :id", id=cameraId):
            raise not_found("camera")
        rows = await db.all("select * from ibvap.zones where camera_id = :id and (cast(:a as boolean) is null or active = :a) "
                            "order by name", id=cameraId, a=active)
    return json([S.zone(r) for r in rows])


@router.post("/cameras/{cameraId}/zones")
async def create_zone(cameraId: UUID, body: ZoneCreate, c: Ctx = Depends(user("zones.write")),
                      idempotency_key: str | None = Header(default=None)):
    async with c.tx() as db:
        if replay := await idempotency_begin(db, c, idempotency_key):
            return json(replay["body"], replay["status"])
        row = await db.one("""insert into ibvap.zones (camera_id, name, type, polygon, risk_weight, loiter_seconds, created_by)
            values (:cam, :name, :type, cast(:poly as jsonb), :w, :l, :u) returning *""", cam=cameraId, name=body.name, type=body.type,
                           poly=_dumps([p.model_dump() for p in body.polygon]), w=body.riskWeight, l=body.loiterSeconds, u=c.actor.id)
        out = S.zone(row)
        await idempotency_store(db, c, 201, out)
    return etag_json(out, 201)


@router.get("/zones/{zoneId}")
async def get_zone(zoneId: UUID, c: Ctx = Depends(user("zones.read"))):
    async with c.tx() as db:
        row = await db.one("select * from ibvap.zones where id = :id", id=zoneId)
    if not row:
        raise not_found("zone")
    return etag_json(S.zone(row))


@router.patch("/zones/{zoneId}")
async def update_zone(zoneId: UUID, body: ZoneUpdate, request: Request, c: Ctx = Depends(user("zones.write"))):
    version = if_match(request)
    f = body.model_dump(exclude_unset=True)
    if not f:
        raise Problem(400, "Bad request", "nothing to update")
    cols = {"name": "name", "type": "type", "riskWeight": "risk_weight", "loiterSeconds": "loiter_seconds", "active": "active"}
    params = {k: v for k, v in f.items() if k != "polygon"}
    sets = [f"{cols[k]} = :{k}" for k in params]
    if "polygon" in f:
        sets.append("polygon = cast(:polygon as jsonb)")
        params["polygon"] = _dumps(f["polygon"])
    async with c.tx() as db:
        n = await db.exec(f"update ibvap.zones set {', '.join(sets)} where id = :id and version = :v", id=zoneId, v=version, **params)
        if n == 0:
            await _version_or_404(db, "ibvap.zones", zoneId, "zone")
        row = await db.one("select * from ibvap.zones where id = :id", id=zoneId)
    return etag_json(S.zone(row))


@router.get("/zones/{zoneId}/versions")
async def zone_versions(zoneId: UUID, c: Ctx = Depends(user("zones.read"))):
    async with c.tx() as db:
        if not await db.val("select 1 from ibvap.zones where id = :id", id=zoneId):
            raise not_found("zone")
        rows = await db.all("select * from ibvap.zone_versions where zone_id = :id order by version", id=zoneId)
    return json([{"zoneId": str(r["zone_id"]), "version": r["version"], "snapshot": S.zone_snapshot(r["snapshot"]),
                  "changedBy": S.sid(r["changed_by"]), "changedAt": S.iso(r["changed_at"])} for r in rows])


# ------------------------------------------------------------------ tracks
@router.get("/tracks")
async def list_tracks(status: Literal["ACTIVE", "LOST", "CLOSED"] | None = None, cameraId: UUID | None = None,
                      cursor: str | None = None, limit: int | None = None, c: Ctx = Depends(user("tracks.read"))):
    lim = limit_param(limit)
    after = S.decode_cursor(cursor)
    async with c.tx() as db:
        rows = await db.all(queries.TRACK_SELECT + """
          where (cast(:s as text) is null or t.status = :s) and (cast(:cam as uuid) is null or t.camera_id = cast(:cam as uuid))
            and (cast(:ats as timestamptz) is null or (t.last_seen_at, t.id) < (cast(:ats as timestamptz), cast(:aid as uuid)))
          order by t.last_seen_at desc, t.id desc limit :lim""", s=status, cam=cameraId, ats=after and after[0],
                            aid=after and after[1], lim=lim + 1)
    return json(S.page(rows, lim, "last_seen_at", S.track))


@router.get("/tracks/{trackId}/observations")
async def track_observations(trackId: UUID, from_: datetime | None = Query(default=None, alias="from"), to: datetime | None = None,
                             c: Ctx = Depends(user("tracks.read"))):
    async with c.tx() as db:
        if not await db.val("select 1 from ibvap.tracks where id = :id", id=trackId):
            raise not_found("track")
        rows = await db.all("""select observed_at, bbox, confidence, zone_id from ibvap.track_observations where track_id = :id
            and (cast(:f as timestamptz) is null or observed_at >= :f) and (cast(:t as timestamptz) is null or observed_at < :t)
            order by observed_at limit 5000""", id=trackId, f=from_, t=to)
    return json([S.observation(r) for r in rows])


# ------------------------------------------------------------------ helpers
async def _version_or_404(db, table: str, id_, what: str):
    if await db.val(f"select 1 from {table} where id = :id", id=id_):
        raise Problem(412, "Version conflict", f"{what} changed since your version; reload and retry", "IB409")
    raise not_found(what)


def _dumps(v) -> str:
    import json as _j
    return _j.dumps(v)
