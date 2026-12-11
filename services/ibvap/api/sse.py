"""Server-Sent Events hub.

One LISTEN connection receives small NOTIFY payloads (migration 0008). Each subscriber
re-reads the entity in a short transaction AS ITSELF, so row-level security decides what it
may see. Event ids are a per-process sequence; a ring buffer lets a reconnecting client
resume with Last-Event-ID (deploy SSE with sticky sessions when running several API replicas).

Console alert delivery: an alert_deliveries row with channel CONSOLE and recipient = a user
id is marked DELIVERED only after the event was written to one of that user's open streams.
"""
from __future__ import annotations

import asyncio
import collections
import itertools
import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

import asyncpg

from ibvap.api import queries, serializers as S
from ibvap.api.db import SYSTEM, Actor, transaction

log = logging.getLogger("ibvap.sse")


@dataclass(eq=False)
class Subscriber:
    actor: Actor
    expires_at: float
    queue: asyncio.Queue = field(default_factory=lambda: asyncio.Queue(maxsize=2000))
    visible_tracks: dict[str, float] = field(default_factory=dict)


class Hub:
    def __init__(self, engine, dsn: str):
        self.engine, self.dsn = engine, dsn
        self.subscribers: set[Subscriber] = set()
        self.seq = itertools.count(1)
        self.ring: collections.deque[tuple[int, dict]] = collections.deque(maxlen=2000)
        self._task: asyncio.Task | None = None
        self._conn: asyncpg.Connection | None = None
        self.connected = asyncio.Event()

    # --- lifecycle -------------------------------------------------------------
    async def start(self) -> None:
        self._task = asyncio.create_task(self._listen_forever(), name="sse-listen")

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
        if self._conn:
            await self._conn.close()

    async def _listen_forever(self) -> None:
        delay = 1.0
        while True:
            try:
                self._conn = await asyncpg.connect(self.dsn.replace("postgresql+asyncpg://", "postgresql://"))
                await self._conn.add_listener("ibvap_events", self._on_notify)
                self.connected.set()
                delay = 1.0
                while not self._conn.is_closed():
                    await asyncio.sleep(5)
            except asyncio.CancelledError:
                raise
            except Exception as e:  # noqa: BLE001
                log.warning("LISTEN connection lost: %s", e)
            self.connected.clear()
            await asyncio.sleep(delay)
            delay = min(delay * 2, 30)

    def _on_notify(self, _conn, _pid, _channel, payload: str) -> None:
        try:
            msg = json.loads(payload)
        except ValueError:
            return
        seq = next(self.seq)
        self.ring.append((seq, msg))
        for sub in list(self.subscribers):
            try:
                sub.queue.put_nowait((seq, msg))
            except asyncio.QueueFull:
                log.warning("SSE subscriber queue full; dropping slow client")
                self.subscribers.discard(sub)

    # --- subscription ----------------------------------------------------------
    def subscribe(self, actor: Actor, expires_at: float, last_event_id: int | None) -> Subscriber:
        sub = Subscriber(actor, expires_at)
        if last_event_id is not None:
            for seq, msg in self.ring:
                if seq > last_event_id:
                    sub.queue.put_nowait((seq, msg))
        self.subscribers.add(sub)
        return sub

    def unsubscribe(self, sub: Subscriber) -> None:
        self.subscribers.discard(sub)

    # --- rendering -------------------------------------------------------------
    async def render(self, sub: Subscriber, msg: dict) -> tuple[str, dict] | None:
        """Turn a NOTIFY payload into (event, data) visible to this subscriber, or None."""
        t = msg.get("t")
        async with transaction(self.engine, sub.actor) as db:
            if t == "alerts":
                row = await db.one(queries.ALERT_SELECT + " where a.id = :id", id=msg["id"])
                return (f"alert.{'created' if msg['op'] == 'insert' else 'updated'}", {"alert": S.alert(row)}) if row else None
            if t == "incidents":
                row = await db.one(queries.INCIDENT_SELECT + " where i.id = :id", id=msg["id"])
                return (f"incident.{'created' if msg['op'] == 'insert' else 'updated'}", {"incident": S.incident(row)}) if row else None
            if t == "tracks":
                row = await db.one(queries.TRACK_SELECT + " where t.id = :id", id=msg["id"])
                return ("track.updated", {"track": S.track(row)}) if row else None
            if t == "track_observations":
                tid = msg["track"]
                if sub.visible_tracks.get(tid, 0) < time.monotonic():
                    if not await db.val("select 1 from ibvap.tracks where id = :id", id=tid):
                        return None
                    sub.visible_tracks[tid] = time.monotonic() + 60
                return ("track.observation", {"trackId": tid, "observation": {
                    "observedAt": msg["at"], "bbox": msg["bbox"], "confidence": msg["confidence"], "zoneId": msg.get("zone")}})
            if t == "camera_health_events":
                if not await db.val("select 1 from ibvap.cameras where id = :id", id=msg["camera"]):
                    return None
                return ("camera.health", {"health": {"cameraId": msg["camera"], "status": msg["status"], "occurredAt": msg["at"]}})
            if t == "alert_deliveries":
                row = await db.one("select d.*, a.id as aid from ibvap.alert_deliveries d join ibvap.alerts a on a.id = d.alert_id "
                                   "where d.id = :id", id=msg["id"])
                return ("alert.delivery", {"alertId": str(row["aid"]), "delivery": S.delivery(row)}) if row else None
            if t == "edge_nodes":
                if not sub.actor.can("system.read"):
                    return None
                faulty = msg.get("status") in ("OFFLINE", "DEGRADED", "REVOKED")
                return ("system.fault" if faulty else "system.recovered",
                        {"faultId": f"edge:{msg['id']}", "label": f"Edge node {msg.get('status', '').lower()}"})
        return None

    # --- console delivery ------------------------------------------------------
    async def pending_console_deliveries(self, user_id: UUID) -> list[dict]:
        async with transaction(self.engine, SYSTEM) as db:
            return await db.all("select d.id, d.alert_id from ibvap.alert_deliveries d where d.channel = 'CONSOLE' "
                                "and d.recipient = :u and d.status in ('QUEUED', 'SENDING') order by d.created_at", u=str(user_id))

    async def console_payload(self, sub: Subscriber, alert_id: Any, delivery_id: Any) -> dict | None:
        async with transaction(self.engine, sub.actor) as db:
            row = await db.one(queries.ALERT_SELECT + " where a.id = :id", id=alert_id)
        return {"alert": S.alert(row), "deliveryId": str(delivery_id)} if row else None

    async def mark_delivered(self, delivery_id: Any) -> None:
        async with transaction(self.engine, SYSTEM) as db:
            await db.exec("update ibvap.alert_deliveries set status = 'DELIVERED', delivered_at = now(), "
                          "attempts = attempts + 1 where id = :id and status <> 'DELIVERED'", id=delivery_id)


def frame(event: str, data: dict, event_id: int | None = None) -> bytes:
    body = json.dumps({"event": event, **data}, default=str)
    head = f"id: {event_id}\n" if event_id is not None else ""
    return f"{head}event: {event}\ndata: {body}\n\n".encode()
