"""Probes and metrics (no authentication; expose /metrics only on the internal network)."""
from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.responses import PlainTextResponse
from sqlalchemy import text

from ibvap.api.routers._util import json

router = APIRouter()


@router.get("/healthz")
async def healthz():
    return json({"status": "ok"})


@router.get("/readyz")
async def readyz(request: Request):
    from ibvap.common.migrate import latest_version
    checks = {}
    try:
        async with request.app.state.engine.connect() as conn:
            current = (await conn.execute(text("select max(version) from ibvap_meta.schema_migrations"))).scalar()
        checks["database"] = "ok"
        checks["migrations"] = "ok" if current == latest_version() else f"database at {current}, code expects {latest_version()}"
    except Exception as e:  # noqa: BLE001
        checks["database"] = f"down: {type(e).__name__}"
    checks["listen"] = "ok" if request.app.state.hub.connected.is_set() else "connecting"
    ready = all(v == "ok" for v in checks.values())
    return json({"status": "ready" if ready else "not ready", "checks": checks}, 200 if ready else 503)


@router.get("/metrics")
async def metrics(request: Request):
    m = request.app.state.metrics
    lines = ["# TYPE ibvap_http_requests_total counter"]
    for (method, status), n in sorted(m["requests"].items()):
        lines.append(f'ibvap_http_requests_total{{method="{method}",status="{status}"}} {n}')
    lines += ["# TYPE ibvap_sse_subscribers gauge", f"ibvap_sse_subscribers {len(request.app.state.hub.subscribers)}",
              "# TYPE ibvap_rate_limited_total counter", f"ibvap_rate_limited_total {m['rate_limited']}"]
    return PlainTextResponse("\n".join(lines) + "\n")
