"""Object storage behind one interface (ADR 0002). Backends:

* FilesystemStore - development/tests. Signed, expiring URLs served by the API itself
  (/storage/objects/{token}). Offers NO immutability: `object_lock_supported()` is False.
* S3Store - any S3-compatible service (SeaweedFS, government-cloud S3, AIStor...).
  Object lock is only reported as available after `verify_object_lock()` confirms the
  bucket has it enabled; evidence immutability is never claimed otherwise.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Protocol


@dataclass
class ObjectInfo:
    size: int
    sha256: str


class ObjectStore(Protocol):
    backend: str

    def presign_put(self, key: str, content_type: str, expires: int = 300) -> str: ...
    def presign_get(self, key: str, filename: str, expires: int = 60) -> str: ...
    def stat_and_hash(self, key: str) -> ObjectInfo | None: ...
    def delete(self, key: str) -> None: ...
    def lock(self, key: str, retain_until: datetime, legal_hold: bool) -> bool: ...
    def object_lock_supported(self) -> bool: ...


class SigningKey:
    def __init__(self, secret: str):
        self.secret = secret.encode()

    def sign(self, payload: dict) -> str:
        raw = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).rstrip(b"=")
        mac = hmac.new(self.secret, raw, hashlib.sha256).digest()
        return raw.decode() + "." + base64.urlsafe_b64encode(mac).rstrip(b"=").decode()

    def verify(self, token: str) -> dict | None:
        try:
            raw, mac = token.split(".", 1)
            want = base64.urlsafe_b64encode(hmac.new(self.secret, raw.encode(), hashlib.sha256).digest()).rstrip(b"=").decode()
            if not hmac.compare_digest(want, mac):
                return None
            payload = json.loads(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)))
            return payload if payload.get("exp", 0) >= time.time() else None
        except Exception:  # noqa: BLE001
            return None


class FilesystemStore:
    backend = "fs"

    def __init__(self, root: str, signing: SigningKey, public_base: str):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.signing, self.public_base = signing, public_base.rstrip("/")

    def path(self, key: str) -> Path:
        p = (self.root / key).resolve()
        if self.root not in p.parents:
            raise ValueError("invalid object key")
        return p

    def presign_put(self, key: str, content_type: str, expires: int = 300) -> str:
        t = self.signing.sign({"k": key, "m": "PUT", "ct": content_type, "exp": int(time.time()) + expires})
        return f"{self.public_base}/storage/objects/{t}"

    def presign_get(self, key: str, filename: str, expires: int = 60) -> str:
        t = self.signing.sign({"k": key, "m": "GET", "fn": filename, "exp": int(time.time()) + expires})
        return f"{self.public_base}/storage/objects/{t}"

    def write(self, key: str, data: bytes) -> None:
        p = self.path(key)
        if p.exists():  # write-once: an evidence object is never replaced
            raise FileExistsError(key)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(p.suffix + ".part")
        tmp.write_bytes(data)
        tmp.rename(p)

    def read(self, key: str) -> bytes | None:
        p = self.path(key)
        return p.read_bytes() if p.exists() else None

    def stat_and_hash(self, key: str) -> ObjectInfo | None:
        p = self.path(key)
        if not p.exists():
            return None
        h = hashlib.sha256()
        with p.open("rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
        return ObjectInfo(p.stat().st_size, h.hexdigest())

    def delete(self, key: str) -> None:
        p = self.path(key)
        if p.exists():
            p.unlink()

    def lock(self, key: str, retain_until: datetime, legal_hold: bool) -> bool:
        return False  # a filesystem cannot enforce WORM; reported, never faked

    def object_lock_supported(self) -> bool:
        return False


class S3Store:
    backend = "s3"

    def __init__(self, bucket: str, endpoint: str | None, region: str):
        import boto3
        from botocore.config import Config
        self.bucket = bucket
        self.client = boto3.client("s3", endpoint_url=endpoint or None, region_name=region,
                                   config=Config(signature_version="s3v4", s3={"addressing_style": "path"}))
        self._lock_verified: bool | None = None

    def presign_put(self, key: str, content_type: str, expires: int = 300) -> str:
        return self.client.generate_presigned_url("put_object", Params={"Bucket": self.bucket, "Key": key, "ContentType": content_type},
                                                  ExpiresIn=expires)

    def presign_get(self, key: str, filename: str, expires: int = 60) -> str:
        return self.client.generate_presigned_url("get_object", ExpiresIn=expires, Params={
            "Bucket": self.bucket, "Key": key, "ResponseContentDisposition": f'attachment; filename="{filename}"'})

    def stat_and_hash(self, key: str) -> ObjectInfo | None:
        try:
            obj = self.client.get_object(Bucket=self.bucket, Key=key)
        except self.client.exceptions.NoSuchKey:
            return None
        h = hashlib.sha256()
        size = 0
        for chunk in obj["Body"].iter_chunks(1 << 20):
            h.update(chunk)
            size += len(chunk)
        return ObjectInfo(size, h.hexdigest())

    def delete(self, key: str) -> None:
        self.client.delete_object(Bucket=self.bucket, Key=key)

    def verify_object_lock(self) -> bool:
        try:
            cfg = self.client.get_object_lock_configuration(Bucket=self.bucket)
            self._lock_verified = cfg.get("ObjectLockConfiguration", {}).get("ObjectLockEnabled") == "Enabled"
        except Exception:  # noqa: BLE001
            self._lock_verified = False
        return self._lock_verified

    def object_lock_supported(self) -> bool:
        return self._lock_verified if self._lock_verified is not None else self.verify_object_lock()

    def lock(self, key: str, retain_until: datetime, legal_hold: bool) -> bool:
        if not self.object_lock_supported():
            return False
        self.client.put_object_retention(Bucket=self.bucket, Key=key,
                                         Retention={"Mode": "COMPLIANCE", "RetainUntilDate": retain_until})
        if legal_hold:
            self.client.put_object_legal_hold(Bucket=self.bucket, Key=key, LegalHold={"Status": "ON"})
        return True


def make_store(settings) -> ObjectStore:
    signing = SigningKey(settings.storage_signing_key)
    if settings.storage_backend == "s3":
        return S3Store(settings.evidence_bucket, settings.s3_endpoint, settings.s3_region)
    return FilesystemStore(settings.storage_fs_root, signing, settings.public_base_url)


def evidence_key(site_code: str, camera_code: str, code: str, mime: str, captured: datetime) -> str:
    ext = {"image/jpeg": "jpg", "image/png": "png", "video/mp4": "mp4"}[mime]
    return f"{site_code}/{camera_code}/{captured:%Y/%m/%d}/{code}.{ext}"


def env_bool(name: str) -> bool:
    return os.environ.get(name, "").lower() in {"1", "true", "yes"}
