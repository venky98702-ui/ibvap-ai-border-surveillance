"""Concurrency on a real server (PGlite could not test this) and the SSE stream."""
from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from conftest import DEMO, etag, new_key

pytestmark = pytest.mark.asyncio(loop_scope="session")


async def test_concurrent_acknowledgements_exactly_one_wins(as_role):
    clients = [as_role("operator") for _ in range(8)]
    created = await clients[0].post("/v1/alerts", headers={"idempotency-key": new_key()},
                                    json={"siteId": DEMO["siteA04"], "severity": "HIGH", "title": "race"})
    url = f"/v1/alerts/{created.json()['id']}/acknowledge"
    v = etag(created)
    results = await asyncio.gather(*(c.post(url, headers={"if-match": v}) for c in clients))
    codes = sorted(r.status_code for r in results)
    assert codes.count(200) == 1 and all(c in (200, 409, 412) for c in codes), codes
    hist = (await clients[0].get(f"/v1/alerts/{created.json()['id']}/history")).json()
    assert [h["toStatus"] for h in hist] == ["ACTIVE", "ACKNOWLEDGED"]


async def test_concurrent_incidents_get_unique_codes(as_role):
    clients = [as_role("operator") for _ in range(10)]
    body = {"siteId": DEMO["siteA04"], "riskLevel": "LOW", "riskScore": 10, "threatType": "Concurrency"}
    rs = await asyncio.gather(*(c.post("/v1/incidents", json=body, headers={"idempotency-key": new_key()}) for c in clients))
    assert all(r.status_code == 201 for r in rs), [r.text for r in rs if r.status_code != 201]
    codes = [r.json()["code"] for r in rs]
    assert len(set(codes)) == 10


async def test_same_idempotency_key_concurrently_creates_one_alert(as_role):
    clients = [as_role("operator") for _ in range(6)]
    key = new_key()
    body = {"siteId": DEMO["siteA04"], "severity": "LOW", "title": "double-click"}
    rs = await asyncio.gather(*(c.post("/v1/alerts", json=body, headers={"idempotency-key": key}) for c in clients))
    ok = [r for r in rs if r.status_code in (200, 201)]
    assert ok and len({r.json()["id"] for r in ok}) == 1
    assert all(r.status_code in (200, 201, 409) for r in rs), [r.status_code for r in rs]


async def test_unconfirmed_console_write_is_not_reported_delivered(server, token, as_role):
    """A console that drops before the server confirms the write keeps the delivery QUEUED, and gets it on reconnect."""
    op = as_role("operator")
    a = (await op.post("/v1/alerts", headers={"idempotency-key": new_key()},
                       json={"siteId": DEMO["siteA04"], "severity": "HIGH", "title": "redeliver"})).json()
    body = {"alertId": a["id"], "idempotencyKey": a["id"], "severity": a["severity"], "title": a["title"],
            "description": a["description"], "cameraId": "N/A", "occurredAt": a["occurredAt"]}
    assert (await op.post(f"/v1/alerts/{a['id']}/broadcasts", json=body, headers={"idempotency-key": a["id"]})).status_code == 201
    analyst = (await as_role("analyst").get("/v1/me")).json()["id"]
    status = lambda ds: [d["status"] for d in ds if d["recipient"] == analyst][0]
    assert status((await op.get(f"/v1/alerts/{a['id']}/broadcasts")).json()) == "QUEUED"
    frames = await _read_events(server, token("demo-analyst"),
                                lambda fs: any(f["event"] == "alert.broadcast" and f["alert"]["id"] == a["id"] for f in fs), linger=1.0)
    assert frames
    await asyncio.sleep(0.3)
    assert status((await op.get(f"/v1/alerts/{a['id']}/broadcasts")).json()) == "DELIVERED"


async def test_audit_chain_survives_concurrent_writes(as_role):
    admin = as_role("admin")
    v = (await admin.post("/v1/audit/verify")).json()
    assert v["ok"] is True, v


async def _read_events(server, tok, want, timeout=10.0, linger=0.0):
    """Collect SSE frames until `want(frames)` is true."""
    frames = []
    async with httpx.AsyncClient(base_url=server["base"], timeout=None) as h:
        async with h.stream("GET", "/v1/events/stream", headers={"authorization": f"Bearer {tok}"}) as r:
            assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")

            it = r.aiter_text()

            async def pump():
                buf = ""
                async for chunk in it:
                    buf += chunk
                    while "\n\n" in buf:
                        block, buf = buf.split("\n\n", 1)
                        data = [l[6:] for l in block.splitlines() if l.startswith("data: ")]
                        if data:
                            frames.append(json.loads("".join(data)))
                            if want(frames):
                                return
            await asyncio.wait_for(pump(), timeout)
            if linger:  # stay connected like a real console so the server can confirm the write
                async def drain():
                    async for _ in it:
                        pass
                try:
                    await asyncio.wait_for(drain(), linger)
                except asyncio.TimeoutError:
                    pass
    return frames


async def test_sse_streams_updates_and_confirms_console_delivery(server, token, as_role):
    op = as_role("operator")
    created = await op.post("/v1/alerts", headers={"idempotency-key": new_key()},
                            json={"siteId": DEMO["siteA04"], "severity": "CRITICAL", "title": "SSE broadcast"})
    aid = created.json()["id"]
    a = created.json()

    def got_broadcast(fs):
        return any(f["event"] == "alert.broadcast" and f["alert"]["id"] == aid and f["deliveryId"] for f in fs)

    listener = asyncio.create_task(_read_events(server, token("demo-commander"), got_broadcast, linger=1.0))
    await asyncio.sleep(0.8)
    body = {"alertId": aid, "idempotencyKey": aid, "severity": a["severity"], "title": a["title"],
            "description": a["description"], "cameraId": "N/A", "occurredAt": a["occurredAt"]}
    r = await op.post(f"/v1/alerts/{aid}/broadcasts", json=body, headers={"idempotency-key": aid})
    assert r.status_code == 201
    frames = await listener
    assert got_broadcast(frames)
    await asyncio.sleep(0.3)
    deliveries = (await op.get(f"/v1/alerts/{aid}/broadcasts")).json()
    commander = (await as_role("commander").get("/v1/me")).json()["id"]
    mine = [d for d in deliveries if d["recipient"] == commander]
    assert mine and mine[0]["status"] == "DELIVERED", deliveries
    others = [d for d in deliveries if d["recipient"] != commander]
    assert all(d["status"] != "DELIVERED" for d in others), "only connected consoles are confirmed"


async def test_sse_hides_other_sites(server, token, as_role):
    """An operator scoped to A-04 must not receive events for F-00."""
    cmd = as_role("commander")
    seen = []

    def stop(fs):
        seen[:] = fs
        return any((f.get("alert") or {}).get("title") == "marker-a04" for f in fs)

    listener = asyncio.create_task(_read_events(server, token("demo-operator"), stop))
    await asyncio.sleep(0.8)
    await cmd.post("/v1/alerts", headers={"idempotency-key": new_key()},
                   json={"siteId": DEMO["siteF00"], "severity": "HIGH", "title": "secret-f00"})
    await cmd.post("/v1/alerts", headers={"idempotency-key": new_key()},
                   json={"siteId": DEMO["siteA04"], "severity": "LOW", "title": "marker-a04"})
    frames = await listener
    assert "secret-f00" not in json.dumps(frames)
