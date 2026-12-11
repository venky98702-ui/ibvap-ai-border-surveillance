"""Alerts: list/read, manual alerts, workflow transitions, escalation, history, broadcast."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Body, Depends, Header, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from ibvap.api import queries, serializers as S
from ibvap.api.context import Ctx, idempotency_begin, idempotency_store, user
from ibvap.api.errors import Problem
from ibvap.api.routers._util import etag_json, if_match, json, limit_param, not_found

router = APIRouter(prefix="/v1/alerts")
Severity = Literal["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"]
AlertStatus = Literal["ACTIVE", "ACKNOWLEDGED", "INVESTIGATING", "RESOLVED"]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Note(Strict):
    note: str | None = Field(default=None, max_length=2000)


class Escalate(Strict):
    severity: Severity
    note: str | None = Field(default=None, max_length=2000)


class ManualAlert(Strict):
    siteId: UUID
    cameraId: UUID | None = None
    severity: Severity
    title: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=4000)


class BroadcastRequest(Strict):
    alertId: str = Field(min_length=1)
    idempotencyKey: str = Field(min_length=1)
    severity: Severity
    title: str = Field(max_length=200)
    description: str = Field(max_length=4000)
    cameraId: str
    sector: str | None = None
    trackingId: str | None = None
    occurredAt: datetime


def _csv(values: list[str] | None, allowed: set[str], name: str) -> list[str] | None:
    if not values:
        return None
    out = [v for raw in values for v in raw.split(",") if v]
    bad = [v for v in out if v not in allowed]
    if bad:
        raise Problem(400, "Bad request", f"invalid {name}: {', '.join(bad)}")
    return out


@router.get("")
async def list_alerts(status: list[str] | None = Query(default=None), severity: list[str] | None = Query(default=None),
                      cameraId: UUID | None = None, siteId: UUID | None = None,
                      from_: datetime | None = Query(default=None, alias="from"), to: datetime | None = None,
                      cursor: str | None = None, limit: int | None = None, c: Ctx = Depends(user("alerts.read"))):
    lim = limit_param(limit)
    st = _csv(status, {"ACTIVE", "ACKNOWLEDGED", "INVESTIGATING", "RESOLVED"}, "status")
    sv = _csv(severity, {"CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"}, "severity")
    after = S.decode_cursor(cursor)
    async with c.tx() as db:
        rows = await db.all(queries.ALERT_SELECT + """
          where (cast(:st as text[]) is null or a.status = any(cast(:st as text[])))
            and (cast(:sv as text[]) is null or a.severity = any(cast(:sv as text[])))
            and (cast(:cam as uuid) is null or a.camera_id = cast(:cam as uuid))
            and (cast(:site as uuid) is null or a.site_id = cast(:site as uuid))
            and (cast(:f as timestamptz) is null or a.raised_at >= cast(:f as timestamptz))
            and (cast(:t as timestamptz) is null or a.raised_at < cast(:t as timestamptz))
            and (cast(:ats as timestamptz) is null or (a.raised_at, a.id) < (cast(:ats as timestamptz), cast(:aid as uuid)))
          order by a.raised_at desc, a.id desc limit :lim""", st=st, sv=sv, cam=cameraId, site=siteId, f=from_, t=to,
                            ats=after and after[0], aid=after and after[1], lim=lim + 1)
    return json(S.page(rows, lim, "raised_at", S.alert))


@router.post("")
async def create_manual_alert(body: ManualAlert, c: Ctx = Depends(user("alerts.create")),
                              idempotency_key: str = Header()):
    async with c.tx() as db:
        if replay := await idempotency_begin(db, c, idempotency_key):
            return json(replay["body"], 200)
        if body.cameraId and await db.val("select site_id from ibvap.cameras where id = :c", c=body.cameraId) != body.siteId:
            raise Problem(422, "Business rule violated", "camera does not belong to that site", "IB422")
        row = await db.one("""insert into ibvap.alerts (idempotency_key, source, site_id, camera_id, rule, severity, title, description, occurred_at)
            values (:k, 'OPERATOR', :site, :cam, 'MANUAL', :sev, :title, :descr, now()) returning id""",
                           k=f"op:{c.actor.id}:{idempotency_key}", site=body.siteId, cam=body.cameraId, sev=body.severity,
                           title=body.title, descr=body.description or "")
        out = S.alert(await db.one(queries.ALERT_SELECT + " where a.id = :id", id=row["id"]))
        await idempotency_store(db, c, 201, out)
    return etag_json(out, 201)


@router.get("/{alertId}")
async def get_alert(alertId: UUID, c: Ctx = Depends(user("alerts.read"))):
    async with c.tx() as db:
        row = await db.one(queries.ALERT_SELECT + " where a.id = :id", id=alertId)
    if not row:
        raise not_found("alert")
    return etag_json(S.alert(row))


async def _transition(c: Ctx, alert_id: UUID, to: str, version: int, note: str | None):
    async with c.tx() as db:
        await db.one("select id from ibvap.transition_alert(:id, :to, :v, :n)", id=alert_id, to=to, v=version, n=note)
        row = await db.one(queries.ALERT_SELECT + " where a.id = :id", id=alert_id)
    return etag_json(S.alert(row))


@router.post("/{alertId}/acknowledge")
async def acknowledge(alertId: UUID, request: Request, body: Note | None = Body(default=None), c: Ctx = Depends(user("alerts.ack"))):
    return await _transition(c, alertId, "ACKNOWLEDGED", if_match(request), body.note if body else None)


@router.post("/{alertId}/investigate")
async def investigate(alertId: UUID, request: Request, body: Note | None = Body(default=None), c: Ctx = Depends(user("alerts.investigate"))):
    return await _transition(c, alertId, "INVESTIGATING", if_match(request), body.note if body else None)


@router.post("/{alertId}/resolve")
async def resolve(alertId: UUID, request: Request, body: Note | None = Body(default=None), c: Ctx = Depends(user("alerts.resolve"))):
    return await _transition(c, alertId, "RESOLVED", if_match(request), body.note if body else None)


@router.post("/{alertId}/reopen")
async def reopen(alertId: UUID, request: Request, body: Note | None = Body(default=None), c: Ctx = Depends(user("alerts.escalate"))):
    return await _transition(c, alertId, "ACTIVE", if_match(request), body.note if body else None)


@router.post("/{alertId}/escalate")
async def escalate(alertId: UUID, body: Escalate, request: Request, c: Ctx = Depends(user("alerts.escalate"))):
    version = if_match(request)
    async with c.tx() as db:
        await db.one("select id from ibvap.escalate_alert(:id, :s, :v, :n)", id=alertId, s=body.severity, v=version, n=body.note)
        row = await db.one(queries.ALERT_SELECT + " where a.id = :id", id=alertId)
    return etag_json(S.alert(row))


@router.get("/{alertId}/history")
async def history(alertId: UUID, c: Ctx = Depends(user("alerts.read"))):
    async with c.tx() as db:
        if not await db.val("select 1 from ibvap.alerts where id = :id", id=alertId):
            raise not_found("alert")
        rows = await db.all("select * from ibvap.alert_status_history where alert_id = :id order by id", id=alertId)
    return json([S.alert_history(r) for r in rows])


# ------------------------------------------------------------------ broadcast
def _receipt(alert_id: UUID, accepted_at: datetime, recipients: int) -> dict:
    return {"deliveryId": str(uuid.uuid5(uuid.NAMESPACE_URL, f"ibvap:broadcast:{alert_id}")),
            "acceptedAt": S.iso(accepted_at), "recipients": recipients}


@router.post("/{alertId}/broadcasts")
async def broadcast(alertId: UUID, body: BroadcastRequest, request: Request, c: Ctx = Depends(user("alerts.broadcast")),
                    idempotency_key: str = Header()):
    if idempotency_key != str(alertId) or body.alertId != str(alertId) or body.idempotencyKey != str(alertId):
        raise Problem(422, "Business rule violated", "Idempotency-Key, idempotencyKey and alertId must equal the alert id", "IB422")
    targets = request.app.state.webhook_targets
    async with c.tx() as db:
        if not await db.val("select 1 from ibvap.alerts where id = :id", id=alertId):
            raise not_found("alert")
        existing = await db.one("select min(created_at) as at, count(*)::int as n from ibvap.alert_deliveries where alert_id = :id",
                                id=alertId)
        if existing["n"]:
            # Idempotent replay: already accepted under this key; nothing is sent twice.
            return json(_receipt(alertId, existing["at"], existing["n"]), 409)
        users = await db.all("select user_id from ibvap.console_recipients(:id)", id=alertId)
        now = datetime.now(timezone.utc)
        for u in users:
            await db.exec("insert into ibvap.alert_deliveries (alert_id, channel, recipient, idempotency_key) "
                          "values (:a, 'CONSOLE', :r, :k)", a=alertId, r=str(u["user_id"]), k=f"{alertId}:CONSOLE:{u['user_id']}")
        for name in targets:
            d = await db.one("insert into ibvap.alert_deliveries (alert_id, channel, recipient, idempotency_key, next_attempt_at) "
                             "values (:a, 'WEBHOOK', :r, :k, now()) returning id", a=alertId, r=name, k=f"{alertId}:WEBHOOK:{name}")
            await db.exec("insert into ibvap.outbox (kind, payload, dedupe_key) values ('delivery.webhook', "
                          "jsonb_build_object('deliveryId', cast(:d as text)), :k)", d=str(d["id"]), k=f"webhook:{d['id']}")
        await db.val("select ibvap.audit('alerts.broadcast', 'alerts', :id, jsonb_build_object('recipients', cast(:n as int)))",
                     id=str(alertId), n=len(users) + len(targets))
    return json(_receipt(alertId, now, len(users) + len(targets)), 201)


@router.get("/{alertId}/broadcasts")
async def deliveries(alertId: UUID, c: Ctx = Depends(user("alerts.read"))):
    async with c.tx() as db:
        if not await db.val("select 1 from ibvap.alerts where id = :id", id=alertId):
            raise not_found("alert")
        rows = await db.all("select * from ibvap.alert_deliveries where alert_id = :id order by channel, recipient", id=alertId)
    return json([S.delivery(r) for r in rows])
