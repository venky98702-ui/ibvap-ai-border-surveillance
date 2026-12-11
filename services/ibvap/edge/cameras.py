"""Camera abstraction: secret references, vendor URL templates, and stream sources.

Stream credentials never come from the central database or API. The API sends a
*reference* (cameras.stream_secret_ref, e.g. "cams/a04/cam01"); this module resolves it
on the edge node from a local secret file (mode 0600) or the environment. Resolved URLs
are never logged: use `redact_url()` for anything that is printed.
"""
from __future__ import annotations

import json
import os
import re
import stat
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote, urlsplit, urlunsplit


class SecretError(RuntimeError):
    pass


def redact_url(url: str) -> str:
    """rtsp://user:pass@host/x -> rtsp://***@host/x (also hides query-string tokens)."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return "<unparseable url>"
    netloc = parts.netloc
    if "@" in netloc:
        netloc = "***@" + netloc.split("@", 1)[1]
    query = re.sub(r"(?i)(password|passwd|pwd|token|key|secret|auth)=[^&]*", r"\1=***", parts.query)
    return urlunsplit((parts.scheme, netloc, parts.path, query, ""))


class SecretStore:
    """Resolves stream secret references.

    Sources, in order:
      1. IBVAP_CAMERA_SECRET_<REF> environment variable (REF upper-cased, non-alphanumerics -> _)
      2. JSON file at IBVAP_CAMERA_SECRETS_FILE: {"cams/a04/cam01": {"driver": "hikvision", "host": "...",
         "username": "...", "password": "...", "channel": 1}} or {"cams/x": {"url": "rtsp://..."}}
    The file must not be readable by group or others.
    """

    def __init__(self, path: str | None = None, env: dict | None = None):
        self.env = env if env is not None else os.environ
        self.path = Path(path) if path else (Path(self.env["IBVAP_CAMERA_SECRETS_FILE"]) if self.env.get("IBVAP_CAMERA_SECRETS_FILE") else None)
        self._cache: dict | None = None

    def _file(self) -> dict:
        if self.path is None:
            return {}
        if self._cache is None:
            st = self.path.stat()
            if st.st_mode & (stat.S_IRWXG | stat.S_IRWXO):
                raise SecretError(f"{self.path} must not be accessible by group/others (chmod 600)")
            self._cache = json.loads(self.path.read_text())
        return self._cache

    def resolve(self, ref: str) -> dict:
        key = "IBVAP_CAMERA_SECRET_" + re.sub(r"[^A-Z0-9]", "_", ref.upper())
        if self.env.get(key):
            raw = self.env[key]
            return json.loads(raw) if raw.lstrip().startswith("{") else {"url": raw}
        entry = self._file().get(ref)
        if entry is None:
            raise SecretError(f"no secret for reference '{ref}'")
        return dict(entry)


# --------------------------------------------------------------------------- drivers
# Vendor URL templates. {auth} expands to "user:pass@" (URL-encoded) or "".
VENDOR_TEMPLATES = {
    "generic": "rtsp://{auth}{host}:{port}{path}",
    "hikvision": "rtsp://{auth}{host}:{port}/Streaming/Channels/{channel}0{substream}",
    "dahua": "rtsp://{auth}{host}:{port}/cam/realmonitor?channel={channel}&subtype={substream_index}",
    "axis": "rtsp://{auth}{host}:{port}/axis-media/media.amp?videocodec=h264",
    "uniview": "rtsp://{auth}{host}:{port}/unicast/c{channel}/s{substream_index}/live",
    "mediamtx": "rtsp://{auth}{host}:{port}/{path_name}",
}


@dataclass(frozen=True)
class StreamSource:
    """What OpenCV/FFmpeg opens. `url` may contain credentials: never log it, use `safe`."""
    camera_id: str
    code: str
    url: str
    kind: str  # RTSP | HTTP | DEVICE | FILE
    recorded: bool = False  # True for prerecorded footage: detections must not be labelled live

    @property
    def safe(self) -> str:
        return redact_url(self.url) if self.kind != "DEVICE" else self.url

    def __repr__(self) -> str:  # never leak credentials through repr()/logging
        return f"StreamSource({self.code}, {self.kind}, {self.safe})"


def build_url(secret: dict) -> str:
    if secret.get("url"):
        return secret["url"]
    driver = secret.get("driver", "generic")
    if driver not in VENDOR_TEMPLATES:
        raise SecretError(f"unknown camera driver '{driver}'")
    user, pw = secret.get("username"), secret.get("password")
    auth = f"{quote(user, safe='')}:{quote(pw or '', safe='')}@" if user else ""
    sub = int(secret.get("substream", 0))
    return VENDOR_TEMPLATES[driver].format(
        auth=auth, host=secret["host"], port=int(secret.get("port", 554)), path=secret.get("path", "/"),
        channel=int(secret.get("channel", 1)), substream=sub + 1, substream_index=sub, path_name=secret.get("path_name", "live"))


def source_for(camera: dict, secrets: SecretStore) -> StreamSource:
    """camera is one entry of GET /v1/edge/config `cameras`."""
    kind = camera["streamKind"]
    ref = camera.get("streamSecretRef")
    if kind == "NONE" or not ref:
        raise SecretError(f"camera {camera['code']} has no stream configured")
    secret = secrets.resolve(ref)
    if secret.get("device") is not None:
        return StreamSource(camera["cameraId"], camera["code"], str(int(secret["device"])), "DEVICE")
    if secret.get("file"):
        # Prerecorded footage (testing, demonstrations). Always flagged as recorded.
        return StreamSource(camera["cameraId"], camera["code"], secret["file"], "FILE", recorded=True)
    url = build_url(secret)
    scheme = urlsplit(url).scheme.lower()
    return StreamSource(camera["cameraId"], camera["code"], url, "RTSP" if scheme in ("rtsp", "rtsps") else "HTTP")
