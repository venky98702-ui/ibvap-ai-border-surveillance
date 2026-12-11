"""Per-camera analytics: detector -> ByteTrack -> zones -> rules -> outbox events.

Every event carries occurredAt = the frame's capture time, not the time it was sent, so
events buffered while offline keep their real timestamps.

Recorded footage (StreamSource.recorded) is never presented as live: the model version
is suffixed "+recorded", alert titles are prefixed "[RECORDED]", and the first reason
states the footage is prerecorded.
"""
from __future__ import annotations

import uuid
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone

import numpy as np

from ibvap.edge.detector import Detector
from ibvap.edge.tracker import ByteTracker, Track
from ibvap.edge.zones import RuleEngine, Zone, ZoneEngine

PREFIX = {"person": "P", "car": "V", "truck": "V", "bus": "V", "motorcycle": "V", "bicycle": "B", "animal": "A"}
RISK = {"RESTRICTED": "CRITICAL", "WARNING": "HIGH", "MONITORING": "MEDIUM", "SAFE": "LOW"}


def iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


@dataclass
class TrackInfo:
    edge_id: str
    first_ts: float
    last_ts: float
    last_sample: float = -1e12
    max_conf: float = 0.0


@dataclass
class PipelineResult:
    events: list[dict] = field(default_factory=list)
    alerts: list[dict] = field(default_factory=list)  # subset of events: alert.raise
    tracks: list[Track] = field(default_factory=list)
    latency_ms: float = 0.0


class CameraPipeline:
    def __init__(self, camera_id: str, detector: Detector, zones: list[Zone], rules: RuleEngine | None = None,
                 classes: set[str] | None = None, recorded: bool = False, sample_seconds: float = 1.0,
                 tracker: ByteTracker | None = None):
        self.camera_id, self.detector, self.recorded = camera_id, detector, recorded
        self.classes = classes or {"person", "car", "motorcycle", "bus", "truck", "bicycle"}
        self.tracker = tracker or ByteTracker()
        self.zones = ZoneEngine(zones)
        self.rules = rules or RuleEngine()
        self.sample_seconds = sample_seconds
        self.info: dict[int, TrackInfo] = {}
        self.latencies: deque[float] = deque(maxlen=500)

    @property
    def model(self) -> dict:
        return {"name": self.detector.name, "version": self.detector.version + ("+recorded" if self.recorded else "")}

    def _event(self, kind: str, ts: float, **body) -> dict:
        return {"eventId": str(uuid.uuid4()), "kind": kind, "cameraId": self.camera_id, "occurredAt": iso(ts), **body}

    def process(self, frame: np.ndarray, ts: float) -> PipelineResult:
        import time
        t0 = time.perf_counter()
        h, w = frame.shape[:2]
        dets = [d for d in self.detector.detect(frame) if d.cls in self.classes]
        active = self.tracker.update(dets)
        out = PipelineResult(tracks=active)
        for t in active:
            info = self.info.get(t.track_id)
            if info is None:
                info = self.info[t.track_id] = TrackInfo(f"{PREFIX.get(t.cls, 'U')}-{t.track_id % 1_000_000}", ts, ts)
            info.last_ts, info.max_conf = ts, max(info.max_conf, t.max_score)
            x1, y1, x2, y2 = np.clip(t.tlbr, [0, 0, 0, 0], [w, h, w, h])
            foot = (float((x1 + x2) / 2 / w), float(y2 / h))
            for ev in self.zones.update(t.track_id, foot, ts):
                body = {"edgeTrackId": info.edge_id, "firstSeenAt": iso(info.first_ts), "zoneId": ev.zone.zone_id,
                        "zoneVersion": ev.zone.version, "zoneEventKind": ev.kind}
                if ev.dwell_seconds is not None:
                    body["dwellSeconds"] = ev.dwell_seconds
                out.events.append(self._event("zone.event", ts, **body))
                decision = self.rules.evaluate(ev, t.cls, t.score)
                if decision:
                    reasons = (["Source: prerecorded footage, not a live feed"] if self.recorded else []) + decision.reasons
                    alert = self._event("alert.raise", ts, rule=decision.rule, severity=decision.severity,
                                        title=("[RECORDED] " if self.recorded else "") + decision.title,
                                        confidence=round(float(t.score), 3), edgeTrackId=info.edge_id,
                                        trackFirstSeenAt=iso(info.first_ts), zoneId=ev.zone.zone_id, reasons=reasons[:10])
                    out.events.append(alert)
                    out.alerts.append(alert)
            if ts - info.last_sample >= self.sample_seconds:
                info.last_sample = ts
                zone = self.zones.current_zone(t.track_id)
                bw, bh = max(1e-4, (x2 - x1) / w), max(1e-4, (y2 - y1) / h)
                out.events.append(self._event("track.upsert", ts, track={
                    "edgeTrackId": info.edge_id, "objectClass": t.cls, "status": "ACTIVE", "firstSeenAt": iso(info.first_ts),
                    "lastSeenAt": iso(ts), "maxConfidence": round(float(info.max_conf), 3),
                    "currentZoneId": zone.zone_id if zone else None, "riskLevel": RISK.get(zone.type, "LOW") if zone else "LOW",
                    "model": self.model},
                    observation={"observedAt": iso(ts), "bbox": {"x": round(float(x1 / w), 4), "y": round(float(y1 / h), 4),
                                                                 "w": round(min(1.0, bw), 4), "h": round(min(1.0, bh), 4)},
                                 "confidence": round(float(t.score), 3), "zoneId": zone.zone_id if zone else None}))
        # Tracks the tracker has dropped: close them out.
        for t in self.tracker.removed:
            info = self.info.pop(t.track_id, None)
            for ev in self.zones.forget(t.track_id, ts):
                if info:
                    out.events.append(self._event("zone.event", ts, edgeTrackId=info.edge_id, firstSeenAt=iso(info.first_ts),
                                                  zoneId=ev.zone.zone_id, zoneVersion=ev.zone.version, zoneEventKind="EXIT",
                                                  dwellSeconds=ev.dwell_seconds or 0))
            if info:
                out.events.append(self._event("track.upsert", info.last_ts, track={
                    "edgeTrackId": info.edge_id, "objectClass": t.cls, "status": "CLOSED", "firstSeenAt": iso(info.first_ts),
                    "lastSeenAt": iso(info.last_ts), "maxConfidence": round(float(info.max_conf), 3), "model": self.model}))
        self.tracker.removed.clear()
        out.latency_ms = (time.perf_counter() - t0) * 1000
        self.latencies.append(out.latency_ms)
        return out
