"""Edge algorithms and safety rules (no network)."""
from __future__ import annotations

import itertools
import json
import os
from pathlib import Path

import jsonschema
import numpy as np
import pytest

from ibvap.edge.cameras import SecretError, SecretStore, StreamSource, build_url, redact_url, source_for
from ibvap.edge.detector import COCO_TO_CLASS, Detection, ScriptedDetector, nms, yolox_decode, yolox_postprocess
from ibvap.edge.licence import LicenceError, file_sha256, load_manifest
from ibvap.edge.outbox import Outbox
from ibvap.edge.pipeline import CameraPipeline
from ibvap.edge.tracker import ByteTracker, linear_assignment
from ibvap.edge.zones import RuleEngine, Zone, ZoneEngine, ZoneEvent, point_in_polygon

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = json.loads((ROOT / "contracts" / "edge-events.schema.json").read_text())


def validate_batch(events):
    jsonschema.Draft202012Validator(SCHEMA, format_checker=jsonschema.FormatChecker()).validate(
        {"edgeNodeId": "00000000-0000-4000-8000-0000000ed9e1", "events": events})


# ---------------------------------------------------------------- assignment & tracking
def test_hungarian_matches_brute_force():
    rng = np.random.default_rng(7)
    for _ in range(60):
        r, c = int(rng.integers(1, 6)), int(rng.integers(1, 6))
        cost = rng.random((r, c))
        matches, _, _ = linear_assignment(cost, thresh=10)
        got = sum(cost[i, j] for i, j in matches)
        k = min(r, c)
        if r <= c:
            best = min(sum(cost[i, j] for i, j in zip(range(r), cols)) for cols in itertools.permutations(range(c), k))
        else:
            best = min(sum(cost[i, j] for i, j in zip(rows, range(c))) for rows in itertools.permutations(range(r), k))
        assert len(matches) == k and abs(got - best) < 1e-9


def _box(x, y, s=40, score=0.9, cls="person"):
    return Detection(x, y, x + s, y + 2 * s, score, cls)


def test_bytetrack_keeps_identity_through_low_confidence_occlusion():
    tr = ByteTracker(min_hits=1)
    ids = []
    for f in range(30):
        score = 0.25 if 10 <= f < 14 else 0.9  # partly occluded: detector confidence drops
        active = tr.update([_box(100 + 5 * f, 200, score=score)])
        ids += [t.track_id for t in active]
    assert set(ids) == {1}, "low-score detections must extend the existing track (ByteTrack 2nd association)"


def test_bytetrack_crossing_objects_do_not_swap():
    tr = ByteTracker(min_hits=1)
    history = {}
    for f in range(40):
        a, b = _box(50 + 8 * f, 200), _box(370 - 8 * f, 206)
        for t in tr.update([a, b]):
            history.setdefault(t.track_id, []).append(t.tlbr[0])
    assert len(history) == 2
    xs = sorted(history.values(), key=lambda v: v[0])
    assert xs[0][-1] > xs[0][0] and xs[1][-1] < xs[1][0], "each id keeps its own direction of travel"


def test_tracks_never_cross_classes_and_end_after_buffer():
    tr = ByteTracker(min_hits=1, track_buffer=5)
    tr.update([_box(100, 100)])
    active = tr.update([_box(100, 100, cls="car")])
    assert all(t.cls == "car" for t in active) and active[0].track_id != 1
    for _ in range(10):
        tr.update([])
    assert not tr.tracks


def test_nms_and_yolox_postprocess():
    boxes = np.array([[0, 0, 10, 10], [1, 1, 11, 11], [50, 50, 60, 60]], dtype=np.float32)
    assert sorted(nms(boxes, np.array([0.9, 0.8, 0.7]), 0.5)) == [0, 2]
    size = (64, 64)
    n = sum((64 // s) ** 2 for s in (8, 16, 32))
    raw = np.full((1, n, 85), -10.0, dtype=np.float32)
    raw[..., 4:] = 0.0
    raw[0, 0, :4] = [0.5, 0.5, np.log(2), np.log(4)]  # cell (0,0) stride 8: centre (4,4), 16x32 px
    raw[0, 0, 4] = 0.9
    raw[0, 0, 5 + 0] = 0.95  # person
    raw[0, 1, :4] = [0.5, 0.5, 0, 0]
    raw[0, 1, 4], raw[0, 1, 5 + 62] = 0.9, 0.9  # class 62 (tv) is not an IBVAP class
    pred = yolox_decode(raw, size)[0]
    pred[:, 4:] = np.where(pred[:, 4:] == 0.0, 0.0, pred[:, 4:])
    dets = yolox_postprocess(pred, 1.0, 0.3, 0.45, (64, 64, 3))
    assert [d.cls for d in dets] == ["person"]
    d = dets[0]
    assert (round(d.x1), round(d.y1), round(d.x2), round(d.y2)) == (0, 0, 12, 20)  # clipped (-4,-12,12,20)
    assert "face" not in COCO_TO_CLASS.values()


# ---------------------------------------------------------------- zones & rules
SQUARE = [{"x": 0.5, "y": 0.0}, {"x": 1.0, "y": 0.0}, {"x": 1.0, "y": 1.0}, {"x": 0.5, "y": 1.0}]


def test_point_in_polygon():
    assert point_in_polygon(0.7, 0.5, SQUARE) and not point_in_polygon(0.3, 0.5, SQUARE)


def test_zone_hysteresis_loiter_and_restricted():
    z = Zone("z1", 2, "RESTRICTED", SQUARE, loiter_seconds=10)
    eng = ZoneEngine([z], hysteresis=3)
    kinds = []
    # jitter across the boundary: must not flap
    for t, x in enumerate([0.49, 0.51, 0.49, 0.51, 0.49]):
        kinds += [e.kind for e in eng.update(1, (x, 0.5), t)]
    assert kinds == []
    for t in range(5, 30):
        kinds += [(e.kind, e.dwell_seconds) for e in eng.update(1, (0.8, 0.5), t)]
    assert ("ENTER", None) in kinds and ("RESTRICTED_VIOLATION", None) in kinds
    assert [k for k in kinds if k[0] == "LOITER"] == [("LOITER", 10)], "loiter reported once per visit"
    out = []
    for t in range(30, 34):
        out += [(e.kind, e.dwell_seconds) for e in eng.update(1, (0.2, 0.5), t)]
    assert out == [("EXIT", 25)]


def test_rule_cooldown_and_confidence_floor():
    z = Zone("z1", 1, "RESTRICTED", SQUARE)
    rules = RuleEngine(cooldown_seconds=60, min_confidence=0.5)
    ev = lambda t: ZoneEvent(1, z, "RESTRICTED_VIOLATION", t)
    assert rules.evaluate(ev(0), "person", 0.4) is None
    first = rules.evaluate(ev(0), "person", 0.8)
    assert first.rule == "RESTRICTED_ZONE" and first.severity == "CRITICAL"
    assert rules.evaluate(ev(30), "person", 0.8) is None
    assert rules.evaluate(ev(61), "person", 0.8) is not None
    assert not any("identity" in r.lower() or "face" in r.lower() for r in first.reasons)


def _walk(n=40, start=0.1, end=0.9, w=640, h=480):
    frames = []
    for i in range(n):
        cx = (start + (end - start) * i / (n - 1)) * w
        frames.append([Detection(cx - 20, 200, cx + 20, 400, 0.88, "person")])
    return frames


@pytest.mark.parametrize("recorded", [False, True])
def test_pipeline_events_match_the_contract(recorded):
    pipe = CameraPipeline("00000000-0000-4000-8000-0000000ca050", ScriptedDetector(_walk()),
                          [Zone("00000000-0000-4000-8000-0000000020f1", 1, "RESTRICTED", SQUARE, 5)],
                          RuleEngine(min_confidence=0.4), recorded=recorded, tracker=ByteTracker(min_hits=1, track_buffer=3))
    frame = np.zeros((480, 640, 3), np.uint8)
    events, alerts = [], []
    for i in range(50):
        r = pipe.process(frame, 1_800_000_000 + i * 0.5)
        events += r.events
        alerts += r.alerts
    validate_batch(events)
    kinds = {e["kind"] for e in events}
    assert {"track.upsert", "zone.event", "alert.raise"} <= kinds
    assert [a["rule"] for a in alerts] == ["RESTRICTED_ZONE", "LOITERING"]  # entry, then dwell >= 5 s
    assert any(e["kind"] == "track.upsert" and e["track"]["status"] == "CLOSED" for e in events)
    model = next(e["track"]["model"] for e in events if e["kind"] == "track.upsert")
    if recorded:
        assert alerts[0]["title"].startswith("[RECORDED]") and "prerecorded" in alerts[0]["reasons"][0]
        assert model["version"].endswith("+recorded")
    else:
        assert not alerts[0]["title"].startswith("[RECORDED]") and not model["version"].endswith("+recorded")
    # timestamps are the frame times, not processing time
    assert events[0]["occurredAt"].startswith("2027-01-15T")


# ---------------------------------------------------------------- cameras & secrets
def test_vendor_templates_and_redaction():
    url = build_url({"driver": "hikvision", "host": "10.0.0.5", "username": "admin", "password": "p@ss:w/rd", "channel": 2})
    assert url == "rtsp://admin:p%40ss%3Aw%2Frd@10.0.0.5:554/Streaming/Channels/201"
    assert redact_url(url) == "rtsp://***@10.0.0.5:554/Streaming/Channels/201"
    assert "p%40ss" not in repr(StreamSource("c", "CAM-01", url, "RTSP"))
    assert build_url({"driver": "dahua", "host": "h", "substream": 1}) == "rtsp://h:554/cam/realmonitor?channel=1&subtype=1"
    assert redact_url("http://h/x?token=abc&a=1") == "http://h/x?token=***&a=1"


def test_secret_store_refuses_world_readable_files(tmp_path):
    f = tmp_path / "secrets.json"
    f.write_text(json.dumps({"cams/a": {"url": "rtsp://u:p@h/s"}}))
    os.chmod(f, 0o644)
    with pytest.raises(SecretError):
        SecretStore(str(f), env={}).resolve("cams/a")
    os.chmod(f, 0o600)
    s = SecretStore(str(f), env={})
    assert s.resolve("cams/a")["url"] == "rtsp://u:p@h/s"
    with pytest.raises(SecretError):
        s.resolve("cams/missing")
    env = SecretStore(None, env={"IBVAP_CAMERA_SECRET_CAMS_B": "rtsp://x/y"})
    src = source_for({"cameraId": "c", "code": "CAM-02", "streamKind": "RTSP", "streamSecretRef": "cams/b"}, env)
    assert src.kind == "RTSP" and not src.recorded
    rec = source_for({"cameraId": "c", "code": "CAM-03", "streamKind": "RTSP", "streamSecretRef": "cams/c"},
                     SecretStore(None, env={"IBVAP_CAMERA_SECRET_CAMS_C": '{"file": "/x.mp4"}'}))
    assert rec.recorded is True


# ---------------------------------------------------------------- licence gate
def _model(tmp_path, approved=False, **extra):
    m = tmp_path / "m.onnx"
    m.write_bytes(b"model-bytes")
    manifest = {"name": "yolox-nano", "version": "0.1.1rc0", "backend": "yolox", "sha256": file_sha256(m),
                "codeLicence": "Apache-2.0", "weightsLicence": "UNSTATED", "licenceApproved": approved, **extra}
    (tmp_path / "m.onnx.manifest.json").write_text(json.dumps(manifest))
    return m


def test_licence_gate(tmp_path):
    m = _model(tmp_path)
    with pytest.raises(LicenceError, match="not approved"):
        load_manifest(m, env={})
    assert "UNAPPROVED" in load_manifest(m, env={"IBVAP_ALLOW_UNAPPROVED_MODEL": "1"}).status
    with pytest.raises(LicenceError, match="production"):
        load_manifest(m, env={"IBVAP_ENV": "production", "IBVAP_ALLOW_UNAPPROVED_MODEL": "1"})
    m.write_bytes(b"swapped")
    with pytest.raises(LicenceError, match="does not match"):
        load_manifest(m, env={"IBVAP_ALLOW_UNAPPROVED_MODEL": "1"})
    (tmp_path / "m.onnx.manifest.json").unlink()
    with pytest.raises(LicenceError, match="no licence manifest"):
        load_manifest(m, env={})


def test_approval_needs_approver(tmp_path):
    with pytest.raises(LicenceError, match="approvedBy"):
        load_manifest(_model(tmp_path, approved=True), env={})
    ok = load_manifest(_model(tmp_path, approved=True, approvedBy="Legal", approvalReference="L-9"), env={"IBVAP_ENV": "production"})
    assert ok.status == "APPROVED"


# ---------------------------------------------------------------- outbox
def test_outbox_survives_restart_and_dedupes(tmp_path):
    ob = Outbox(tmp_path / "o.db")
    e1 = ob.put({"eventId": "11111111-1111-4111-8111-00000000aaaa", "kind": "camera.health"})
    ob.put({"eventId": e1, "kind": "camera.health"})  # same id twice: stored once
    ob.put({"kind": "camera.health"})
    ob.close()
    ob = Outbox(tmp_path / "o.db")
    batch = ob.batch()
    assert ob.depth() == 2 and batch[0]["eventId"] == e1
    counts = ob.ack([{"eventId": batch[0]["eventId"], "outcome": "duplicate"},
                     {"eventId": batch[1]["eventId"], "outcome": "rejected", "detail": "bad zone"}], batch)
    assert counts["rejected"] == 1 and ob.depth() == 0
    assert ob.dead_letters()[0]["reason"] == "bad zone"
