"""Integration tests of the edge service with the API and real streams.

Covers:
  1. Offline event buffering in SQLite and recovery after network restoration (original timestamps preserved).
  2. Duplicate prevention on network retry/replay (server dedupes, client removes from outbox, no duplicate alerts).
  3. Reconnecting to a real ffmpeg stream (stream drop -> OFFLINE -> restart stream -> RECONNECT -> ONLINE).
  4. Evidence snapshot & clip upload end-to-end with cryptographic verification and custody trail.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import socket
import subprocess
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

import httpx
import numpy as np
import pytest

from conftest import DEMO, EDGE_FP, GATEWAY_TOKEN, sha256
from ibvap.edge.cameras import SecretStore, StreamSource
from ibvap.edge.capture import Capture
from ibvap.edge.detector import NullDetector
from ibvap.edge.evidence import default_dir, snapshot
from ibvap.edge.outbox import Outbox
from ibvap.edge.service import EdgeService
from ibvap.edge.uplink import Uplink

pytestmark = pytest.mark.asyncio(loop_scope="session")


def _now(offset_s: float = 0.0) -> str:
    t = datetime.now(timezone.utc).timestamp() + offset_s
    return datetime.fromtimestamp(t, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


async def test_edge_offline_buffering_and_recovery(server, as_role, tmp_path):
    """Events generated while offline accumulate in SQLite and upload in order with original timestamps once reconnected."""
    db_file = tmp_path / "offline_outbox.db"
    outbox = Outbox(db_file)

    # 1. Edge configured with an unreachable base URL (offline)
    fake_uplink = Uplink(
        "http://127.0.0.1:1",
        DEMO["edgeNode"],
        outbox,
        extra_headers={"x-edge-gateway-token": GATEWAY_TOKEN, "x-client-cert-sha256": EDGE_FP},
        timeout=1.0,
    )

    t_occurred = _now(-120)
    e_health = {
        "eventId": str(uuid.uuid4()),
        "kind": "camera.health",
        "cameraId": DEMO["edgeCam"],
        "occurredAt": t_occurred,
        "status": "ONLINE",
        "observedFps": 25.0,
    }
    e_track = {
        "eventId": str(uuid.uuid4()),
        "kind": "track.upsert",
        "cameraId": DEMO["edgeCam"],
        "occurredAt": _now(-115),
        "track": {
            "edgeTrackId": "P-101",
            "objectClass": "person",
            "status": "ACTIVE",
            "firstSeenAt": t_occurred,
            "lastSeenAt": _now(-115),
            "maxConfidence": 0.92,
            "riskLevel": "HIGH",
            "model": {"name": "yolox-nano", "version": "test"},
        },
        "observation": {
            "observedAt": _now(-115),
            "bbox": {"x": 0.7, "y": 0.3, "w": 0.15, "h": 0.35},
            "confidence": 0.92,
        },
    }
    e_alert = {
        "eventId": str(uuid.uuid4()),
        "kind": "alert.raise",
        "cameraId": DEMO["edgeCam"],
        "occurredAt": _now(-110),
        "rule": "RESTRICTED_ZONE",
        "severity": "HIGH",
        "title": "OFFLINE BUFFERED INTRUSION",
        "confidence": 0.92,
        "edgeTrackId": "P-101",
        "trackFirstSeenAt": t_occurred,
        "reasons": ["Detected while edge node had no network uplink"],
    }

    outbox.put(e_health)
    outbox.put(e_track)
    outbox.put(e_alert)
    assert outbox.depth() == 3

    # Flush while offline: fails safely, events deferred in outbox
    res = fake_uplink.flush()
    assert res["applied"] == 0
    assert outbox.depth() == 3
    fake_uplink.close()

    # Reset any defer delays for immediate upload
    with outbox.lock:
        outbox.db.execute("update events set next_attempt = 0")

    # 2. Connection restored to real API
    live_uplink = Uplink(
        server["base"],
        DEMO["edgeNode"],
        outbox,
        extra_headers={"x-edge-gateway-token": GATEWAY_TOKEN, "x-client-cert-sha256": EDGE_FP},
        timeout=10.0,
    )

    flush_res = live_uplink.flush()
    assert flush_res["applied"] == 3
    assert outbox.depth() == 0
    live_uplink.close()

    # 3. Verify on API that the alert and its timestamps were preserved
    op = as_role("operator")
    alerts = (await op.get("/v1/alerts", params={"cameraId": DEMO["edgeCam"]})).json()["items"]
    matched = [a for a in alerts if a["trackEdgeId"] == "P-101"]
    assert len(matched) == 1
    assert matched[0]["title"] == "OFFLINE BUFFERED INTRUSION"
    # Preserved original edge occurredAt timestamp (within seconds of t_occurred)
    assert matched[0]["occurredAt"].startswith(t_occurred[:16])


async def test_edge_duplicate_prevention_on_retry(server, as_role, tmp_path):
    """Replaying an event batch or duplicate eventIds is detected by the server and cleanly acked by the outbox."""
    db_file = tmp_path / "dedupe_outbox.db"
    outbox = Outbox(db_file)
    uplink = Uplink(
        server["base"],
        DEMO["edgeNode"],
        outbox,
        extra_headers={"x-edge-gateway-token": GATEWAY_TOKEN, "x-client-cert-sha256": EDGE_FP},
    )

    eid = str(uuid.uuid4())
    event = {
        "eventId": eid,
        "kind": "alert.raise",
        "cameraId": DEMO["edgeCam"],
        "occurredAt": _now(),
        "rule": "RESTRICTED_ZONE",
        "severity": "CRITICAL",
        "title": "DEDUPE TEST ALERT",
        "confidence": 0.89,
        "reasons": ["Testing deduplication"],
    }

    outbox.put(event)
    assert outbox.depth() == 1

    # First send: applied
    res1 = uplink.flush()
    assert res1["applied"] == 1
    assert outbox.depth() == 0

    # Simulate network retry / duplicate send: re-insert the identical eventId
    outbox.put(event)
    assert outbox.depth() == 1

    # Second send: server detects duplicate
    res2 = uplink.flush()
    assert res2["duplicate"] == 1
    assert outbox.depth() == 0  # Cleanly acknowledged and removed from outbox
    assert len(outbox.dead_letters()) == 0  # Duplicates are not errors, not dead-lettered

    # Server alert list still contains exactly one instance
    op = as_role("operator")
    alerts = (await op.get("/v1/alerts", params={"cameraId": DEMO["edgeCam"]})).json()["items"]
    matches = [a for a in alerts if a.get("title") == "DEDUPE TEST ALERT"]
    assert len(matches) == 1

    uplink.close()


async def test_edge_reconnect_to_real_ffmpeg_stream(tmp_path):
    """Capture connects to a real ffmpeg stream, detects disconnection, and reconnects cleanly."""
    port = _free_port()
    stream_url = f"http://127.0.0.1:{port}/feed"

    def start_ffmpeg():
        return subprocess.Popen([
            "/opt/homebrew/bin/ffmpeg", "-loglevel", "error", "-re",
            "-f", "lavfi", "-i", "testsrc=size=320x240:rate=20",
            "-c:v", "mjpeg", "-f", "mjpeg", "-listen", "1", stream_url
        ])

    proc1 = start_ffmpeg()
    time.sleep(1.0)

    health_records: list[tuple[str, str | None]] = []

    def on_health(status: str, reason: str | None, fps: float | None):
        health_records.append((status, reason))

    source = StreamSource("test-cam-id", "CAM-FFMPEG", stream_url, "HTTP")
    cap = Capture(source, on_health, nominal_fps=20.0, open_timeout_ms=1000, read_timeout_ms=1000, max_backoff=0.5)
    cap.start()

    # Wait for Capture to open stream, read frames and report ONLINE
    frame1 = None
    for _ in range(60):
        frame1 = cap.next_frame(0, timeout=0.2)
        if frame1 is not None and cap.status == "ONLINE":
            break
        time.sleep(0.1)

    assert frame1 is not None, "Failed to capture initial frames from ffmpeg"
    assert cap.status == "ONLINE"
    initial_idx = frame1.index

    # Stop ffmpeg to simulate stream loss
    proc1.kill()
    proc1.wait(timeout=5)

    # Wait for Capture to notice broken stream and transition to OFFLINE
    offline_seen = False
    for _ in range(60):
        if cap.status == "OFFLINE":
            offline_seen = True
            break
        time.sleep(0.1)
    assert offline_seen, f"Capture did not transition to OFFLINE after stream stopped (current: {cap.status})"

    time.sleep(1.2)  # Allow socket to be completely freed

    # Restart ffmpeg on the same port
    proc2 = start_ffmpeg()
    time.sleep(1.0)

    # Operator or auto-reconnect requests reconnect
    cap.request_reconnect()

    # Capture should reconnect and resume reading new frames
    reconnected = False
    for _ in range(80):
        f = cap.next_frame(initial_idx, timeout=0.2)
        if f is not None and f.index > initial_idx and cap.status == "ONLINE":
            reconnected = True
            break
        time.sleep(0.1)

    assert reconnected, f"Capture failed to recover after reconnect (status: {cap.status})"

    cap.stop()
    proc2.kill()
    proc2.wait(timeout=5)


async def test_edge_evidence_upload_and_custody_end_to_end(server, as_role, tmp_path):
    """End-to-end evidence workflow: Edge captures and hashes frame, uploads via presigned URL, server verifies SHA-256."""
    db_file = tmp_path / "evidence_outbox.db"
    outbox = Outbox(db_file)
    uplink = Uplink(
        server["base"],
        DEMO["edgeNode"],
        outbox,
        extra_headers={"x-edge-gateway-token": GATEWAY_TOKEN, "x-client-cert-sha256": EDGE_FP},
    )

    secrets = SecretStore(None, env={})
    svc = EdgeService(uplink, outbox, secrets, NullDetector, tmp_path, clips=False)

    # 1. Raise an edge alert first so the evidence can link to it
    alert_event_id = str(uuid.uuid4())
    alert_event = {
        "eventId": alert_event_id,
        "kind": "alert.raise",
        "cameraId": DEMO["edgeCam"],
        "occurredAt": _now(),
        "rule": "RESTRICTED_ZONE",
        "severity": "CRITICAL",
        "title": "EVIDENCE SOURCE ALERT",
        "confidence": 0.95,
        "edgeTrackId": "P-501",
        "reasons": ["Person crossing perimeter"],
    }
    outbox.put(alert_event)
    uplink.flush()

    # 2. Capture a synthetic 640x480 frame
    frame = np.full((480, 640, 3), 120, dtype=np.uint8)
    frame[100:200, 100:200] = [0, 0, 255]  # Red square
    t_cap = time.time()

    # Simulate camera runner triggering evidence capture
    from ibvap.edge.service import CameraRunner
    from ibvap.edge.capture import Frame
    from ibvap.edge.evidence import ClipBuffer

    fake_cam = {"cameraId": DEMO["edgeCam"], "code": "CAM-50"}
    runner = CameraRunner(camera=fake_cam, capture=None, pipeline=None, clips=ClipBuffer())

    svc._evidence(runner, frame, t_cap, alert_event)

    pending = outbox.pending_uploads()
    assert len(pending) == 1
    meta = pending[0]["meta"]
    assert meta["alertEventId"] == alert_event_id
    assert meta["kind"] == "SNAPSHOT"
    assert meta["mimeType"] == "image/jpeg"
    assert meta["trackEdgeId"] == "P-501"
    file_bytes = Path(pending[0]["path"]).read_bytes()
    assert meta["sha256"] == hashlib.sha256(file_bytes).hexdigest()

    # 3. Uplink processes pending uploads
    uploaded_count = uplink.upload_pending()
    assert uploaded_count == 1
    assert len(outbox.pending_uploads()) == 0

    # 4. Check on API side as analyst
    an = as_role("analyst")
    evidence_list = (await an.get("/v1/evidence", params={"cameraId": DEMO["edgeCam"]})).json()["items"]
    ev_item = next(e for e in evidence_list if e.get("sha256") == meta["sha256"])
    assert ev_item["verificationStatus"] == "VERIFIED"
    assert ev_item["source"] == "EDGE"

    # Download URL verification
    dl_url = (await an.post(f"/v1/evidence/{ev_item['code']}/download-url")).json()["url"]
    async with httpx.AsyncClient() as h:
        dl_resp = await h.get(dl_url)
    assert dl_resp.status_code == 200
    assert hashlib.sha256(dl_resp.content).hexdigest() == meta["sha256"]

    # Custody trail verification
    custody = (await an.get(f"/v1/evidence/{ev_item['code']}/custody")).json()
    actions = [c["action"] for c in custody]
    assert "CAPTURED" in actions
    assert "UPLOADED" in actions
    assert "VERIFIED" in actions
    assert "DOWNLOAD_URL_ISSUED" in actions

    uplink.close()
