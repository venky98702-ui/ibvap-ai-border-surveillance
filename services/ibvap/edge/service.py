"""IBVAP edge node service: python -m ibvap.edge

  * pulls its configuration (cameras, zones, rules, commands) from the API
  * runs one capture + analytics loop per LIVE camera assigned to this node
  * writes every event to the local outbox first, then uploads in order
  * captures and uploads evidence for alerts (snapshot + pre-event clip)
  * executes operator commands (RECONNECT) and acknowledges them in the heartbeat

Environment:
  IBVAP_EDGE_API          gateway base URL (https://edge-gw.example/...)
  IBVAP_EDGE_NODE_ID      this node's id (must match its certificate)
  IBVAP_EDGE_CERT / IBVAP_EDGE_KEY / IBVAP_EDGE_CA   client certificate, key, gateway CA
  IBVAP_EDGE_DATA         data directory (outbox.db, evidence/)
  IBVAP_CAMERA_SECRETS_FILE   stream secrets (see cameras.SecretStore)
  IBVAP_DETECTOR          yolox | rtdetr | rtmdet | none   (default none)
  IBVAP_MODEL_PATH        model file; requires <model>.manifest.json (licence.py)
  IBVAP_EVIDENCE_CLIPS    1 to upload pre-event clips as well as snapshots
"""
from __future__ import annotations

import logging
import os
import shutil
import signal
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

from ibvap.edge.cameras import SecretError, SecretStore, source_for
from ibvap.edge.capture import Capture
from ibvap.edge.detector import Detector, NullDetector, make_detector
from ibvap.edge.evidence import ClipBuffer, snapshot
from ibvap.edge.licence import LicenceError, load_manifest
from ibvap.edge.outbox import Outbox
from ibvap.edge.pipeline import CameraPipeline, iso
from ibvap.edge.uplink import Uplink
from ibvap.edge.zones import RuleEngine, Zone

log = logging.getLogger("ibvap.edge")
SOFTWARE_VERSION = "ibvap-edge/1.0.0"


@dataclass
class CameraRunner:
    camera: dict
    capture: Capture
    pipeline: CameraPipeline
    clips: ClipBuffer
    thread: threading.Thread | None = None
    stop: threading.Event = field(default_factory=threading.Event)


class EdgeService:
    def __init__(self, uplink: Uplink, outbox: Outbox, secrets: SecretStore, detector_factory, data_dir: Path,
                 clips: bool = False, config_interval: float = 30, heartbeat_interval: float = 15):
        self.uplink, self.outbox, self.secrets = uplink, outbox, secrets
        self.detector_factory = detector_factory
        self.data_dir = data_dir
        self.clips_enabled = clips
        self.config_interval, self.heartbeat_interval = config_interval, heartbeat_interval
        self.runners: dict[str, CameraRunner] = {}
        self.rules = {"minConfidence": 0.45, "alertCooldownSeconds": 60, "classes": ["person"]}
        self.acks: list[dict] = []
        self.model: dict | None = None
        self.stop_event = threading.Event()

    # ------------------------------------------------------------------ config
    def apply_config(self, cfg: dict) -> None:
        self.rules = cfg.get("rules", self.rules)
        wanted = {c["cameraId"]: c for c in cfg["cameras"]}
        for cid in list(self.runners):
            if cid not in wanted:
                self._stop_camera(cid)
        for cid, cam in wanted.items():
            r = self.runners.get(cid)
            zones = [Zone(z["zoneId"], z["version"], z["type"], z["polygon"], z.get("loiterSeconds")) for z in cam["zones"]]
            if r is None:
                self._start_camera(cam, zones)
            else:
                r.pipeline.zones.set_zones(zones)
                r.camera = cam
        for cmd in cfg.get("commands", []):
            self._command(cmd)

    def _health(self, camera_id: str):
        def report(status: str, reason: str | None, fps: float | None) -> None:
            ev = {"kind": "camera.health", "cameraId": camera_id, "occurredAt": iso(time.time()), "status": status}
            if reason:
                ev["reason"] = reason[:500]
            if fps is not None:
                ev["observedFps"] = fps
            self.outbox.put(ev)
        return report

    def _start_camera(self, cam: dict, zones: list[Zone]) -> None:
        try:
            src = source_for(cam, self.secrets)
        except SecretError as e:
            log.error("camera %s not started: %s", cam["code"], e)
            self._health(cam["cameraId"])("OFFLINE", f"not configured on edge: {e}", None)
            return
        detector: Detector = self.detector_factory() if cam.get("aiEnabled") else NullDetector()
        self.model = {"name": detector.name, "version": detector.version}
        rules = RuleEngine(cooldown_seconds=int(self.rules.get("alertCooldownSeconds", 60)),
                           min_confidence=float(self.rules.get("minConfidence", 0.45)))
        pipe = CameraPipeline(cam["cameraId"], detector, zones, rules, classes=set(self.rules.get("classes", ["person"])),
                              recorded=src.recorded)
        cap = Capture(src, self._health(cam["cameraId"]), nominal_fps=25).start()
        runner = CameraRunner(cam, cap, pipe, ClipBuffer())
        runner.thread = threading.Thread(target=self._analyse, args=(runner,), name=f"analyse-{cam['code']}", daemon=True)
        self.runners[cam["cameraId"]] = runner
        runner.thread.start()
        log.info("camera %s started (%s, detector=%s)", cam["code"], src.safe, detector.name)

    def _stop_camera(self, cid: str) -> None:
        r = self.runners.pop(cid)
        r.stop.set()
        r.capture.stop()

    def _command(self, cmd: dict) -> None:
        r = self.runners.get(cmd["cameraId"])
        if cmd["kind"] == "RECONNECT" and r is not None:
            r.capture.request_reconnect()
            self.acks.append({"id": cmd["id"], "status": "DONE", "detail": "reconnect requested"})
        else:
            self.acks.append({"id": cmd["id"], "status": "FAILED", "detail": "camera not running on this node"})

    # ------------------------------------------------------------------ analytics loop
    def _analyse(self, r: CameraRunner) -> None:
        fps = max(1, int(r.camera.get("inferenceFps", 5)))
        last_idx, next_t = 0, 0.0
        while not r.stop.is_set() and not self.stop_event.is_set():
            f = r.capture.next_frame(last_idx, timeout=1.0)
            if f is None:
                continue
            last_idx = f.index
            r.clips.add(f.image, f.ts)
            if f.ts < next_t:
                continue
            next_t = f.ts + 1.0 / fps
            try:
                res = r.pipeline.process(f.image, f.ts)
            except Exception:  # noqa: BLE001
                log.exception("analytics failed on %s", r.camera["code"])
                continue
            for ev in res.events:
                self.outbox.put(ev)
            for alert in res.alerts:
                self._evidence(r, f.image, f.ts, alert)

    def _evidence(self, r: CameraRunner, image, ts: float, alert: dict) -> None:
        out = self.data_dir / "evidence"
        items = [snapshot(image, out, alert["eventId"])]
        if self.clips_enabled:
            clip = r.clips.write(out, alert["eventId"] + "-clip")
            if clip:
                items.append(clip)
        for c in items:
            meta = {"eventId": _derived_uuid(alert["eventId"], c.kind), "cameraId": r.camera["cameraId"],
                    "kind": c.kind, "sha256": c.sha256, "bytes": c.bytes, "mimeType": c.mime, "capturedAt": iso(ts),
                    "alertEventId": alert["eventId"]}
            if alert.get("edgeTrackId"):
                meta["trackEdgeId"] = alert["edgeTrackId"]
            self.outbox.put_upload(meta["eventId"], c.path, meta)

    # ------------------------------------------------------------------ main loop
    def tick(self, now: float, state: dict) -> None:
        if now >= state.get("config", 0):
            state["config"] = now + self.config_interval
            try:
                cfg = self.uplink.fetch_config()
                if cfg is not None:
                    self.apply_config(cfg)
            except Exception as e:  # noqa: BLE001
                log.warning("config fetch failed: %s", type(e).__name__)
        if now >= state.get("heartbeat", 0):
            state["heartbeat"] = now + self.heartbeat_interval
            try:
                free = shutil.disk_usage(self.data_dir).free
                self.uplink.heartbeat(SOFTWARE_VERSION, self.model, self.acks, free)
                self.acks = []
            except Exception as e:  # noqa: BLE001
                log.warning("heartbeat failed: %s", type(e).__name__)
        self.uplink.flush()
        self.uplink.upload_pending()

    def run(self) -> None:
        state: dict = {}
        while not self.stop_event.is_set():
            self.tick(time.monotonic(), state)
            self.stop_event.wait(1.0)
        for cid in list(self.runners):
            self._stop_camera(cid)


def _derived_uuid(base: str, kind: str) -> str:
    import uuid
    return str(uuid.uuid5(uuid.UUID(base), kind))


def detector_factory_from_env(env: dict | None = None):
    env = env if env is not None else os.environ
    backend = env.get("IBVAP_DETECTOR", "none")
    if backend in ("none", ""):
        return NullDetector
    path = env.get("IBVAP_MODEL_PATH")
    manifest = load_manifest(path, env)  # raises LicenceError: refuses unapproved / swapped models
    if manifest.backend != backend:
        raise LicenceError(f"manifest backend {manifest.backend} does not match IBVAP_DETECTOR={backend}")
    log.info("model %s %s licence status: %s", manifest.name, manifest.version, manifest.status)
    return lambda: make_detector(backend, path, manifest.name, manifest.version)


def main() -> None:
    from ibvap.common.logging import configure
    configure(os.environ.get("LOG_LEVEL", "INFO"))
    data = Path(os.environ.get("IBVAP_EDGE_DATA", "/var/lib/ibvap-edge"))
    data.mkdir(parents=True, exist_ok=True)
    outbox = Outbox(data / "outbox.db")
    cert = (os.environ["IBVAP_EDGE_CERT"], os.environ["IBVAP_EDGE_KEY"]) if os.environ.get("IBVAP_EDGE_CERT") else None
    uplink = Uplink(os.environ["IBVAP_EDGE_API"], os.environ["IBVAP_EDGE_NODE_ID"], outbox, cert=cert,
                    ca=os.environ.get("IBVAP_EDGE_CA"))
    svc = EdgeService(uplink, outbox, SecretStore(), detector_factory_from_env(), data,
                      clips=os.environ.get("IBVAP_EVIDENCE_CLIPS") == "1")
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: svc.stop_event.set())
    log.info("%s starting; outbox depth %d", SOFTWARE_VERSION, outbox.depth())
    svc.run()
    uplink.close()
    outbox.close()
