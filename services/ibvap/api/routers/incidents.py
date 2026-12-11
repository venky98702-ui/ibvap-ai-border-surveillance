"""Incidents: list/read/create, workflow, history, alert links, notes, legal holds."""
from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from ibvap.api import queries, serializers as S
from ibvap.api.context import Ctx, idempotency_begin, idempotency_store, user
from ibvap.api.errors import Problem
from ibvap.api.routers._util import etag_json, if_match, json, limit_param, no_content, not_found

router = APIRouter(prefix="/v1")
IncidentStatus = Literal["NEW", "ACKNOWLEDGED", "INVESTIGATING", "RESOLVED", "FALSE_POSITIVE"]
CODE = r"^INC-[0-9]{4}-[0-9]{4,6}$"


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class IncidentCreate(Strict):
    siteId: UUID
    riskLevel: Literal["CRITICAL", "HIGH", "MEDIUM", "LOW"]
    riskScore: int = Field(ge=0, le=100)
    threatType: str = Field(min_length=1, max_length=120)
    primaryCameraId: UUID | None = None
    alertIds: list[UUID] = Field(default_factory=list, max_length=50)


class Transition(Strict):
    to: IncidentStatus
    note: str | None = Field(default=None, max_length=2000)
    resolution: str | None = Field(default=None, min_length=1, max_length=4000)


class LinkAlert(Strict):
    alertId: UUID


class NoteBody(Strict):
    body: str = Field(min_length=1, max_length=10000)


class HoldBody(Strict):
    reason: str = Field(min_length=3, max_length=2000)
    authorityRef: str = Field(min_length=1, max_length=200)


def _code(code: str) -> str:
    import re
    if not re.fullmatch(CODE, code):
        raise Problem(400, "Bad request", "invalid incident code")
    return code


async def _incident(db, code: str) -> dict:
    row = await db.one(queries.INCIDENT_SELECT + " where i.code = :c", c=code)
    if not row:
        raise not_found("incident")
    return row


@router.get("/incidents")
async def list_incidents(status: list[str] | None = Query(default=None), riskLevel: str | None = None, siteId: UUID | None = None,
                         from_: datetime | None = Query(default=None, alias="from"), to: datetime | None = None,
                         cursor: str | None = None, limit: int | None = None, c: Ctx = Depends(user("incidents.read"))):
    lim = limit_param(limit)
    st = [v for s in (status or []) for v in s.split(",") if v] or None
    after = S.decode_cursor(cursor)
    async with c.tx() as db:
        rows = await db.all(queries.INCIDENT_SELECT + """
          where (cast(:st as text[]) is null or i.status = any(cast(:st as text[])))
            and (cast(:rl as text) is null or i.risk_level = :rl)
            and (cast(:site as uuid) is null or i.site_id = cast(:site as uuid))
            and (cast(:f as timestamptz) is null or i.opened_at >= cast(:f as timestamptz))
            and (cast(:t as timestamptz) is null or i.opened_at < cast(:t as timestamptz))
            and (cast(:ats as timestamptz) is null or (i.opened_at, i.id) < (cast(:ats as timestamptz), cast(:aid as uuid)))
          order by i.opened_at desc, i.id desc limit :lim""", st=st, rl=riskLevel, site=siteId, f=from_, t=to,
                            ats=after and after[0], aid=after and after[1], lim=lim + 1)
    return json(S.page(rows, lim, "opened_at", S.incident))


@router.post("/incidents")
async def create_incident(body: IncidentCreate, c: Ctx = Depends(user("incidents.create")), idempotency_key: str = Header()):
    async with c.tx() as db:
        if replay := await idempotency_begin(db, c, idempotency_key):
            return json(replay["body"], replay["status"])
        row = await db.one("""insert into ibvap.incidents (source, site_id, risk_level, risk_score, threat_type, primary_camera_id, owner_id)
            values ('OPERATOR', :site, :rl, :rs, :tt, :cam, :owner) returning id, code""", site=body.siteId, rl=body.riskLevel,
                           rs=body.riskScore, tt=body.threatType, cam=body.primaryCameraId, owner=c.actor.id)
        for a in body.alertIds:
            await db.exec("insert into ibvap.incident_alerts (incident_id, alert_id) values (:i, :a)", i=row["id"], a=a)
        out = S.incident(await _incident(db, row["code"]))
        await idempotency_store(db, c, 201, out)
    return etag_json(out, 201)


@router.get("/incidents/{code}")
async def get_incident(code: str, c: Ctx = Depends(user("incidents.read"))):
    async with c.tx() as db:
        row = await _incident(db, _code(code))
    return etag_json(S.incident(row))


@router.post("/incidents/{code}/transition")
async def transition(code: str, body: Transition, request: Request, c: Ctx = Depends(user("incidents.update"))):
    version = if_match(request)
    async with c.tx() as db:
        inc = await _incident(db, _code(code))
        await db.one("select id from ibvap.transition_incident(:id, :to, :v, :n, :r)", id=inc["id"], to=body.to, v=version,
                     n=body.note, r=body.resolution)
        row = await _incident(db, code)
    return etag_json(S.incident(row))


@router.get("/incidents/{code}/history")
async def incident_history(code: str, c: Ctx = Depends(user("incidents.read"))):
    async with c.tx() as db:
        inc = await _incident(db, _code(code))
        rows = await db.all("select * from ibvap.incident_status_history where incident_id = :id order by id", id=inc["id"])
    return json([S.incident_history(r) for r in rows])


@router.post("/incidents/{code}/alerts")
async def link_alert(code: str, body: LinkAlert, c: Ctx = Depends(user("incidents.create"))):
    async with c.tx() as db:
        inc = await _incident(db, _code(code))
        if not await db.val("select 1 from ibvap.alerts where id = :a", a=body.alertId):
            raise not_found("alert")
        await db.exec("insert into ibvap.incident_alerts (incident_id, alert_id) values (:i, :a)", i=inc["id"], a=body.alertId)
    return no_content()


@router.get("/incidents/{code}/notes")
async def list_notes(code: str, c: Ctx = Depends(user("incidents.read"))):
    async with c.tx() as db:
        inc = await _incident(db, _code(code))
        rows = await db.all("""select n.*, u.full_name as author_name from ibvap.incident_notes n
            left join ibvap.users u on u.id = n.author_id where n.incident_id = :id order by n.created_at""", id=inc["id"])
    return json([S.note(r) for r in rows])


@router.post("/incidents/{code}/notes")
async def add_note(code: str, body: NoteBody, c: Ctx = Depends(user("incidents.note")),
                   idempotency_key: str | None = Header(default=None)):
    async with c.tx() as db:
        if replay := await idempotency_begin(db, c, idempotency_key):
            return json(replay["body"], replay["status"])
        inc = await _incident(db, _code(code))
        row = await db.one("insert into ibvap.incident_notes (incident_id, body) values (:i, :b) returning *", i=inc["id"], b=body.body)
        row["author_name"] = c.actor.full_name
        out = S.note(row)
        await idempotency_store(db, c, 201, out)
    return json(out, 201)


@router.post("/incidents/{code}/legal-holds")
async def hold_incident(code: str, body: HoldBody, c: Ctx = Depends(user("evidence.legal_hold"))):
    async with c.tx() as db:
        inc = await _incident(db, _code(code))
        row = await db.one("insert into ibvap.legal_holds (incident_id, reason, authority_ref) values (:i, :r, :a) returning *",
                           i=inc["id"], r=body.reason, a=body.authorityRef)
        for e in await db.all("select id from ibvap.evidence where incident_id = :i", i=inc["id"]):
            await db.val("select ibvap.record_custody(:e, 'LEGAL_HOLD_PLACED', jsonb_build_object('hold', cast(:h as text)))",
                         e=e["id"], h=str(row["id"]))
        row["incident_code"] = code
    request_lock = getattr(c.app.state, "apply_object_locks", None)
    if request_lock:
        await request_lock(incident_code=code)
    return json(S.legal_hold(row), 201)
