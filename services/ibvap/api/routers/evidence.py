"""Evidence: metadata, custody, signed download/export, review, legal holds."""
from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field

from ibvap.api import queries, serializers as S
from ibvap.api.context import Ctx, user
from ibvap.api.errors import Problem
from ibvap.api.routers._util import etag_json, if_match, json, limit_param, not_found

router = APIRouter(prefix="/v1")


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Review(Strict):
    reviewStatus: Literal["PENDING", "VERIFIED", "FLAGGED"]


class HoldBody(Strict):
    reason: str = Field(min_length=3, max_length=2000)
    authorityRef: str = Field(min_length=1, max_length=200)


class Release(Strict):
    releaseReason: str = Field(min_length=3, max_length=2000)


def _code(code: str) -> str:
    if not re.fullmatch(r"^EVD-[0-9]{4}-[0-9]{4,6}$", code):
        raise Problem(400, "Bad request", "invalid evidence code")
    return code


async def _evidence(db, code: str) -> dict:
    row = await db.one(queries.EVIDENCE_SELECT + " where e.code = :c", c=_code(code))
    if not row:
        raise not_found("evidence")
    return row


@router.get("/evidence")
async def list_evidence(incident: str | None = None, siteId: UUID | None = None, cursor: str | None = None,
                        limit: int | None = None, c: Ctx = Depends(user("evidence.read"))):
    lim = limit_param(limit)
    after = S.decode_cursor(cursor)
    async with c.tx() as db:
        rows = await db.all(queries.EVIDENCE_SELECT + """
          where (cast(:inc as text) is null or i.code = :inc) and (cast(:site as uuid) is null or e.site_id = cast(:site as uuid))
            and (cast(:ats as timestamptz) is null or (e.captured_at, e.id) < (cast(:ats as timestamptz), cast(:aid as uuid)))
          order by e.captured_at desc, e.id desc limit :lim""", inc=incident, site=siteId, ats=after and after[0],
                            aid=after and after[1], lim=lim + 1)
    return json(S.page(rows, lim, "captured_at", S.evidence))


@router.get("/evidence/{code}")
async def get_evidence(code: str, c: Ctx = Depends(user("evidence.read"))):
    async with c.tx() as db:
        row = await _evidence(db, code)
        await db.val("select ibvap.record_custody(:e, 'VIEWED')", e=row["id"])
    return json(S.evidence(row))


async def _signed_url(c: Ctx, row: dict, action: str) -> dict:
    if row["purged_at"] is not None:
        raise Problem(410, "Gone", "media was destroyed by the retention policy; metadata and custody remain")
    if row["uploaded_at"] is None:
        raise Problem(409, "Not uploaded", "the edge node has not uploaded this evidence yet")
    ext = {"image/jpeg": "jpg", "image/png": "png", "video/mp4": "mp4"}[row["mime_type"]]
    url = c.app.state.store.presign_get(row["storage_key"], f"{row['code']}.{ext}", expires=60)
    return {"url": url, "expiresAt": S.iso(datetime.now(timezone.utc) + timedelta(seconds=60)), "sha256": row["sha256"].strip()}


@router.post("/evidence/{code}/download-url")
async def download_url(code: str, c: Ctx = Depends(user("evidence.download"))):
    async with c.tx() as db:
        row = await _evidence(db, code)
        out = await _signed_url(c, row, "DOWNLOAD_URL_ISSUED")
        await db.val("select ibvap.record_custody(:e, 'DOWNLOAD_URL_ISSUED', jsonb_build_object('ttlSeconds', 60))", e=row["id"])
    return json(out, 201)


@router.post("/evidence/{code}/export")
async def export(code: str, c: Ctx = Depends(user("evidence.download"))):
    """Export package: metadata, full chain of custody, hash and a signed media URL. Recorded as EXPORTED."""
    async with c.tx() as db:
        row = await _evidence(db, code)
        media = await _signed_url(c, row, "EXPORTED")
        await db.val("select ibvap.record_custody(:e, 'EXPORTED', jsonb_build_object('format', 'ibvap-export-v1'))", e=row["id"])
        custody = await db.all("select * from ibvap.evidence_custody_events where evidence_id = :e order by id", e=row["id"])
    return json({"format": "ibvap-export-v1", "exportedAt": S.iso(datetime.now(timezone.utc)), "exportedBy": str(c.actor.id),
                 "evidence": S.evidence(row), "custody": [S.custody(r) for r in custody], "media": media}, 201)


@router.patch("/evidence/{code}/review")
async def review(code: str, body: Review, request: Request, c: Ctx = Depends(user("evidence.review"))):
    version = if_match(request)
    async with c.tx() as db:
        row = await _evidence(db, code)
        n = await db.exec("update ibvap.evidence set review_status = :s where id = :id and version = :v",
                          s=body.reviewStatus, id=row["id"], v=version)
        if n == 0:
            raise Problem(412, "Version conflict", "evidence changed since your version", "IB409")
        row = await _evidence(db, code)
    return etag_json(S.evidence(row))


@router.get("/evidence/{code}/custody")
async def custody(code: str, c: Ctx = Depends(user("evidence.read"))):
    async with c.tx() as db:
        row = await _evidence(db, code)
        rows = await db.all("select * from ibvap.evidence_custody_events where evidence_id = :e order by id", e=row["id"])
    return json([S.custody(r) for r in rows])


@router.post("/evidence/{code}/legal-holds")
async def hold_evidence(code: str, body: HoldBody, c: Ctx = Depends(user("evidence.legal_hold"))):
    async with c.tx() as db:
        ev = await _evidence(db, code)
        row = await db.one("insert into ibvap.legal_holds (evidence_id, reason, authority_ref) values (:e, :r, :a) returning *",
                           e=ev["id"], r=body.reason, a=body.authorityRef)
        await db.val("select ibvap.record_custody(:e, 'LEGAL_HOLD_PLACED', jsonb_build_object('hold', cast(:h as text)))",
                     e=ev["id"], h=str(row["id"]))
        row["evidence_code"] = code
    return json(S.legal_hold(row), 201)


@router.post("/legal-holds/{holdId}/release")
async def release(holdId: UUID, body: Release, request: Request, c: Ctx = Depends(user("evidence.legal_hold"))):
    version = if_match(request)
    async with c.tx() as db:
        n = await db.exec("update ibvap.legal_holds set release_reason = :r where id = :id and version = :v",
                          r=body.releaseReason, id=holdId, v=version)
        if n == 0:
            if await db.val("select 1 from ibvap.legal_holds where id = :id", id=holdId):
                raise Problem(412, "Version conflict", "hold changed since your version", "IB409")
            raise not_found("legal hold")
        row = await db.one("""select h.*, i.code as incident_code, e.code as evidence_code from ibvap.legal_holds h
            left join ibvap.incidents i on i.id = h.incident_id left join ibvap.evidence e on e.id = h.evidence_id where h.id = :id""", id=holdId)
        targets = await db.all("select id from ibvap.evidence where id = :e or (cast(:i as uuid) is not null and incident_id = cast(:i as uuid))",
                               e=row["evidence_id"], i=row["incident_id"])
        for t in targets:
            await db.val("select ibvap.record_custody(:e, 'LEGAL_HOLD_RELEASED', jsonb_build_object('hold', cast(:h as text)))",
                         e=t["id"], h=str(holdId))
    return etag_json(S.legal_hold(row))
