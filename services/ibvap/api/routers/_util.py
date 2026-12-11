from __future__ import annotations

import re
from typing import Any

from fastapi import Request
from fastapi.responses import JSONResponse, Response

from ibvap.api.errors import Problem


def if_match(request: Request) -> int:
    raw = request.headers.get("if-match", "")
    m = re.fullmatch(r'\s*(?:W/)?"?(\d+)"?\s*', raw)
    if not m:
        raise Problem(428, "Precondition required", 'send If-Match: "<version>" (the ETag you last saw)')
    return int(m.group(1))


def etag_json(body: dict, status: int = 200, **headers: str) -> JSONResponse:
    h = {"ETag": f'"{body["version"]}"'} if "version" in body else {}
    h.update(headers)
    return JSONResponse(body, status_code=status, headers=h)


def json(body: Any, status: int = 200) -> JSONResponse:
    return JSONResponse(body, status_code=status)


def no_content() -> Response:
    return Response(status_code=204)


def not_found(what: str) -> Problem:
    return Problem(404, "Not found", f"{what} not found or not visible to you", "P0002")


def limit_param(limit: int | None) -> int:
    if limit is None:
        return 50
    if not 1 <= limit <= 200:
        raise Problem(400, "Bad request", "limit must be 1-200")
    return limit
