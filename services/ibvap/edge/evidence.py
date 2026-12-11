"""Evidence capture on the edge: snapshots and short clips, hashed at capture time.

Files are written to the local evidence buffer first and hashed (SHA-256) before any
upload, so the hash the server verifies is the one computed next to the camera. Frames
are stored as captured: no overlays or boxes are burnt into evidence.
"""
from __future__ import annotations

import hashlib
import shutil
import subprocess
import tempfile
from collections import deque
from dataclasses import dataclass
from pathlib import Path

import numpy as np


@dataclass(frozen=True)
class CapturedFile:
    path: str
    sha256: str
    bytes: int
    mime: str
    kind: str  # SNAPSHOT | CLIP


def _hash(path: Path) -> tuple[str, int]:
    h = hashlib.sha256()
    n = 0
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
            n += len(chunk)
    return h.hexdigest(), n


def snapshot(frame: np.ndarray, out_dir: Path, name: str, quality: int = 92) -> CapturedFile:
    import cv2
    out_dir.mkdir(parents=True, exist_ok=True)
    ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise RuntimeError("JPEG encoding failed")
    path = out_dir / f"{name}.jpg"
    path.write_bytes(buf.tobytes())
    sha, n = _hash(path)
    return CapturedFile(str(path), sha, n, "image/jpeg", "SNAPSHOT")


class ClipBuffer:
    """Ring buffer of recent frames for pre-event clips."""

    def __init__(self, seconds: float = 8.0, fps: float = 10.0, max_width: int = 1280):
        self.fps, self.max_width = fps, max_width
        self.frames: deque[tuple[float, np.ndarray]] = deque(maxlen=int(seconds * fps))
        self._last = -1e12

    def add(self, frame: np.ndarray, ts: float) -> None:
        if ts - self._last < 1.0 / self.fps:
            return
        self._last = ts
        if frame.shape[1] > self.max_width:
            import cv2
            r = self.max_width / frame.shape[1]
            frame = cv2.resize(frame, (self.max_width, int(frame.shape[0] * r)))
        self.frames.append((ts, frame.copy()))

    def write(self, out_dir: Path, name: str) -> CapturedFile | None:
        if len(self.frames) < 2:
            return None
        out_dir.mkdir(parents=True, exist_ok=True)
        path = out_dir / f"{name}.mp4"
        frames = list(self.frames)
        h, w = frames[0][1].shape[:2]
        w, h = w - w % 2, h - h % 2
        ffmpeg = shutil.which("ffmpeg")
        if ffmpeg:
            # H.264 (yuv420p, faststart) plays in every browser.
            proc = subprocess.run(
                [ffmpeg, "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}", "-r", str(self.fps),
                 "-i", "-", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(path)],
                input=b"".join(np.ascontiguousarray(f[:h, :w]).tobytes() for _, f in frames), capture_output=True, timeout=60)
            if proc.returncode != 0:
                raise RuntimeError(f"ffmpeg failed: {proc.stderr.decode()[:300]}")
        else:
            import cv2
            vw = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), self.fps, (w, h))
            for _, f in frames:
                vw.write(np.ascontiguousarray(f[:h, :w]))
            vw.release()
        sha, n = _hash(path)
        return CapturedFile(str(path), sha, n, "video/mp4", "CLIP")


def default_dir() -> Path:
    return Path(tempfile.gettempdir()) / "ibvap-evidence"
