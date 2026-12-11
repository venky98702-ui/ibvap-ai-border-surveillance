"""Signed object URLs for the filesystem storage backend (development). S3 backends use the
provider's own presigned URLs and never reach these routes."""
from __future__ import annotations

import hashlib

from fastapi import APIRouter, Request
from fastapi.responses import Response

from ibvap.api.errors import Problem
from ibvap.api.storage import FilesystemStore

router = APIRouter()
MAX_BYTES = 524_288_000


@router.put("/storage/objects/{token}")
async def put_object(token: str, request: Request):
    store = request.app.state.store
    if not isinstance(store, FilesystemStore):
        raise Problem(404, "Not found")
    claims = store.signing.verify(token)
    if not claims or claims.get("m") != "PUT":
        raise Problem(403, "Forbidden", "invalid or expired upload URL")
    if request.headers.get("content-type", "").split(";")[0] != claims["ct"]:
        raise Problem(400, "Bad request", "content type does not match the upload URL")
    path = store.path(claims["k"])
    if path.exists():
        raise Problem(409, "Conflict", "object already uploaded (write-once)")
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".part")
    size, h = 0, hashlib.sha256()
    with tmp.open("wb") as f:
        async for chunk in request.stream():
            size += len(chunk)
            if size > MAX_BYTES:
                tmp.unlink(missing_ok=True)
                raise Problem(413, "Too large")
            h.update(chunk)
            f.write(chunk)
    tmp.rename(path)
    return Response(status_code=200, headers={"x-ibvap-sha256": h.hexdigest()})


@router.get("/storage/objects/{token}")
async def get_object(token: str, request: Request):
    store = request.app.state.store
    if not isinstance(store, FilesystemStore):
        raise Problem(404, "Not found")
    claims = store.signing.verify(token)
    if not claims or claims.get("m") != "GET":
        raise Problem(403, "Forbidden", "invalid or expired download URL")
    data = store.read(claims["k"])
    if data is None:
        raise Problem(410, "Gone", "object no longer exists")
    ext = claims["k"].rsplit(".", 1)[-1]
    mime = {"jpg": "image/jpeg", "png": "image/png", "mp4": "video/mp4"}.get(ext, "application/octet-stream")
    return Response(data, media_type=mime, headers={"Content-Disposition": f'attachment; filename="{claims["fn"]}"',
                                                     "Cache-Control": "no-store"})
