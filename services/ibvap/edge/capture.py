"""Stream capture with reconnect, frame timestamps and health reporting.

One thread per camera reads frames through OpenCV's FFmpeg backend (RTSP over TCP).
Each frame is timestamped with the edge's wall clock (NTP/GPS-disciplined in production)
at the moment it was read. On failure the reader backs off (1 s doubling to 30 s, with
jitter) and keeps trying forever; status changes are reported as camera.health events.
"""
from __future__ import annotations

import logging
import os
import random
import threading
import time
from collections import deque
from dataclasses import dataclass
from typing import Callable

import numpy as np

from ibvap.edge.cameras import StreamSource

log = logging.getLogger("ibvap.edge.capture")


@dataclass
class Frame:
    image: np.ndarray
    ts: float  # epoch seconds, edge clock at read time
    index: int


class Capture:
    def __init__(self, source: StreamSource, on_health: Callable[[str, str | None, float | None], None],
                 nominal_fps: float = 25.0, open_timeout_ms: int = 5000, read_timeout_ms: int = 5000,
                 max_backoff: float = 30.0, realtime_files: bool = True, loop_files: bool = False):
        self.source, self.on_health, self.nominal_fps = source, on_health, nominal_fps
        self.open_timeout_ms, self.read_timeout_ms, self.max_backoff = open_timeout_ms, read_timeout_ms, max_backoff
        self.realtime_files, self.loop_files = realtime_files, loop_files
        self.status = "UNKNOWN"
        self.latest: Frame | None = None
        self.cond = threading.Condition()
        self.stop_event = threading.Event()
        self.reconnect_event = threading.Event()
        self.reconnects = 0
        self.frames = 0
        self._times: deque[float] = deque(maxlen=50)
        self.thread = threading.Thread(target=self._run, name=f"capture-{source.code}", daemon=True)

    # ------------------------------------------------------------------ public
    def start(self) -> "Capture":
        self.thread.start()
        return self

    def stop(self) -> None:
        self.stop_event.set()
        with self.cond:
            self.cond.notify_all()
        self.thread.join(timeout=10)

    def request_reconnect(self) -> None:
        self.reconnect_event.set()

    def observed_fps(self) -> float | None:
        if len(self._times) < 2:
            return None
        span = self._times[-1] - self._times[0]
        return round((len(self._times) - 1) / span, 2) if span > 0 else None

    def next_frame(self, after: int, timeout: float = 1.0) -> Frame | None:
        """Block until a frame newer than index `after` exists (drops frames if the consumer is slow)."""
        with self.cond:
            self.cond.wait_for(lambda: self.stop_event.is_set() or (self.latest is not None and self.latest.index > after), timeout)
            f = self.latest
        return f if f is not None and f.index > after else None

    # ------------------------------------------------------------------ internals
    def _set_status(self, status: str, reason: str | None = None) -> None:
        if status != self.status:
            self.status = status
            log.info("camera %s %s%s", self.source.code, status, f" ({reason})" if reason else "")
            try:
                self.on_health(status, reason, self.observed_fps())
            except Exception:  # noqa: BLE001
                log.exception("health callback failed")

    def _open(self):
        import cv2
        if self.source.kind == "DEVICE":
            return cv2.VideoCapture(int(self.source.url))
        if self.source.kind == "RTSP":
            os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp")
        params = [cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, self.open_timeout_ms, cv2.CAP_PROP_READ_TIMEOUT_MSEC, self.read_timeout_ms]
        return cv2.VideoCapture(self.source.url, cv2.CAP_FFMPEG, params)

    def _run(self) -> None:
        import cv2
        backoff = 1.0
        idx = 0
        while not self.stop_event.is_set():
            cap = self._open()
            if not cap.isOpened():
                self._set_status("OFFLINE", "stream could not be opened")
                cap.release()
                self._sleep(backoff)
                backoff = min(backoff * 2, self.max_backoff)
                self.reconnects += 1
                continue
            file_fps = cap.get(cv2.CAP_PROP_FPS) or self.nominal_fps
            backoff = 1.0
            failures = 0
            while not self.stop_event.is_set():
                if self.reconnect_event.is_set():
                    self.reconnect_event.clear()
                    log.info("camera %s reconnect requested", self.source.code)
                    break
                t0 = time.time()
                ok, img = cap.read()
                if not ok or img is None:
                    if self.source.kind == "FILE" and self.loop_files:
                        cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
                        continue
                    failures += 1
                    if failures >= 3 or self.source.kind == "FILE":
                        self._set_status("OFFLINE", "stream ended" if self.source.kind == "FILE" else "frames stopped")
                        break
                    continue
                failures = 0
                idx += 1
                now = time.time()
                self._times.append(now)
                self.frames += 1
                with self.cond:
                    self.latest = Frame(img, now, idx)
                    self.cond.notify_all()
                fps = self.observed_fps()
                if fps is not None and len(self._times) >= 10:
                    self._set_status("DEGRADED" if fps < 0.5 * min(self.nominal_fps, file_fps or self.nominal_fps) else "ONLINE",
                                     None if fps >= 0.5 * self.nominal_fps else f"low frame rate {fps} fps")
                elif self.status in ("UNKNOWN", "OFFLINE") and self.frames >= 1 and len(self._times) >= 3:
                    self._set_status("ONLINE")
                if self.source.kind == "FILE" and self.realtime_files and file_fps:
                    time.sleep(max(0.0, 1.0 / file_fps - (time.time() - t0)))
            cap.release()
            if self.source.kind == "FILE" and not self.loop_files and not self.reconnect_event.is_set():
                if self.stop_event.wait(0.1):
                    break
            self.reconnects += 1
            self._sleep(backoff)
            backoff = min(backoff * 2, self.max_backoff)

    def _sleep(self, seconds: float) -> None:
        self.stop_event.wait(seconds * (0.8 + 0.4 * random.random()))
