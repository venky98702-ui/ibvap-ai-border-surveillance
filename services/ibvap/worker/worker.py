"""IBVAP background worker.

Jobs (each is safe to run on several worker replicas at once):
  * outbox      - claims outbox rows with FOR UPDATE SKIP LOCKED and runs them
                  (delivery.webhook today). Exponential backoff, bounded attempts.
  * offline     - marks edge nodes OFFLINE after missed heartbeats and records an
                  OFFLINE health event for each of their live cameras.
  * retention   - purges evidence past its retention period: object first, then the
                  tombstone via ibvap.purge_evidence(). Legal holds always win.
                  Only APPROVED policies are enforced unless explicitly overridden.
  * partitions  - creates next months' partitions (needs the schema-owner URL).
  * heartbeat   - WORKER_HEARTBEAT system event, shown on System Health.

A delivery is marked DELIVERED only when the receiving endpoint confirms it with a
2xx response. Anything else is retried and finally marked FAILED with the reason.
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import os
import re
import time
from dataclasses import dataclass, field
from datetime import date, timedelta

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from ibvap.api import queries
from ibvap.api import serializers as S
from ibvap.api.db import SYSTEM, make_engine, transaction
from ibvap.common.logging import redact

log = logging.getLogger("ibvap.worker")

PARTITIONED = ("ibvap.camera_health_events", "ibvap.system_events", "ibvap.track_observations")


def _env_name(name: str) -> str:
    return re.sub(r"[^A-Z0-9]", "_", name.upper())


@dataclass
class WebhookTarget:
    name: str
    url: str
    secret: str | None


def webhook_target(name: str) -> WebhookTarget | None:
    """Targets are named in ALERT_WEBHOOK_TARGETS; URL and signing secret come from the
    environment (IBVAP_WEBHOOK_<NAME>_URL / _SECRET), never from the database."""
    url = os.environ.get(f"IBVAP_WEBHOOK_{_env_name(name)}_URL")
    if not url:
        return None
    return WebhookTarget(name, url, os.environ.get(f"IBVAP_WEBHOOK_{_env_name(name)}_SECRET"))


def backoff_seconds(attempt: int) -> int:
    return min(15 * 2 ** max(attempt - 1, 0), 3600)


@dataclass
class WorkerConfig:
    edge_offline_seconds: int = int(os.environ.get("EDGE_OFFLINE_SECONDS", "90"))
    retention_enforce_provisional: bool = os.environ.get("RETENTION_ENFORCE_PROVISIONAL", "").lower() in ("1", "true", "yes")
    batch: int = 20
    http_timeout: float = 10.0
    intervals: dict = field(default_factory=lambda: {"outbox": 2, "offline": 15, "retention": 3600, "partitions": 86400,
                                                     "heartbeat": 30})


class Worker:
    def __init__(self, engine: AsyncEngine, store, config: WorkerConfig | None = None, owner_engine: AsyncEngine | None = None,
                 http: httpx.AsyncClient | None = None):
        self.engine, self.store, self.owner_engine = engine, store, owner_engine
        self.config = config or WorkerConfig()
        self.http = http or httpx.AsyncClient(timeout=self.config.http_timeout)
        self.stats = {"delivered": 0, "failed": 0, "retried": 0, "purged": 0, "offline": 0}

    # ------------------------------------------------------------------ outbox
    async def run_outbox(self) -> int:
        async with transaction(self.engine, SYSTEM) as db:
            jobs = await db.all("""
              update ibvap.outbox set locked_until = now() + interval '2 minutes', attempts = attempts + 1
               where id in (select id from ibvap.outbox
                             where completed_at is null and run_after <= now()
                               and (locked_until is null or locked_until < now()) and attempts < max_attempts
                             order by run_after limit :n for update skip locked)
              returning id, kind, payload, attempts, max_attempts""", n=self.config.batch)
        for job in jobs:
            try:
                if job["kind"] == "delivery.webhook":
                    await self._webhook(job)
                else:
                    await self._finish(job, error=f"unknown job kind {job['kind']}", final=True)
            except Exception as e:  # noqa: BLE001 - a job failure must not stop the loop
                log.exception("job %s failed", job["id"])
                await self._finish(job, error=redact(str(e))[:500], final=job["attempts"] >= job["max_attempts"])
        return len(jobs)

    async def _finish(self, job: dict, error: str | None = None, final: bool = True) -> None:
        async with transaction(self.engine, SYSTEM) as db:
            if error is None or final:
                await db.exec("update ibvap.outbox set completed_at = now(), locked_until = null, last_error = :e where id = :id",
                              id=job["id"], e=error)
            else:
                await db.exec("update ibvap.outbox set locked_until = null, last_error = :e, "
                              "run_after = now() + make_interval(secs => :s) where id = :id",
                              id=job["id"], e=error, s=backoff_seconds(job["attempts"]))

    async def _webhook(self, job: dict) -> None:
        delivery_id = job["payload"]["deliveryId"]
        async with transaction(self.engine, SYSTEM) as db:
            d = await db.one("select * from ibvap.alert_deliveries where id = :id", id=delivery_id)
            if d is None or d["status"] in ("DELIVERED", "CANCELLED", "FAILED"):
                await db.exec("update ibvap.outbox set completed_at = now(), locked_until = null where id = :id", id=job["id"])
                return
            alert = await db.one(queries.ALERT_SELECT + " where a.id = :id", id=d["alert_id"])
            await db.exec("update ibvap.alert_deliveries set status = 'SENDING', attempts = least(attempts + 1, 20) where id = :id",
                          id=delivery_id)
        target = webhook_target(d["recipient"])
        if target is None:
            await self._delivery_result(job, delivery_id, ok=False, error=f"webhook target '{d['recipient']}' is not configured",
                                        final=True)
            return
        body = json.dumps({"deliveryId": str(delivery_id), "alert": S.alert(alert)}, separators=(",", ":"), default=str).encode()
        headers = {"content-type": "application/json", "idempotency-key": str(delivery_id), "x-ibvap-delivery": str(delivery_id),
                   "x-ibvap-timestamp": str(int(time.time()))}
        if target.secret:
            mac = hmac.new(target.secret.encode(), headers["x-ibvap-timestamp"].encode() + b"." + body, hashlib.sha256)
            headers["x-ibvap-signature"] = "sha256=" + mac.hexdigest()
        try:
            r = await self.http.post(target.url, content=body, headers=headers)
            ok, error = 200 <= r.status_code < 300, None if 200 <= r.status_code < 300 else f"HTTP {r.status_code}"
        except httpx.HTTPError as e:
            ok, error = False, f"{type(e).__name__}: {redact(str(e))}"[:500]
        await self._delivery_result(job, delivery_id, ok, error, final=job["attempts"] >= job["max_attempts"])

    async def _delivery_result(self, job: dict, delivery_id, ok: bool, error: str | None, final: bool) -> None:
        async with transaction(self.engine, SYSTEM) as db:
            if ok:
                await db.exec("update ibvap.alert_deliveries set status = 'DELIVERED', delivered_at = now(), last_error = null, "
                              "next_attempt_at = null where id = :id", id=delivery_id)
                await db.exec("update ibvap.outbox set completed_at = now(), locked_until = null, last_error = null where id = :id",
                              id=job["id"])
                self.stats["delivered"] += 1
            elif final:
                await db.exec("update ibvap.alert_deliveries set status = 'FAILED', last_error = :e, next_attempt_at = null "
                              "where id = :id", id=delivery_id, e=error)
                await db.exec("update ibvap.outbox set completed_at = now(), locked_until = null, last_error = :e where id = :id",
                              id=job["id"], e=error)
                self.stats["failed"] += 1
            else:
                wait = backoff_seconds(job["attempts"])
                await db.exec("update ibvap.alert_deliveries set status = 'QUEUED', last_error = :e, "
                              "next_attempt_at = now() + make_interval(secs => :s) where id = :id", id=delivery_id, e=error, s=wait)
                await db.exec("update ibvap.outbox set locked_until = null, last_error = :e, run_after = now() + make_interval(secs => :s) "
                              "where id = :id", id=job["id"], e=error, s=wait)
                self.stats["retried"] += 1

    # ------------------------------------------------------------------ edge liveness
    async def mark_offline(self) -> int:
        async with transaction(self.engine, SYSTEM) as db:
            nodes = await db.all("""
              update ibvap.edge_nodes set status = 'OFFLINE'
               where status in ('ONLINE', 'DEGRADED')
                 and (last_heartbeat_at is null or last_heartbeat_at < now() - make_interval(secs => :s))
              returning id, name""", s=self.config.edge_offline_seconds)
            for n in nodes:
                await db.exec("""
                  insert into ibvap.camera_health_events (camera_id, status, reason, occurred_at)
                  select c.id, 'OFFLINE', 'Edge node heartbeat lost', now() from ibvap.cameras c
                   where c.edge_node_id = :n and c.mode = 'LIVE' and c.status <> 'OFFLINE'""", n=n["id"])
                await db.exec("insert into ibvap.system_events (source, level, code, edge_node_id, detail) "
                              "values ('worker', 'WARN', 'EDGE_NODE_OFFLINE', :n, jsonb_build_object('name', cast(:c as text)))",
                              n=n["id"], c=n["name"])
        self.stats["offline"] += len(nodes)
        return len(nodes)

    # ------------------------------------------------------------------ retention
    async def retention(self) -> dict:
        async with transaction(self.engine, SYSTEM) as db:
            due = await db.all("""
              select d.evidence_id, d.code, d.data_class, d.action, p.approval_status, e.storage_key
                from ibvap.evidence_due_for_retention(now()) d
                join ibvap.retention_policies p on p.data_class = d.data_class
                join ibvap.evidence e on e.id = d.evidence_id""")
        result = {"purged": 0, "skippedProvisional": 0, "archiveNotImplemented": 0, "errors": 0}
        for row in due:
            if row["approval_status"] != "APPROVED" and not self.config.retention_enforce_provisional:
                result["skippedProvisional"] += 1
                continue
            if row["action"] != "DELETE":
                result["archiveNotImplemented"] += 1
                continue
            try:
                async with transaction(self.engine, SYSTEM) as db:
                    # Re-checks legal hold and due-ness inside the transaction; raises if either changed.
                    if await db.val("select ibvap.is_under_legal_hold(:id)", id=row["evidence_id"]):
                        continue
                    self.store.delete(row["storage_key"])
                    await db.val("select ibvap.purge_evidence(:id)", id=row["evidence_id"])
                result["purged"] += 1
            except Exception as e:  # noqa: BLE001
                result["errors"] += 1
                log.warning("retention of %s failed: %s", row["code"], redact(str(e)))
        self.stats["purged"] += result["purged"]
        if any(result.values()):
            async with transaction(self.engine, SYSTEM) as db:
                await db.exec("insert into ibvap.system_events (source, level, code, detail) values "
                              "('worker', 'INFO', 'RETENTION_RUN', cast(:d as jsonb))", d=json.dumps(result))
        return result

    # ------------------------------------------------------------------ partitions
    async def ensure_partitions(self, months: int = 3) -> dict:
        """Create monthly partitions ahead of time, starting NEXT month.

        Rows already written to a table's default partition (e.g. the month the system
        was installed) stay there: PostgreSQL refuses to create a partition whose range
        overlaps rows in the default partition. Each month is attempted separately so one
        conflict (e.g. a future-dated row) is reported without blocking the rest."""
        if self.owner_engine is None:
            log.warning("partition maintenance skipped: DATABASE_MIGRATOR_URL not configured (default partitions still accept rows)")
            return {"created": 0, "skipped": "no owner connection"}
        today = date.today()
        first_next = (today.replace(day=1) + timedelta(days=32)).replace(day=1)
        result = {"ok": 0, "conflicts": []}
        for t in PARTITIONED:
            month = first_next
            for _ in range(months):
                try:
                    async with self.owner_engine.begin() as conn:
                        await conn.execute(text("select ibvap.ensure_monthly_partitions(cast(:t as regclass), :f, 1)"),
                                           {"t": t, "f": month})
                    result["ok"] += 1
                except Exception as e:  # noqa: BLE001
                    result["conflicts"].append(f"{t} {month:%Y-%m}")
                    log.warning("partition %s %s not created: %s", t, f"{month:%Y-%m}", redact(str(e))[:200])
                month = (month + timedelta(days=32)).replace(day=1)
        return result

    async def heartbeat(self) -> None:
        async with transaction(self.engine, SYSTEM) as db:
            await db.exec("insert into ibvap.system_events (source, level, code, detail) values "
                          "('worker', 'INFO', 'WORKER_HEARTBEAT', cast(:d as jsonb))", d=json.dumps(self.stats))

    # ------------------------------------------------------------------ loop
    async def run_forever(self, stop: asyncio.Event | None = None) -> None:
        stop = stop or asyncio.Event()
        jobs = {"outbox": self.run_outbox, "offline": self.mark_offline, "retention": self.retention,
                "partitions": self.ensure_partitions, "heartbeat": self.heartbeat}
        due = {k: 0.0 for k in jobs}
        while not stop.is_set():
            now = time.monotonic()
            for name, fn in jobs.items():
                if now >= due[name]:
                    due[name] = now + self.config.intervals[name]
                    try:
                        n = await fn()
                        if name == "outbox" and n:  # drain quickly while there is work
                            due[name] = now
                    except Exception:  # noqa: BLE001
                        log.exception("worker job %s failed", name)
            try:
                await asyncio.wait_for(stop.wait(), timeout=1.0)
            except asyncio.TimeoutError:
                pass


async def main() -> None:
    from ibvap.api.config import Settings
    from ibvap.api.storage import make_store
    from ibvap.common.logging import configure

    settings = Settings()
    configure(settings.log_level)
    settings.validate()
    engine = make_engine(settings.database_url, app="ibvap-worker", pool_size=4)
    owner_url = os.environ.get("DATABASE_MIGRATOR_URL")
    owner = make_engine(owner_url, app="ibvap-worker-maint", pool_size=1) if owner_url else None
    worker = Worker(engine, make_store(settings), owner_engine=owner)
    log.info("worker started")
    stop = asyncio.Event()
    import signal
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    try:
        await worker.run_forever(stop)
    finally:
        await worker.http.aclose()
        await engine.dispose()
        if owner:
            await owner.dispose()
