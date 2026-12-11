"""RFC 9457 problem details and the SQLSTATE -> HTTP mapping from ADR 0003."""
from __future__ import annotations

from typing import Any

from fastapi import Request
from fastapi.responses import JSONResponse
from sqlalchemy.exc import DBAPIError

from ibvap.common.logging import request_id_var

SQLSTATE_HTTP = {
    "IB001": (409, "Illegal status transition"),
    "IB002": (409, "Immutable field"),
    "IB003": (500, "Append-only violation"),
    "IB004": (409, "Legal hold in force"),
    "IB403": (403, "Permission denied"),
    "42501": (403, "Permission denied"),
    "IB409": (412, "Version conflict"),
    "IB422": (422, "Business rule violated"),
    "23514": (422, "Validation failed"),
    "23505": (409, "Duplicate"),
    "23503": (422, "Missing reference"),
    "22P02": (422, "Invalid value"),
    "22023": (422, "Invalid value"),
    "P0002": (404, "Not found"),
}


class Problem(Exception):
    def __init__(self, status: int, title: str, detail: str | None = None, code: str | None = None, headers: dict | None = None):
        super().__init__(detail or title)
        self.status, self.title, self.detail, self.code, self.headers = status, title, detail, code, headers


def problem_response(status: int, title: str, detail: str | None = None, code: str | None = None,
                     headers: dict | None = None, instance: str | None = None) -> JSONResponse:
    body: dict[str, Any] = {"type": "about:blank", "title": title, "status": status}
    if detail:
        body["detail"] = detail
    if code:
        body["code"] = code
    if instance:
        body["instance"] = instance
    rid = request_id_var.get()
    if rid:
        body["requestId"] = rid
    return JSONResponse(body, status_code=status, media_type="application/problem+json", headers=headers)


def sqlstate_of(exc: BaseException) -> str | None:
    for candidate in (getattr(exc, "orig", None), exc, getattr(exc, "__cause__", None)):
        state = getattr(candidate, "sqlstate", None) or getattr(candidate, "pgcode", None)
        if state:
            return state
        inner = getattr(candidate, "__cause__", None)
        if inner is not None and getattr(inner, "sqlstate", None):
            return inner.sqlstate
    return None


def db_message(exc: BaseException) -> str:
    orig = getattr(exc, "orig", exc)
    msg = str(orig).split("\n")[0]
    return msg.replace("<class 'asyncpg.exceptions.", "").strip()


async def problem_handler(request: Request, exc: Problem) -> JSONResponse:
    return problem_response(exc.status, exc.title, exc.detail, exc.code, exc.headers, request.url.path)


async def db_error_handler(request: Request, exc: DBAPIError) -> JSONResponse:
    state = sqlstate_of(exc)
    status, title = SQLSTATE_HTTP.get(state or "", (500, "Database error"))
    # Never echo internal details for 5xx.
    detail = db_message(exc) if status < 500 else None
    return problem_response(status, title, detail, state, instance=request.url.path)
