"""Analytics computed from persisted data only. "No data" is null, never 0 (Phase 5F)."""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query

from ibvap.api import serializers as S
from ibvap.api.context import Ctx, user
from ibvap.api.errors import Problem
from ibvap.api.routers._util import json

router = APIRouter(prefix="/v1/analytics")
VEHICLES = ["car", "motorcycle", "bus", "truck", "bicycle"]


def _range(f: datetime, t: datetime) -> None:
    if t <= f:
        raise Problem(400, "Bad request", "to must be after from")
    if (t - f).days > 400:
        raise Problem(400, "Bad request", "range is limited to 400 days")


@router.get("/summary")
async def summary(from_: datetime = Query(alias="from"), to: datetime = Query(), siteId: UUID | None = None,
                  c: Ctx = Depends(user("analytics.read"))):
    _range(from_, to)
    async with c.tx() as db:
        r = await db.one("""
          with tr as (select t.* from ibvap.tracks t join ibvap.cameras c on c.id = t.camera_id
                      where t.first_seen_at >= :f and t.first_seen_at < :t and (cast(:s as uuid) is null or c.site_id = cast(:s as uuid))),
               al as (select * from ibvap.alerts where raised_at >= :f and raised_at < :t and (cast(:s as uuid) is null or site_id = cast(:s as uuid))),
               ze as (select z.* from ibvap.zone_events z join ibvap.tracks t on t.id = z.track_id join ibvap.cameras c on c.id = t.camera_id
                      where z.occurred_at >= :f and z.occurred_at < :t and (cast(:s as uuid) is null or c.site_id = cast(:s as uuid))),
               inc as (select * from ibvap.incidents where (cast(:s as uuid) is null or site_id = cast(:s as uuid)))
          select (select count(*) from tr)::int as detections,
                 (select count(*) from tr where object_class = 'person')::int as persons,
                 (select count(*) from tr where object_class = any(cast(:veh as text[])))::int as vehicles,
                 (select coalesce(jsonb_object_agg(severity, n), '{}'::jsonb) from (select severity, count(*)::int n from al group by 1) x) as by_sev,
                 (select count(*) from ze where kind = 'RESTRICTED_VIOLATION')::int as violations,
                 (select count(*) from inc where opened_at >= :f and opened_at < :t)::int as opened,
                 (select count(*) from inc where resolved_at >= :f and resolved_at < :t)::int as resolved,
                 (exists(select 1 from tr where source = 'DEMO') or exists(select 1 from al where source = 'DEMO')
                  or exists(select 1 from inc where source = 'DEMO' and opened_at >= :f and opened_at < :t)) as demo""",
                         f=from_, t=to, s=siteId, veh=VEHICLES)
    return json({"from": S.iso(from_), "to": S.iso(to), "detections": r["detections"], "personDetections": r["persons"],
                 "vehicleDetections": r["vehicles"], "alertsBySeverity": r["by_sev"], "zoneViolations": r["violations"],
                 "incidentsOpened": r["opened"], "incidentsResolved": r["resolved"], "includesDemoData": r["demo"]})


@router.get("/timeseries")
async def timeseries(from_: datetime = Query(alias="from"), to: datetime = Query(), bucket: Literal["hour", "day"] = Query(),
                     metric: Literal["alerts", "detections", "incidents", "zone_violations"] = Query(), siteId: UUID | None = None,
                     c: Ctx = Depends(user("analytics.read"))):
    _range(from_, to)
    if bucket == "hour" and (to - from_).days > 31:
        raise Problem(400, "Bad request", "hourly buckets are limited to 31 days")
    source = {
        "alerts": ("select raised_at as ts, raised_at as first from ibvap.alerts where (cast(:s as uuid) is null or site_id = cast(:s as uuid))", None),
        "detections": ("select t.first_seen_at as ts from ibvap.tracks t join ibvap.cameras c on c.id = t.camera_id "
                       "where (cast(:s as uuid) is null or c.site_id = cast(:s as uuid))", None),
        "incidents": ("select opened_at as ts from ibvap.incidents where (cast(:s as uuid) is null or site_id = cast(:s as uuid))", None),
        "zone_violations": ("select z.occurred_at as ts from ibvap.zone_events z join ibvap.tracks t on t.id = z.track_id "
                            "join ibvap.cameras c on c.id = t.camera_id where z.kind = 'RESTRICTED_VIOLATION' "
                            "and (cast(:s as uuid) is null or c.site_id = cast(:s as uuid))", None),
    }[metric][0]
    async with c.tx() as db:
        # Buckets before the platform held ANY record for this metric are "unavailable" (null), not zero.
        rows = await db.all(f"""
          with src as ({source}), first as (select min(ts) as f from src)
          select g as bucket_start,
                 case when (select f from first) is null or g + cast(:step as interval) <= (select f from first) then null
                      else (select count(*) from src where ts >= g and ts < g + cast(:step as interval))::int end as value
          from generate_series(date_trunc(:b, cast(:f as timestamptz)), cast(:t as timestamptz) - interval '1 microsecond',
                               cast(:step as interval)) g
          order by g""", s=siteId, b=bucket, f=from_, t=to, step=timedelta(hours=1) if bucket == "hour" else timedelta(days=1))
    return json([{"bucketStart": S.iso(r["bucket_start"]), "value": r["value"]} for r in rows])


@router.get("/sectors")
async def sectors(from_: datetime = Query(alias="from"), to: datetime = Query(), c: Ctx = Depends(user("analytics.read"))):
    _range(from_, to)
    async with c.tx() as db:
        rows = await db.all("""
          select s.id, s.code, s.sector,
                 (select count(*) from ibvap.cameras c where c.site_id = s.id)::int as cameras,
                 (select count(*) from ibvap.alerts a where a.site_id = s.id and a.raised_at >= :f and a.raised_at < :t)::int as alerts,
                 (select count(*) from ibvap.incidents i where i.site_id = s.id and i.opened_at >= :f and i.opened_at < :t)::int as incidents,
                 (select a.severity from ibvap.alerts a join ibvap.severities v on v.code = a.severity
                  where a.site_id = s.id and a.status <> 'RESOLVED' and a.severity <> 'INFO' order by v.rank limit 1) as top
          from ibvap.sites s order by s.code""", f=from_, t=to)
    return json([{"siteId": str(r["id"]), "siteCode": r["code"], "sector": r["sector"], "cameras": r["cameras"], "alerts": r["alerts"],
                  "incidents": r["incidents"], "highestOpenRisk": r["top"]} for r in rows])


@router.get("/cameras")
async def camera_uptime(from_: datetime = Query(alias="from"), to: datetime = Query(), c: Ctx = Depends(user("analytics.read"))):
    """Uptime = share of the period in ONLINE status, from the health-event timeline.
    A camera with no health events at or before the period end has unknown uptime (null)."""
    _range(from_, to)
    async with c.tx() as db:
        rows = await db.all("""
          with cams as (select c.id, c.code, c.mode from ibvap.cameras c),
               ev as (select h.camera_id, h.status, greatest(h.occurred_at, cast(:f as timestamptz)) as start_at,
                             lead(h.occurred_at) over (partition by h.camera_id order by h.occurred_at, h.id) as next_at
                      from ibvap.camera_health_events h
                      where h.occurred_at < :t
                        and h.occurred_at >= coalesce((select max(p.occurred_at) from ibvap.camera_health_events p
                                                       where p.camera_id = h.camera_id and p.occurred_at <= :f), '-infinity'))
          select cams.id, cams.code, cams.mode,
                 sum(extract(epoch from least(coalesce(ev.next_at, :t), :t) - ev.start_at))
                   filter (where ev.status = 'ONLINE' and coalesce(ev.next_at, :t) > ev.start_at) as online_s,
                 sum(extract(epoch from least(coalesce(ev.next_at, :t), :t) - ev.start_at))
                   filter (where coalesce(ev.next_at, :t) > ev.start_at) as known_s
          from cams left join ev on ev.camera_id = cams.id
          group by cams.id, cams.code, cams.mode order by cams.code""", f=from_, t=to)
    period = (to - from_).total_seconds()
    return json([{"cameraId": str(r["id"]), "code": r["code"], "mode": r["mode"],
                  "uptime": round(float(r["online_s"] or 0) / period, 4) if r["known_s"] else None,
                  "observedFraction": round(float(r["known_s"]) / period, 4) if r["known_s"] else 0.0} for r in rows])


@router.get("/zones")
async def zone_activity(from_: datetime = Query(alias="from"), to: datetime = Query(), c: Ctx = Depends(user("analytics.read"))):
    _range(from_, to)
    async with c.tx() as db:
        rows = await db.all("""
          select z.id, z.name, z.type, c.code as camera_code,
                 count(e.*) filter (where e.kind = 'ENTER')::int as entries,
                 count(e.*) filter (where e.kind = 'RESTRICTED_VIOLATION')::int as violations,
                 count(e.*) filter (where e.kind = 'LOITER')::int as loitering
          from ibvap.zones z join ibvap.cameras c on c.id = z.camera_id
          left join ibvap.zone_events e on e.zone_id = z.id and e.occurred_at >= :f and e.occurred_at < :t
          group by z.id, z.name, z.type, c.code order by c.code, z.name""", f=from_, t=to)
    return json([{"zoneId": str(r["id"]), "name": r["name"], "type": r["type"], "cameraCode": r["camera_code"],
                  "entries": r["entries"], "violations": r["violations"], "loitering": r["loitering"]} for r in rows])


@router.get("/incidents")
async def incident_resolution(from_: datetime = Query(alias="from"), to: datetime = Query(), c: Ctx = Depends(user("analytics.read"))):
    _range(from_, to)
    async with c.tx() as db:
        r = await db.one("""
          select count(*)::int as resolved,
                 percentile_cont(0.5) within group (order by extract(epoch from resolved_at - opened_at) / 60) as median_min,
                 percentile_cont(0.9) within group (order by extract(epoch from resolved_at - opened_at) / 60) as p90_min
          from ibvap.incidents where resolved_at >= :f and resolved_at < :t""", f=from_, t=to)
        open_ = await db.val("select count(*)::int from ibvap.incidents where status in ('NEW', 'ACKNOWLEDGED', 'INVESTIGATING')")
    return json({"resolved": r["resolved"], "open": open_,
                 "medianResolutionMinutes": round(r["median_min"], 1) if r["median_min"] is not None else None,
                 "p90ResolutionMinutes": round(r["p90_min"], 1) if r["p90_min"] is not None else None})


@router.get("/operators")
async def operator_activity(from_: datetime = Query(alias="from"), to: datetime = Query(), c: Ctx = Depends(user("audit.read"))):
    _range(from_, to)
    async with c.tx() as db:
        rows = await db.all("""
          select l.actor_id, u.full_name, l.action, count(*)::int as n from ibvap.audit_log l
          left join ibvap.users u on u.id = l.actor_id
          where l.actor_type = 'USER' and l.at >= :f and l.at < :t group by 1, 2, 3 order by 1, 4 desc""", f=from_, t=to)
    out: dict[str, dict] = {}
    for r in rows:
        o = out.setdefault(str(r["actor_id"]), {"userId": str(r["actor_id"]), "fullName": r["full_name"], "actions": {}})
        o["actions"][r["action"]] = r["n"]
    return json(list(out.values()))
