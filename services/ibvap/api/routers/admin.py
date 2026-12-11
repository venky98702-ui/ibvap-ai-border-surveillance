"""System health, audit, users and roles, retention policies."""
from __future__ import annotations

import time
from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from ibvap.api import serializers as S
from ibvap.api.context import Ctx, user
from ibvap.api.errors import Problem
from ibvap.api.routers._util import etag_json, if_match, json, limit_param, not_found

router = APIRouter(prefix="/v1")
DataClass = Literal["VIDEO_CLIP_UNLINKED", "EVIDENCE_SNAPSHOT_UNLINKED", "EVIDENCE_INCIDENT", "DETECTION_OBSERVATION",
                    "DETECTION_EVENT", "CAMERA_HEALTH", "SYSTEM_EVENT", "ALERT", "INCIDENT", "AUDIT"]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RolesBody(Strict):
    roles: list[Literal["ADMIN", "COMMANDER", "OPERATOR", "ANALYST"]]
    siteIds: list[UUID] | None = None


class RetentionUpdate(Strict):
    retainDays: int | None = Field(default=None, ge=1, le=36500)
    action: Literal["DELETE", "ARCHIVE"] | None = None
    approvalStatus: Literal["PROVISIONAL", "APPROVED"] | None = None
    approvedBy: str | None = Field(default=None, max_length=200)
    approvalReference: str | None = Field(default=None, max_length=200)


@router.get("/system/health")
async def system_health(request: Request, c: Ctx = Depends(user("system.read"))):
    store = request.app.state.store
    t0 = time.perf_counter()
    async with c.tx() as db:
        await db.val("select 1")
        db_ms = round((time.perf_counter() - t0) * 1000, 1)
        nodes = await db.all("select id, name, status, last_heartbeat_at, model_name, model_version from ibvap.edge_nodes order by name")
        cams = await db.one("""select count(*) filter (where status = 'ONLINE')::int as online, count(*) filter (where status = 'DEGRADED')::int as degraded,
                               count(*) filter (where status = 'OFFLINE')::int as offline, count(*) filter (where status = 'UNKNOWN')::int as unknown
                               from ibvap.cameras where mode = 'LIVE'""")
        depth = await db.val("select count(*)::int from ibvap.outbox where completed_at is null")
        oldest = await db.val("select extract(epoch from now() - min(run_after)) from ibvap.outbox where completed_at is null and run_after <= now()")
        beat = await db.val("select extract(epoch from now() - max(occurred_at)) from ibvap.system_events "
                            "where code = 'WORKER_HEARTBEAT' and occurred_at > now() - interval '1 day'")
    try:
        lock = store.object_lock_supported()
        storage = {"status": "OK", "detail": f"backend={store.backend}; objectLock={'verified' if lock else 'NOT available'}"}
    except Exception as e:  # noqa: BLE001
        storage = {"status": "DOWN", "detail": type(e).__name__}
    worker_ok = beat is not None and beat < 120 and (oldest is None or oldest < 300)
    return json({
        "api": {"status": "OK"},
        "database": {"status": "OK", "detail": f"{db_ms} ms"},
        "objectStorage": storage,
        "worker": {"status": "OK" if worker_ok else ("DOWN" if beat is None or beat > 300 else "DEGRADED"),
                   "detail": "no heartbeat" if beat is None else f"last heartbeat {int(beat)} s ago", "outboxDepth": depth},
        "edgeNodes": [{"id": str(n["id"]), "name": n["name"], "status": n["status"], "lastHeartbeatAt": S.iso(n["last_heartbeat_at"]),
                       "modelName": n["model_name"], "modelVersion": n["model_version"]} for n in nodes],
        "cameras": cams,
    })


@router.get("/audit")
async def list_audit(entityType: str | None = Query(default=None, max_length=60), entityId: str | None = Query(default=None, max_length=200),
                     actorId: UUID | None = None, from_: datetime | None = Query(default=None, alias="from"), to: datetime | None = None,
                     cursor: str | None = None, limit: int | None = None, c: Ctx = Depends(user("audit.read"))):
    lim = limit_param(limit)
    before = None
    if cursor:
        try:
            before = int(cursor)
        except ValueError as e:
            raise Problem(400, "Bad request", "invalid cursor") from e
    async with c.tx() as db:
        rows = await db.all("""select * from ibvap.audit_log
          where (cast(:et as text) is null or entity_type = :et) and (cast(:eid as text) is null or entity_id = :eid)
            and (cast(:a as uuid) is null or actor_id = cast(:a as uuid))
            and (cast(:f as timestamptz) is null or at >= cast(:f as timestamptz)) and (cast(:t as timestamptz) is null or at < cast(:t as timestamptz))
            and (cast(:b as bigint) is null or chain_seq < cast(:b as bigint))
          order by chain_seq desc limit :lim""", et=entityType, eid=entityId, a=actorId, f=from_, t=to, b=before, lim=lim + 1)
    more = len(rows) > lim
    rows = rows[:lim]
    return json({"items": [S.audit_entry(r) for r in rows], "nextCursor": str(rows[-1]["chain_seq"]) if more and rows else None})


@router.post("/audit/verify")
async def verify_audit(c: Ctx = Depends(user("audit.read"))):
    async with c.tx() as db:
        r = await db.one("select * from ibvap.verify_audit_chain()")
    return json({"ok": r["ok"], "rowsChecked": int(r["rows_checked"]), "firstBadSeq": r["first_bad_seq"]})


@router.get("/admin/users")
async def list_users(cursor: str | None = None, limit: int | None = None, c: Ctx = Depends(user("users.manage"))):
    lim = limit_param(limit)
    after = S.decode_cursor(cursor)
    async with c.tx() as db:
        rows = await db.all("""select u.*, array(select role_code from ibvap.user_roles r where r.user_id = u.id order by 1) as roles,
              array(select site_id from ibvap.user_site_scopes s where s.user_id = u.id) as site_ids
            from ibvap.users u
            where (cast(:ats as timestamptz) is null or (u.created_at, u.id) > (cast(:ats as timestamptz), cast(:aid as uuid)))
            order by u.created_at, u.id limit :lim""", ats=after and after[0], aid=after and after[1], lim=lim + 1)
    return json(S.page(rows, lim, "created_at", S.user_summary))


@router.put("/admin/users/{userId}/roles")
async def set_roles(userId: UUID, body: RolesBody, c: Ctx = Depends(user("users.manage"))):
    async with c.tx() as db:
        if not await db.val("select 1 from ibvap.users where id = :u", u=userId):
            raise not_found("user")
        current = {r["role_code"] for r in await db.all("select role_code from ibvap.user_roles where user_id = :u", u=userId)}
        wanted = set(body.roles)
        for role in current - wanted:
            await db.exec("delete from ibvap.user_roles where user_id = :u and role_code = :r", u=userId, r=role)
        for role in wanted - current:
            await db.exec("insert into ibvap.user_roles (user_id, role_code, granted_by) values (:u, :r, :g)", u=userId, r=role, g=c.actor.id)
        if body.siteIds is not None:
            have = {r["site_id"] for r in await db.all("select site_id from ibvap.user_site_scopes where user_id = :u", u=userId)}
            want = set(body.siteIds)
            for s in have - want:
                await db.exec("delete from ibvap.user_site_scopes where user_id = :u and site_id = :s", u=userId, s=s)
            for s in want - have:
                await db.exec("insert into ibvap.user_site_scopes (user_id, site_id, granted_by) values (:u, :s, :g)", u=userId, s=s, g=c.actor.id)
        row = await db.one("""select u.*, array(select role_code from ibvap.user_roles r where r.user_id = u.id order by 1) as roles,
              array(select site_id from ibvap.user_site_scopes s where s.user_id = u.id) as site_ids from ibvap.users u where u.id = :u""", u=userId)
    return json(S.user_summary(row))


@router.get("/admin/retention-policies")
async def list_retention(c: Ctx = Depends(user("authenticated"))):
    async with c.tx() as db:
        rows = await db.all("select * from ibvap.retention_policies order by data_class")
    return json([S.retention(r) for r in rows])


@router.patch("/admin/retention-policies/{dataClass}")
async def update_retention(dataClass: DataClass, body: RetentionUpdate, request: Request, c: Ctx = Depends(user("retention.manage"))):
    version = if_match(request)
    f = body.model_dump(exclude_unset=True)
    if not f:
        raise Problem(400, "Bad request", "nothing to update")
    cols = {"retainDays": "retain_days", "action": "action", "approvalStatus": "approval_status", "approvedBy": "approved_by",
            "approvalReference": "approval_reference"}
    sets = [f"{cols[k]} = :{k}" for k in f]
    if f.get("approvalStatus") == "APPROVED":
        sets.append("approved_at = now()")
    async with c.tx() as db:
        n = await db.exec(f"update ibvap.retention_policies set {', '.join(sets)} where data_class = :d and version = :v",
                          d=dataClass, v=version, **f)
        if n == 0:
            raise Problem(412, "Version conflict", "policy changed since your version", "IB409")
        row = await db.one("select * from ibvap.retention_policies where data_class = :d", d=dataClass)
    return etag_json(S.retention(row))
