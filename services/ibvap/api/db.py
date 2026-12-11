"""Database access. Every request runs in ONE transaction as ibvap_app with the actor context
set (ADR 0004), so RLS, workflow triggers and audit attribution always apply."""
from __future__ import annotations

import json
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any, AsyncIterator
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine


@dataclass(frozen=True)
class Actor:
    type: str  # USER | EDGE | SYSTEM
    id: UUID | None = None
    permissions: frozenset[str] = field(default_factory=frozenset)
    roles: tuple[str, ...] = ()
    site_ids: tuple[UUID, ...] = ()
    email: str | None = None
    full_name: str | None = None

    def can(self, permission: str) -> bool:
        return self.type == "SYSTEM" or permission in self.permissions


SYSTEM = Actor("SYSTEM")


def to_async_url(url: str) -> str:
    if url.startswith("postgresql://"):
        return "postgresql+asyncpg://" + url[len("postgresql://"):]
    if url.startswith("postgres://"):
        return "postgresql+asyncpg://" + url[len("postgres://"):]
    return url


def make_engine(url: str, **kw) -> AsyncEngine:
    # SQLAlchemy's asyncpg dialect decodes json/jsonb results into Python objects.
    # JSON parameters are always bound as text and cast in SQL (cast(:x as jsonb)).
    return create_async_engine(to_async_url(url), pool_size=kw.pop("pool_size", 10), max_overflow=kw.pop("max_overflow", 10),
                               pool_pre_ping=True,
                               connect_args={"server_settings": {"application_name": kw.pop("app", "ibvap-api")}}, **kw)


class Db:
    """A transaction bound to one actor. Thin helpers over SQLAlchemy Core `text()`."""

    def __init__(self, conn: AsyncConnection):
        self.conn = conn

    async def all(self, sql: str, **params: Any) -> list[dict[str, Any]]:
        res = await self.conn.execute(text(sql), params)
        return [dict(r._mapping) for r in res]

    async def one(self, sql: str, **params: Any) -> dict[str, Any] | None:
        res = await self.conn.execute(text(sql), params)
        row = res.first()
        return dict(row._mapping) if row is not None else None

    async def val(self, sql: str, **params: Any) -> Any:
        res = await self.conn.execute(text(sql), params)
        return res.scalar()

    async def exec(self, sql: str, **params: Any) -> int:
        res = await self.conn.execute(text(sql), params)
        return res.rowcount

    async def set_actor(self, actor: Actor, request_id: str = "", ip: str = "", user_agent: str = "") -> None:
        await self.conn.execute(
            text("select set_config('ibvap.actor_type', :t, true), set_config('ibvap.actor_id', :i, true), "
                 "set_config('ibvap.request_id', :r, true), set_config('ibvap.ip', :ip, true), "
                 "set_config('ibvap.user_agent', :ua, true)"),
            {"t": actor.type, "i": str(actor.id) if actor.id else "", "r": request_id, "ip": ip, "ua": user_agent[:500]},
        )


@asynccontextmanager
async def transaction(engine: AsyncEngine, actor: Actor, request_id: str = "", ip: str = "",
                      user_agent: str = "") -> AsyncIterator[Db]:
    async with engine.connect() as conn:
        async with conn.begin():
            await conn.execute(text("set local role ibvap_app"))
            db = Db(conn)
            await db.set_actor(actor, request_id, ip, user_agent)
            yield db
