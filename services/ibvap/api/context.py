"""Per-request context: authenticate, then run the handler inside one actor-bound transaction.

    @router.get(...)
    async def handler(c: Ctx = Depends(user("alerts.read"))):
        async with c.tx() as db:
            ...

Authentication (token or gateway checks) happens in the dependency. The database work
(resolve roles, check the operation's permission, run the handler) happens in ONE
transaction inside c.tx(), committed when the block exits successfully."""
from __future__ import annotations

import hashlib
import uuid
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator, Callable

from fastapi import Request

from ibvap.api.auth import bearer_token, edge_fingerprint, user_actor
from ibvap.api.db import SYSTEM, Actor, Db, transaction
from ibvap.api.errors import Problem
from ibvap.common.logging import request_id_var

# Pseudo-permissions from the contract that are not database permissions.
AUTHENTICATED = "authenticated"


class Ctx:
    def __init__(self, request: Request, kind: str, permission: str, claims: dict | None = None, fingerprint: str | None = None):
        self.request = request
        self.app = request.app
        self.kind = kind
        self.permission = permission
        self.claims = claims or {}
        self.fingerprint = fingerprint
        self.actor: Actor | None = None

    @property
    def request_id(self) -> str:
        return request_id_var.get() or ""

    @property
    def ip(self) -> str:
        return self.request.client.host if self.request.client else ""

    @asynccontextmanager
    async def tx(self) -> AsyncIterator[Db]:
        engine = self.app.state.engine
        ua = self.request.headers.get("user-agent", "")
        async with transaction(engine, SYSTEM, self.request_id, self.ip, ua) as db:
            if self.kind == "user":
                c = self.claims
                row = await db.one("select * from ibvap.resolve_login(:iss, :sub, :email, :name)",
                                   iss=c["iss"], sub=c["sub"], email=c.get("email") or f"{c['sub']}@unknown.invalid",
                                   name=c.get("name") or c.get("preferred_username") or c["sub"])
                actor = user_actor(row, c)
                if self.permission != AUTHENTICATED and not actor.can(self.permission):
                    raise Problem(403, "Forbidden", f"permission {self.permission} required", "IB403")
            else:
                row = await db.one("select * from ibvap.resolve_edge(:fp)", fp=self.fingerprint)
                if row is None or row["status"] == "REVOKED":
                    raise Problem(401, "Unauthorized", "unknown or revoked edge node")
                actor = Actor("EDGE", row["edge_node_id"], site_ids=(row["site_id"],))
            await db.set_actor(actor, self.request_id, self.ip, ua)
            self.actor = actor
            yield db


def user(permission: str) -> Callable[[Request], Any]:
    async def dependency(request: Request) -> Ctx:
        claims = await request.app.state.authenticator.verify_token(bearer_token(request))
        return Ctx(request, "user", permission, claims=claims)
    dependency.__name__ = f"user_{permission.replace('.', '_')}"
    return dependency


def edge() -> Callable[[Request], Any]:
    async def dependency(request: Request) -> Ctx:
        return Ctx(request, "edge", "edge.node", fingerprint=edge_fingerprint(request, request.app.state.settings))
    return dependency


# ---------------------------------------------------------------------------
# Idempotency for operator writes (ibvap.api_idempotency_keys)
# ---------------------------------------------------------------------------

def fingerprint_request(method: str, path: str, body: bytes) -> str:
    return hashlib.sha256(method.encode() + b" " + path.encode() + b"\n" + body).hexdigest()


async def idempotency_begin(db: Db, c: Ctx, key: str | None) -> dict | None:
    """Returns a stored response to replay, or None to proceed. Raises on key misuse."""
    if not key:
        return None
    if not 8 <= len(key) <= 200:
        raise Problem(400, "Bad request", "Idempotency-Key must be 8-200 characters")
    fp = fingerprint_request(c.request.method, c.request.url.path, await c.request.body())
    inserted = await db.val(
        "insert into ibvap.api_idempotency_keys (actor_id, key, request_fingerprint) values (:a, :k, :f) "
        "on conflict (actor_id, key) do nothing returning 1", a=c.actor.id, k=key, f=fp)
    if inserted:
        c.request.state.idempotency = (key, fp)
        return None
    row = await db.one("select request_fingerprint, status_code, response from ibvap.api_idempotency_keys "
                       "where actor_id = :a and key = :k and expires_at > now()", a=c.actor.id, k=key)
    if row is None:
        raise Problem(409, "Conflict", "Idempotency-Key expired; use a new key")
    if row["request_fingerprint"].strip() != fp:
        raise Problem(422, "Idempotency-Key reused", "the key was used for a different request")
    if row["status_code"] is None:
        raise Problem(409, "Conflict", "a request with this Idempotency-Key is still in progress")
    return {"status": row["status_code"], "body": row["response"]}


async def idempotency_store(db: Db, c: Ctx, status: int, body: Any) -> None:
    pending = getattr(c.request.state, "idempotency", None)
    if pending:
        await db.exec("update ibvap.api_idempotency_keys set status_code = :s, response = cast(:b as jsonb) "
                      "where actor_id = :a and key = :k", s=status, b=_json(body), a=c.actor.id, k=pending[0])


def _json(body: Any) -> str:
    import json
    return json.dumps(body, default=str)


def new_request_id() -> str:
    return uuid.uuid4().hex
