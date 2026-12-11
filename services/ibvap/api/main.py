"""FastAPI application factory.  uvicorn ibvap.api.main:app"""
from __future__ import annotations

import collections
import logging
import os
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.exc import DBAPIError

from ibvap.api.auth import Authenticator
from ibvap.api.config import Settings
from ibvap.api.context import new_request_id
from ibvap.api.db import make_engine
from ibvap.api.errors import Problem, db_error_handler, problem_handler, problem_response
from ibvap.api.routers import admin, alerts, analytics, core, edge, events, evidence, incidents, ops, storage
from ibvap.api.sse import Hub
from ibvap.api.storage import make_store
from ibvap.common import logging as jlog

log = logging.getLogger("ibvap.api")


class RateLimiter:
    """Token bucket per caller (bearer token subject or client IP). Per instance."""

    def __init__(self, per_minute: int):
        self.rate = per_minute / 60.0
        self.capacity = float(per_minute)
        self.buckets: dict[str, tuple[float, float]] = {}

    def allow(self, key: str) -> bool:
        now = time.monotonic()
        tokens, last = self.buckets.get(key, (self.capacity, now))
        tokens = min(self.capacity, tokens + (now - last) * self.rate)
        if tokens < 1:
            self.buckets[key] = (tokens, now)
            return False
        self.buckets[key] = (tokens - 1, now)
        if len(self.buckets) > 50_000:
            self.buckets.clear()
        return True


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    settings.validate()
    jlog.configure(settings.log_level)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.engine = make_engine(settings.database_url)
        app.state.hub = Hub(app.state.engine, settings.database_url)
        await app.state.hub.start()
        log.info("api started", extra={"fields": {"env": settings.env, "storage": app.state.store.backend}})
        yield
        await app.state.hub.stop()
        await app.state.engine.dispose()

    app = FastAPI(title="IBVAP API", version="1.0.0", lifespan=lifespan, docs_url=None if settings.env == "production" else "/docs",
                  redoc_url=None, openapi_url=None if settings.env == "production" else "/openapi.json")
    app.state.settings = settings
    app.state.authenticator = Authenticator(settings)
    app.state.store = make_store(settings)
    app.state.webhook_targets = [t.strip() for t in os.environ.get("ALERT_WEBHOOK_TARGETS", "").split(",") if t.strip()]
    app.state.metrics = {"requests": collections.Counter(), "rate_limited": 0}
    limiter = RateLimiter(settings.rate_limit_per_minute)

    app.add_exception_handler(Problem, problem_handler)
    app.add_exception_handler(DBAPIError, db_error_handler)

    @app.exception_handler(RequestValidationError)
    async def validation_handler(request: Request, exc: RequestValidationError):
        first = exc.errors()[0] if exc.errors() else {}
        where = ".".join(str(p) for p in first.get("loc", []))
        return problem_response(422 if request.method in ("POST", "PUT", "PATCH") else 400, "Validation failed",
                                f"{where}: {first.get('msg', 'invalid')}"[:300], instance=request.url.path)

    @app.middleware("http")
    async def request_context(request: Request, call_next):
        rid = request.headers.get("x-request-id", "")[:64] or new_request_id()
        token = jlog.request_id_var.set(rid)
        started = time.perf_counter()
        try:
            path = request.url.path
            if path.startswith("/v1/") and not path.startswith("/v1/events/"):
                auth = request.headers.get("authorization", "")
                key = auth[-24:] if auth else (request.client.host if request.client else "?")
                if not limiter.allow(key):
                    app.state.metrics["rate_limited"] += 1
                    return problem_response(429, "Too many requests", "slow down", headers={"Retry-After": "5"}, instance=path)
            response = await call_next(request)
        except Exception:
            log.exception("unhandled error")
            response = problem_response(500, "Internal error", instance=request.url.path)
        finally:
            jlog.request_id_var.reset(token)
        response.headers["X-Request-Id"] = rid
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cache-Control"] = response.headers.get("Cache-Control", "no-store")
        if not request.url.path.startswith(("/docs", "/openapi.json")):
            response.headers["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'"
        if settings.env == "production":
            response.headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
        app.state.metrics["requests"][(request.method, response.status_code)] += 1
        if request.url.path not in ("/healthz", "/readyz", "/metrics"):
            log.info("request", extra={"fields": {"method": request.method, "path": request.url.path, "status": response.status_code,
                                                  "ms": round((time.perf_counter() - started) * 1000, 1)}})
        return response

    app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_credentials=False,
                       allow_methods=["GET", "POST", "PUT", "PATCH"],
                       allow_headers=["Authorization", "Content-Type", "If-Match", "If-None-Match", "Idempotency-Key", "Last-Event-ID",
                                      "X-Request-Id"],
                       expose_headers=["ETag", "X-Request-Id", "Retry-After"], max_age=600)

    for r in (ops.router, core.router, alerts.router, incidents.router, evidence.router, analytics.router, admin.router,
              events.router, edge.router, storage.router):
        app.include_router(r)
    return app


def _app_from_env() -> FastAPI:
    return create_app()


app = None if os.environ.get("IBVAP_NO_AUTOAPP") else (_app_from_env() if os.environ.get("DATABASE_URL") else None)
