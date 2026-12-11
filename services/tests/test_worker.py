"""Worker jobs against real PostgreSQL 16 and a real HTTP webhook receiver."""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone

import pytest
import uvicorn
from fastapi import FastAPI, Request, Response

from conftest import DEMO, _free_port
from ibvap.api.db import SYSTEM, make_engine, transaction
from ibvap.worker.worker import Worker, WorkerConfig, backoff_seconds

pytestmark = pytest.mark.asyncio(loop_scope="session")


@pytest.fixture(scope="module")
def receiver():
    """A real webhook endpoint: /ok returns 204, /broken returns 500."""
    got: list[dict] = []
    app = FastAPI()

    @app.post("/ok")
    async def ok(request: Request):
        got.append({"headers": dict(request.headers), "body": await request.body()})
        return Response(status_code=204)

    @app.post("/broken")
    async def broken():
        return Response(status_code=500)

    port = _free_port()
    srv = uvicorn.Server(uvicorn.Config(app, port=port, log_level="warning"))
    threading.Thread(target=srv.run, daemon=True).start()
    while not srv.started:
        time.sleep(0.05)
    yield {"base": f"http://127.0.0.1:{port}", "got": got}
    srv.should_exit = True


@pytest.fixture
async def worker(pg, server):
    engine = make_engine(pg["api"], pool_size=2)
    owner = make_engine(pg["owner"], pool_size=1)
    w = Worker(engine, server["app"].state.store, WorkerConfig(edge_offline_seconds=60), owner_engine=owner)
    yield w
    await w.http.aclose()
    await engine.dispose()
    await owner.dispose()


async def _delivery(w: Worker, target: str, max_attempts: int = 8) -> str:
    async with transaction(w.engine, SYSTEM) as db:
        d = await db.one("insert into ibvap.alert_deliveries (alert_id, channel, recipient, idempotency_key, next_attempt_at) "
                         "values (:a, 'WEBHOOK', :r, :k, now()) returning id", a=DEMO["alertA1"], r=target, k=f"test:{uuid.uuid4()}")
        await db.exec("insert into ibvap.outbox (kind, payload, dedupe_key, max_attempts) values ('delivery.webhook', "
                      "jsonb_build_object('deliveryId', cast(:d as text)), :k, :m)", d=str(d["id"]), k=f"webhook:{d['id']}", m=max_attempts)
    return str(d["id"])


async def _status(w: Worker, delivery_id: str) -> dict:
    async with transaction(w.engine, SYSTEM) as db:
        return await db.one("select status, attempts, last_error, delivered_at from ibvap.alert_deliveries where id = :id", id=delivery_id)


async def test_webhook_confirmed_by_2xx_is_delivered_and_signed(worker, receiver, monkeypatch):
    monkeypatch.setenv("IBVAP_WEBHOOK_OPS_HOOK_URL", receiver["base"] + "/ok")
    monkeypatch.setenv("IBVAP_WEBHOOK_OPS_HOOK_SECRET", "s3cret-for-test")
    did = await _delivery(worker, "ops-hook")
    await worker.run_outbox()
    st = await _status(worker, did)
    assert st["status"] == "DELIVERED" and st["delivered_at"] is not None
    call = [g for g in receiver["got"] if g["headers"]["x-ibvap-delivery"] == did][0]
    expected = hmac.new(b"s3cret-for-test", call["headers"]["x-ibvap-timestamp"].encode() + b"." + call["body"], hashlib.sha256).hexdigest()
    assert call["headers"]["x-ibvap-signature"] == "sha256=" + expected
    assert json.loads(call["body"])["alert"]["id"] == DEMO["alertA1"]
    await worker.run_outbox()  # completed jobs never resend
    assert len([g for g in receiver["got"] if g["headers"]["x-ibvap-delivery"] == did]) == 1


async def test_failed_endpoint_is_retried_then_failed_never_delivered(worker, receiver, monkeypatch):
    monkeypatch.setenv("IBVAP_WEBHOOK_FLAKY_URL", receiver["base"] + "/broken")
    did = await _delivery(worker, "flaky", max_attempts=2)
    await worker.run_outbox()
    st = await _status(worker, did)
    assert st["status"] == "QUEUED" and st["last_error"] == "HTTP 500"
    async with transaction(worker.engine, SYSTEM) as db:  # fast-forward the backoff
        await db.exec("update ibvap.outbox set run_after = now() where payload ->> 'deliveryId' = :d", d=did)
    await worker.run_outbox()
    st = await _status(worker, did)
    assert st["status"] == "FAILED" and st["delivered_at"] is None and st["attempts"] == 2


async def test_unreachable_and_unconfigured_targets_fail_honestly(worker, monkeypatch):
    monkeypatch.setenv("IBVAP_WEBHOOK_DOWN_URL", f"http://127.0.0.1:{_free_port()}/nothing")
    down = await _delivery(worker, "down", max_attempts=1)
    missing = await _delivery(worker, "no-such-target")
    await worker.run_outbox()
    d, m = await _status(worker, down), await _status(worker, missing)
    assert d["status"] == "FAILED" and "ConnectError" in d["last_error"]
    assert m["status"] == "FAILED" and "not configured" in m["last_error"]


def test_backoff_is_bounded():
    assert [backoff_seconds(n) for n in (1, 2, 3)] == [15, 30, 60] and backoff_seconds(30) == 3600


async def test_missed_heartbeats_mark_node_and_cameras_offline(worker, as_role):
    async with transaction(worker.engine, SYSTEM) as db:
        await db.exec("update ibvap.edge_nodes set status = 'ONLINE', last_heartbeat_at = now() - interval '5 minutes' where id = :n",
                      n=DEMO["edgeNode"])
    assert await worker.mark_offline() >= 1
    cam = (await as_role("operator").get(f"/v1/cameras/{DEMO['edgeCam']}")).json()
    assert cam["status"] == "OFFLINE"
    assert await worker.mark_offline() == 0  # idempotent


async def _evidence(w: Worker, store, days_old: int) -> tuple[str, str]:
    key = f"A-04/CAM-50/test/{uuid.uuid4()}.jpg"
    data = b"\xff\xd8old-evidence"
    store.write(key, data)
    async with transaction(w.engine, SYSTEM) as db:
        row = await db.one("""insert into ibvap.evidence (source, site_id, camera_id, kind, storage_bucket, storage_key, sha256, bytes,
                mime_type, captured_at, uploaded_at, verification_status, verified_at)
              values ('EDGE', :s, :c, 'SNAPSHOT', 'ibvap-evidence', :k, :h, :n, 'image/jpeg', :at, :at, 'VERIFIED', :at)
              returning id, code""", s=DEMO["siteA04"], c=DEMO["edgeCam"], k=key, h=hashlib.sha256(data).hexdigest(), n=len(data),
                           at=datetime.now(timezone.utc) - timedelta(days=days_old))
    return str(row["id"]), row["code"], key


async def test_retention_respects_approval_and_legal_holds(worker, server, as_role):
    store = server["app"].state.store
    old_id, old_code, old_key = await _evidence(worker, store, 45)
    held_id, held_code, held_key = await _evidence(worker, store, 45)
    fresh_id, _, fresh_key = await _evidence(worker, store, 1)
    cmd = as_role("commander")
    assert (await cmd.post(f"/v1/evidence/{held_code}/legal-holds", json={"reason": "Inquiry", "authorityRef": "R-1"})).status_code == 201

    r = await worker.retention()
    assert r["purged"] == 0 and r["skippedProvisional"] >= 1, "PROVISIONAL policies are not enforced by default"

    async with transaction(worker.engine, SYSTEM) as db:
        await db.exec("update ibvap.retention_policies set approval_status = 'APPROVED', approved_by = 'test authority', "
                      "approval_reference = 'TEST-1', approved_at = now() where data_class = 'EVIDENCE_SNAPSHOT_UNLINKED'")
    try:
        r = await worker.retention()
        assert r["purged"] >= 1 and r["errors"] == 0
        assert store.read(old_key) is None and store.read(held_key) is not None and store.read(fresh_key) is not None
        an = as_role("analyst")
        purged = (await an.get(f"/v1/evidence/{old_code}")).json()
        assert purged["purged"] is True and purged["sha256"], "hash and record outlive the media"
        assert "RETENTION_DELETED" in [c["action"] for c in (await cmd.get(f"/v1/evidence/{old_code}/custody")).json()]
        assert (await an.post(f"/v1/evidence/{old_code}/download-url")).status_code == 410
        assert (await an.get(f"/v1/evidence/{held_code}")).json()["purged"] is False
    finally:
        async with transaction(worker.engine, SYSTEM) as db:
            await db.exec("update ibvap.retention_policies set approval_status = 'PROVISIONAL', approved_by = null, "
                          "approval_reference = null, approved_at = null where data_class = 'EVIDENCE_SNAPSHOT_UNLINKED'")


async def test_partitions_and_heartbeat(worker, pg, as_role):
    r = await worker.ensure_partitions(months=2)
    assert r["ok"] == 6 and r["conflicts"] == []
    assert (await worker.ensure_partitions(months=2))["ok"] == 6  # idempotent
    import asyncpg
    conn = await asyncpg.connect(pg["owner"])
    n = await conn.fetchval("select count(*) from pg_inherits i join pg_class c on c.oid = i.inhrelid where c.relname like 'track_observations_y%'")
    await conn.close()
    assert n >= 2
    await worker.heartbeat()
    h = (await as_role("admin").get("/v1/system/health")).json()
    assert h["worker"]["status"] == "OK", h["worker"]
