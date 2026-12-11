"""API tests against real PostgreSQL 16 + uvicorn. Every response is validated against the contract."""
from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from conftest import DEMO, EDGE_FP, GATEWAY_TOKEN, ContractClient, etag, new_key, sha256

pytestmark = pytest.mark.asyncio(loop_scope="session")


# ---------------------------------------------------------------- authentication
async def test_requires_a_valid_token(server, spec, token):
    anon = ContractClient(server["base"], spec)
    assert (await anon.get("/v1/me")).status_code == 401
    bad_aud = ContractClient(server["base"], spec, token("demo-operator", aud="someone-else"))
    assert (await bad_aud.get("/v1/me")).status_code == 401
    expired = ContractClient(server["base"], spec, token("demo-operator", exp=int(time.time()) - 3600))
    assert (await expired.get("/v1/me")).status_code == 401
    wrong_iss = ContractClient(server["base"], spec, token("demo-operator", iss="https://evil.example/realms/x"))
    assert (await wrong_iss.get("/v1/me")).status_code == 401
    forged = ContractClient(server["base"], spec, token("demo-operator")[:-4] + "AAAA")
    assert (await forged.get("/v1/me")).status_code == 401
    for c in (anon, bad_aud, expired, wrong_iss, forged):
        await c.close()


async def test_roles_come_from_the_database_not_the_token(as_role):
    op = as_role("operator", realm_access={"roles": ["ADMIN"]}, roles=["ADMIN"], permissions=["audit.read"])
    me = (await op.get("/v1/me")).json()
    assert me["roles"] == ["OPERATOR"]
    assert "audit.read" not in me["permissions"]
    assert (await op.get("/v1/audit")).status_code == 403


async def test_unknown_identity_is_provisioned_without_roles(as_role):
    newbie = as_role(subject="brand-new-person")
    me = (await newbie.get("/v1/me")).json()
    assert me["roles"] == [] and me["permissions"] == []
    assert (await newbie.get("/v1/alerts")).status_code == 403


# ---------------------------------------------------------------- authorisation & site scope
async def test_site_scoping(as_role):
    op, an = as_role("operator"), as_role("analyst")
    codes = [c["code"] for c in (await op.get("/v1/cameras")).json()["items"]]
    assert "CAM-06" not in codes and "CAM-01" in codes
    assert len((await an.get("/v1/cameras")).json()["items"]) == 7
    assert (await op.get(f"/v1/cameras/{DEMO['cam06']}")).status_code == 404  # existence not revealed


async def test_admin_operations_are_not_exposed_to_operators(as_role):
    op = as_role("operator")
    assert (await op.get("/v1/admin/users")).status_code == 403
    assert (await op.post("/v1/audit/verify")).status_code == 403
    r = await op.patch("/v1/admin/retention-policies/ALERT", json={"retainDays": 1}, headers={"if-match": '"1"'})
    assert r.status_code == 403


# ---------------------------------------------------------------- alerts
async def test_alert_workflow_with_optimistic_concurrency(as_role):
    op, an = as_role("operator"), as_role("analyst")
    url = f"/v1/alerts/{DEMO['alertA2']}"
    r = await op.get(url)
    v = etag(r)
    assert (await op.post(url + "/acknowledge")).status_code == 428                      # If-Match required
    assert (await an.post(url + "/acknowledge", headers={"if-match": v})).status_code == 403
    r = await op.post(url + "/acknowledge", headers={"if-match": v}, json={"note": "seen"})
    assert r.status_code == 200 and r.json()["status"] == "ACKNOWLEDGED"
    assert (await op.post(url + "/acknowledge", headers={"if-match": v})).status_code == 412  # stale
    v2 = etag(r)
    r = await op.post(url + "/investigate", headers={"if-match": v2})
    assert r.json()["status"] == "INVESTIGATING"
    r = await op.post(url + "/resolve", headers={"if-match": etag(r)})
    bad = await op.post(url + "/acknowledge", headers={"if-match": etag(r)})
    assert bad.status_code == 409 and bad.json()["code"] == "IB001"                     # illegal move
    hist = (await op.get(url + "/history")).json()
    assert [h["toStatus"] for h in hist] == ["ACTIVE", "ACKNOWLEDGED", "INVESTIGATING", "RESOLVED"]
    assert hist[1]["note"] == "seen" and hist[1]["actorId"] == DEMO["operator"]


async def test_escalation_is_recorded(as_role):
    op = as_role("operator")
    url = f"/v1/alerts/{DEMO['alertA4']}"
    r = await op.post(url + "/escalate", headers={"if-match": etag(await op.get(url))}, json={"severity": "CRITICAL", "note": "speeding"})
    assert r.json()["severity"] == "CRITICAL" and r.json()["escalationLevel"] == 1


async def test_manual_alert_idempotency(as_role):
    op = as_role("operator")
    key = new_key()
    body = {"siteId": DEMO["siteA04"], "cameraId": DEMO["cam01"], "severity": "HIGH", "title": "Fence cut reported by patrol"}
    a = await op.post("/v1/alerts", json=body, headers={"idempotency-key": key})
    b = await op.post("/v1/alerts", json=body, headers={"idempotency-key": key})
    assert a.status_code == 201 and b.status_code == 200 and a.json()["id"] == b.json()["id"]
    c = await op.post("/v1/alerts", json={**body, "title": "different"}, headers={"idempotency-key": key})
    assert c.status_code == 422
    wrong_site = await op.post("/v1/alerts", json={**body, "siteId": DEMO["siteF00"]}, headers={"idempotency-key": new_key()})
    assert wrong_site.status_code in (403, 422)


async def test_broadcast_contract_and_replay(as_role):
    op = as_role("operator")
    aid = DEMO["alertA1"]
    alert = (await op.get(f"/v1/alerts/{aid}")).json()
    body = {"alertId": aid, "idempotencyKey": aid, "severity": alert["severity"], "title": alert["title"],
            "description": alert["description"], "cameraId": "CAM-01", "occurredAt": alert["occurredAt"]}
    r = await op.post(f"/v1/alerts/{aid}/broadcasts", json=body, headers={"idempotency-key": aid})
    assert r.status_code == 201 and r.json()["recipients"] == 4   # admin, commander, operator, analyst can read A-04
    again = await op.post(f"/v1/alerts/{aid}/broadcasts", json=body, headers={"idempotency-key": aid})
    assert again.status_code == 409 and again.json()["deliveryId"] == r.json()["deliveryId"]
    deliveries = (await op.get(f"/v1/alerts/{aid}/broadcasts")).json()
    assert len(deliveries) == 4 and all(d["channel"] == "CONSOLE" for d in deliveries)
    assert (await op.post(f"/v1/alerts/{aid}/broadcasts", json=body, headers={"idempotency-key": "wrong-key-123"})).status_code == 422


# ---------------------------------------------------------------- incidents
async def test_incident_lifecycle(as_role):
    op, cmd = as_role("operator"), as_role("commander")
    r = await op.post("/v1/incidents", headers={"idempotency-key": new_key()},
                      json={"siteId": DEMO["siteA04"], "riskLevel": "HIGH", "riskScore": 70, "threatType": "Fence breach"})
    assert r.status_code == 201
    inc = r.json()
    assert inc["status"] == "NEW" and inc["code"].startswith(f"INC-{datetime.now(timezone.utc).year}-")
    url = f"/v1/incidents/{inc['code']}"
    r = await op.post(url + "/transition", headers={"if-match": etag(r)}, json={"to": "INVESTIGATING", "note": "patrol 3 en route"})
    assert r.json()["status"] == "INVESTIGATING"
    denied = await op.post(url + "/transition", headers={"if-match": etag(r)}, json={"to": "RESOLVED", "resolution": "x"})
    assert denied.status_code == 403
    no_reason = await cmd.post(url + "/transition", headers={"if-match": etag(r)}, json={"to": "RESOLVED"})
    assert no_reason.status_code == 422
    done = await cmd.post(url + "/transition", headers={"if-match": etag(r)}, json={"to": "RESOLVED", "resolution": "Detained"})
    assert done.json()["status"] == "RESOLVED" and done.json()["resolution"] == "Detained"
    note = await op.post(url + "/notes", json={"body": "Debrief filed"})
    assert note.status_code == 201 and note.json()["authorId"] == DEMO["operator"]
    assert [h["toStatus"] for h in (await op.get(url + "/history")).json()] == ["NEW", "INVESTIGATING", "RESOLVED"]


async def test_linking_an_alert_links_its_evidence(as_role):
    op = as_role("operator")
    r = await op.post("/v1/incidents", headers={"idempotency-key": new_key()},
                      json={"siteId": DEMO["siteA04"], "riskLevel": "MEDIUM", "riskScore": 40, "threatType": "Link test"})
    code = r.json()["code"]
    alert = await op.post("/v1/alerts", headers={"idempotency-key": new_key()},
                          json={"siteId": DEMO["siteA04"], "severity": "LOW", "title": "to link"})
    assert (await op.post(f"/v1/incidents/{code}/alerts", json={"alertId": alert.json()["id"]})).status_code == 204
    assert alert.json()["id"] in (await op.get(f"/v1/incidents/{code}")).json()["alertIds"]


# ---------------------------------------------------------------- zones
async def test_zone_permissions_and_versions(as_role):
    op, cmd = as_role("operator"), as_role("commander")
    body = {"name": "NEW BUFFER", "type": "WARNING", "riskWeight": 3, "polygon": [{"x": 0.1, "y": 0.1}, {"x": 0.3, "y": 0.1}, {"x": 0.3, "y": 0.4}]}
    assert (await op.post(f"/v1/cameras/{DEMO['cam01']}/zones", json=body)).status_code == 403
    z = await cmd.post(f"/v1/cameras/{DEMO['cam01']}/zones", json=body)
    assert z.status_code == 201
    upd = await cmd.patch(f"/v1/zones/{z.json()['id']}", json={"active": False}, headers={"if-match": etag(z)})
    assert upd.json()["active"] is False and upd.json()["version"] == 2
    versions = (await op.get(f"/v1/zones/{z.json()['id']}/versions")).json()
    assert [v["version"] for v in versions] == [1, 2]
    bad = await cmd.post(f"/v1/cameras/{DEMO['cam01']}/zones", json={**body, "name": "BAD", "polygon": [{"x": 2, "y": 0}] * 3})
    assert bad.status_code == 422


# ---------------------------------------------------------------- evidence
async def test_evidence_custody_and_holds(as_role):
    op, cmd, an = as_role("operator"), as_role("commander"), as_role("analyst")
    code = "EVD-2026-0003"
    assert (await op.get(f"/v1/evidence/{code}")).json()["uploadedAt"] is None
    assert (await op.post(f"/v1/evidence/{code}/download-url")).status_code == 403   # operators cannot download
    assert (await an.post(f"/v1/evidence/{code}/download-url")).status_code == 409   # demo: no media exists
    custody = [c["action"] for c in (await cmd.get(f"/v1/evidence/{code}/custody")).json()]
    assert "VIEWED" in custody
    hold = await cmd.post(f"/v1/evidence/{code}/legal-holds", json={"reason": "Court order", "authorityRef": "CASE-77"})
    assert hold.status_code == 201
    assert (await cmd.get(f"/v1/evidence/{code}")).json()["underLegalHold"] is True
    rel = await cmd.post(f"/v1/legal-holds/{hold.json()['id']}/release", json={"releaseReason": "Case closed"},
                         headers={"if-match": f'"{hold.json()["version"]}"'})
    assert rel.status_code == 200 and rel.json()["releasedAt"]


# ---------------------------------------------------------------- analytics / system / admin
async def test_analytics_from_persisted_data(as_role):
    an, admin = as_role("analyst"), as_role("admin")
    now = datetime.now(timezone.utc)
    q = {"from": (now - timedelta(days=2)).isoformat(), "to": (now + timedelta(minutes=1)).isoformat()}
    s = (await an.get("/v1/analytics/summary", params=q)).json()
    assert s["includesDemoData"] is True and s["detections"] >= 5
    ts = (await an.get("/v1/analytics/timeseries", params={**q, "bucket": "hour", "metric": "zone_violations"})).json()
    assert ts[0]["value"] is None, "buckets before any data are unavailable, not zero"
    assert any(b["value"] for b in ts)
    up = {c["code"]: c for c in (await an.get("/v1/analytics/cameras", params=q)).json()}
    assert up["CAM-01"]["uptime"] is not None and up["CAM-50"]["uptime"] is None, "no health data = unknown"
    assert (await an.get("/v1/analytics/operators", params=q)).status_code == 403
    assert (await admin.get("/v1/analytics/operators", params=q)).status_code == 200
    assert (await an.get("/v1/analytics/incidents", params=q)).status_code == 200
    assert (await an.get("/v1/analytics/zones", params=q)).status_code == 200


async def test_system_health_and_audit(as_role):
    admin = as_role("admin")
    h = (await admin.get("/v1/system/health")).json()
    assert h["database"]["status"] == "OK" and "objectLock=NOT available" in h["objectStorage"]["detail"]
    v = (await admin.post("/v1/audit/verify")).json()
    assert v["ok"] is True and v["rowsChecked"] > 50
    entries = (await admin.get("/v1/audit", params={"entityType": "alerts", "limit": 5})).json()
    assert entries["items"] and entries["items"][0]["rowHash"]


async def test_role_administration(as_role):
    admin = as_role("admin")
    me = (await admin.get("/v1/me")).json()
    self_edit = await admin.put(f"/v1/admin/users/{me['id']}/roles", json={"roles": ["ANALYST"]})
    assert self_edit.status_code == 403
    r = await admin.put(f"/v1/admin/users/{DEMO['analyst']}/roles", json={"roles": ["ANALYST", "OPERATOR"]})
    assert sorted(r.json()["roles"]) == ["ANALYST", "OPERATOR"]
    await admin.put(f"/v1/admin/users/{DEMO['analyst']}/roles", json={"roles": ["ANALYST"]})
    pol = {p["dataClass"]: p for p in (await admin.get("/v1/admin/retention-policies")).json()}
    assert all(p["approvalStatus"] == "PROVISIONAL" for p in pol.values())
    upd = await admin.patch("/v1/admin/retention-policies/CAMERA_HEALTH", json={"retainDays": 120},
                            headers={"if-match": f'"{pol["CAMERA_HEALTH"]["version"]}"'})
    assert upd.json()["retainDays"] == 120


async def test_settings_persist_per_operator(as_role):
    op = as_role("operator")
    assert (await op.put("/v1/me/settings", json={"alertSound": False, "aiOverlays": True})).status_code == 200
    assert (await op.get("/v1/me/settings")).json()["settings"] == {"alertSound": False, "aiOverlays": True}
    assert (await op.put("/v1/me/settings", json={"role": "ADMIN"})).status_code == 422


async def test_stream_session_is_audited_and_honest(as_role):
    op = as_role("operator")
    demo = await op.post(f"/v1/cameras/{DEMO['cam01']}/stream-session")
    assert demo.json()["mode"] == "DEMO" and demo.json()["protocol"] == "FILE"
    assert (await op.post(f"/v1/cameras/{DEMO['cam06']}/stream-session")).status_code == 404  # not in operator's sites


# ---------------------------------------------------------------- edge
def _batch(events):
    return {"edgeNodeId": DEMO["edgeNode"], "events": events}


def _now(dt=0):
    return (datetime.now(timezone.utc) + timedelta(seconds=dt)).isoformat().replace("+00:00", "Z")


async def test_edge_requires_the_gateway(server, spec):
    no_gw = ContractClient(server["base"], spec, headers={"x-client-cert-sha256": EDGE_FP})
    assert (await no_gw.get("/v1/edge/config")).status_code == 401
    unknown = ContractClient(server["base"], spec, headers={"x-edge-gateway-token": GATEWAY_TOKEN, "x-client-cert-sha256": "b" * 64})
    assert (await unknown.get("/v1/edge/config")).status_code == 401
    await no_gw.close()
    await unknown.close()


async def test_edge_ingest_is_idempotent_and_scoped(edge_client, as_role):
    cfg = (await edge_client.get("/v1/edge/config")).json()
    assert [c["code"] for c in cfg["cameras"]] == ["CAM-50"]
    zone = cfg["cameras"][0]["zones"][0]
    first = _now(-5)
    events = [
        {"eventId": "11111111-1111-4111-8111-000000000001", "kind": "camera.health", "cameraId": DEMO["edgeCam"], "occurredAt": _now(-6),
         "status": "ONLINE", "observedFps": 24.5},
        {"eventId": "11111111-1111-4111-8111-000000000002", "kind": "track.upsert", "cameraId": DEMO["edgeCam"], "occurredAt": _now(-4),
         "track": {"edgeTrackId": "P-501", "objectClass": "person", "status": "ACTIVE", "firstSeenAt": first, "lastSeenAt": _now(-4),
                   "maxConfidence": 0.88, "riskLevel": "CRITICAL", "model": {"name": "yolox-nano", "version": "test"}},
         "observation": {"observedAt": _now(-4), "bbox": {"x": 0.7, "y": 0.2, "w": 0.1, "h": 0.3}, "confidence": 0.88, "zoneId": zone["zoneId"]}},
        {"eventId": "11111111-1111-4111-8111-000000000003", "kind": "zone.event", "cameraId": DEMO["edgeCam"], "occurredAt": _now(-4),
         "edgeTrackId": "P-501", "firstSeenAt": first, "zoneId": zone["zoneId"], "zoneVersion": zone["version"], "zoneEventKind": "RESTRICTED_VIOLATION"},
        {"eventId": "11111111-1111-4111-8111-000000000004", "kind": "alert.raise", "cameraId": DEMO["edgeCam"], "occurredAt": _now(-4),
         "rule": "RESTRICTED_ZONE", "severity": "CRITICAL", "title": "RESTRICTED ZONE INTRUSION", "confidence": 0.88,
         "edgeTrackId": "P-501", "trackFirstSeenAt": first, "zoneId": zone["zoneId"], "reasons": ["Person in restricted zone"]},
        {"eventId": "11111111-1111-4111-8111-000000000005", "kind": "camera.health", "cameraId": DEMO["cam01"], "occurredAt": _now(),
         "status": "OFFLINE"},
    ]
    r = (await edge_client.post("/v1/edge/events", json=_batch(events))).json()["results"]
    assert [x["outcome"] for x in r] == ["applied"] * 4 + ["rejected"], r
    replay = (await edge_client.post("/v1/edge/events", json=_batch(events[:4]))).json()["results"]
    assert [x["outcome"] for x in replay] == ["duplicate"] * 4
    op = as_role("operator")
    alerts = (await op.get("/v1/alerts", params={"cameraId": DEMO["edgeCam"]})).json()["items"]
    assert len(alerts) == 1 and alerts[0]["source"] == "EDGE" and alerts[0]["trackEdgeId"] == "P-501"
    cam = (await op.get(f"/v1/cameras/{DEMO['edgeCam']}")).json()
    assert cam["status"] == "ONLINE"
    assert (await edge_client.post("/v1/edge/heartbeat", json={"sentAt": _now(), "softwareVersion": "test", "outboxDepth": 0})).status_code == 204


async def test_edge_evidence_upload_is_verified(edge_client, as_role):
    data = b"\xff\xd8\xff" + b"evidence-bytes" * 100
    body = {"eventId": "22222222-2222-4222-8222-000000000001", "cameraId": DEMO["edgeCam"], "kind": "SNAPSHOT",
            "sha256": sha256(data), "bytes": len(data), "mimeType": "image/jpeg", "capturedAt": _now(),
            "alertEventId": "11111111-1111-4111-8111-000000000004"}
    r = await edge_client.post("/v1/edge/evidence", json=body)
    assert r.status_code == 201, r.text
    up = r.json()
    async with httpx.AsyncClient() as h:
        assert (await h.put(up["uploadUrl"], content=data, headers={"content-type": "image/jpeg"})).status_code == 200
        assert (await h.put(up["uploadUrl"], content=data, headers={"content-type": "image/jpeg"})).status_code == 409  # write-once
    fin = await edge_client.post(f"/v1/edge/evidence/{up['evidenceId']}/finalize")
    assert fin.json()["verificationStatus"] == "VERIFIED"
    an = as_role("analyst")
    ev = (await an.get(f"/v1/evidence/{up['code']}")).json()
    assert ev["verificationStatus"] == "VERIFIED" and ev["source"] == "EDGE"
    url = (await an.post(f"/v1/evidence/{up['code']}/download-url")).json()["url"]
    async with httpx.AsyncClient() as h:
        got = await h.get(url)
    assert got.status_code == 200 and sha256(got.content) == body["sha256"]
    exp = await an.post(f"/v1/evidence/{up['code']}/export")
    assert exp.status_code == 201 and exp.json()["evidence"]["sha256"] == body["sha256"]
    custody = [c["action"] for c in (await an.get(f"/v1/evidence/{up['code']}/custody")).json()]
    for action in ("CAPTURED", "UPLOADED", "VERIFIED", "DOWNLOAD_URL_ISSUED", "EXPORTED"):
        assert action in custody


async def test_tampered_upload_is_detected(edge_client):
    claimed = b"original" * 50
    body = {"eventId": "22222222-2222-4222-8222-000000000002", "cameraId": DEMO["edgeCam"], "kind": "SNAPSHOT",
            "sha256": sha256(claimed), "bytes": len(claimed), "mimeType": "image/jpeg", "capturedAt": _now()}
    up = (await edge_client.post("/v1/edge/evidence", json=body)).json()
    async with httpx.AsyncClient() as h:
        await h.put(up["uploadUrl"], content=b"tampered" * 50, headers={"content-type": "image/jpeg"})
    assert (await edge_client.post(f"/v1/edge/evidence/{up['evidenceId']}/finalize")).json()["verificationStatus"] == "MISMATCH"


async def test_camera_reconnect_command_reaches_the_edge(as_role, edge_client):
    op = as_role("operator")
    r = await op.post(f"/v1/cameras/{DEMO['edgeCam']}/reconnect")
    assert r.status_code == 202
    cfg = (await edge_client.get("/v1/edge/config")).json()
    assert any(c["id"] == r.json()["commandId"] and c["kind"] == "RECONNECT" for c in cfg["commands"])
    ack = {"sentAt": _now(), "softwareVersion": "t", "outboxDepth": 0, "ackedCommands": [{"id": r.json()["commandId"], "status": "DONE"}]}
    assert (await edge_client.post("/v1/edge/heartbeat", json=ack)).status_code == 204
    assert (await op.post(f"/v1/cameras/{DEMO['cam01']}/reconnect")).status_code == 409  # demo cameras have no stream to reconnect
