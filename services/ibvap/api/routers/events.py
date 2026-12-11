"""GET /v1/events/stream - Server-Sent Events (see ibvap.api.sse)."""
from __future__ import annotations

import asyncio
import time

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse

from ibvap.api.context import Ctx, user
from ibvap.api.sse import frame

router = APIRouter(prefix="/v1/events")
KEEPALIVE_SECONDS = 15


@router.get("/stream")
async def stream(request: Request, c: Ctx = Depends(user("authenticated"))):
    async with c.tx():
        actor = c.actor
    hub = request.app.state.hub
    last = request.headers.get("last-event-id")
    sub = hub.subscribe(actor, float(c.claims.get("exp", time.time() + 300)), int(last) if last and last.isdigit() else None)

    async def generator():
        try:
            yield b"retry: 3000\n\n"
            # Console deliveries queued while this operator was offline.
            for d in await hub.pending_console_deliveries(actor.id):
                payload = await hub.console_payload(sub, d["alert_id"], d["id"])
                if payload:
                    yield frame("alert.broadcast", payload)
                    await hub.mark_delivered(d["id"])
            while True:
                if await request.is_disconnected():
                    break
                if time.time() >= sub.expires_at:
                    yield frame("session.expired", {"detail": "token expired; reconnect with a fresh token"})
                    break
                try:
                    seq, msg = await asyncio.wait_for(sub.queue.get(), timeout=KEEPALIVE_SECONDS)
                except asyncio.TimeoutError:
                    yield b": keepalive\n\n"
                    continue
                rendered = await hub.render(sub, msg)
                if rendered:
                    yield frame(rendered[0], rendered[1], seq)
                if msg.get("t") == "alert_deliveries" and msg.get("op") == "insert":
                    for d in await hub.pending_console_deliveries(actor.id):
                        payload = await hub.console_payload(sub, d["alert_id"], d["id"])
                        if payload:
                            yield frame("alert.broadcast", payload)
                            await hub.mark_delivered(d["id"])
        finally:
            hub.unsubscribe(sub)

    return StreamingResponse(generator(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no", "Connection": "keep-alive"})
