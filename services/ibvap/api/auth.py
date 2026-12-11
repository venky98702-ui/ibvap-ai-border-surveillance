"""Authentication.

Operators: Keycloak (any OIDC provider) access tokens, verified against the issuer's JWKS
(signature, issuer, audience, expiry). Roles and permissions are then resolved from the
DATABASE (ibvap.resolve_login); token role claims are ignored (ADR 0004).

Edge nodes: the edge gateway terminates mutual TLS and forwards the client-certificate
SHA-256 fingerprint plus a shared gateway token. The fingerprint must belong to a
non-revoked edge node."""
from __future__ import annotations

import asyncio
import hmac
import time
from typing import Any

import httpx
import jwt
from fastapi import Request

from ibvap.api.config import Settings
from ibvap.api.db import Actor
from ibvap.api.errors import Problem

ALLOWED_ALGS = ["RS256", "RS384", "RS512", "PS256", "ES256"]


class JwksCache:
    def __init__(self, url: str, ttl: float = 300.0):
        self.url, self.ttl = url, ttl
        self._keys: dict[str, Any] = {}
        self._fetched = 0.0
        self._lock = asyncio.Lock()

    async def _refresh(self) -> None:
        async with httpx.AsyncClient(timeout=5.0) as client:
            r = await client.get(self.url)
            r.raise_for_status()
            keys = {}
            for k in r.json().get("keys", []):
                if k.get("use", "sig") == "sig" and k.get("kid"):
                    keys[k["kid"]] = jwt.PyJWK(k)
            self._keys, self._fetched = keys, time.monotonic()

    async def key(self, kid: str) -> jwt.PyJWK:
        async with self._lock:
            if kid not in self._keys or time.monotonic() - self._fetched > self.ttl:
                # Unknown kid triggers one refresh (key rotation), never more than every 10 s.
                if time.monotonic() - self._fetched > 10 or not self._keys:
                    await self._refresh()
        if kid not in self._keys:
            raise Problem(401, "Unauthorized", "unknown signing key")
        return self._keys[kid]


class Authenticator:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.jwks = JwksCache(settings.jwks_url)

    async def verify_token(self, token: str) -> dict[str, Any]:
        try:
            header = jwt.get_unverified_header(token)
        except jwt.PyJWTError as e:
            raise Problem(401, "Unauthorized", "malformed token") from e
        if header.get("alg") not in ALLOWED_ALGS:
            raise Problem(401, "Unauthorized", "unsupported token algorithm")
        try:
            key = await self.jwks.key(header.get("kid", ""))
        except httpx.HTTPError as e:
            raise Problem(503, "Identity provider unavailable", "could not fetch signing keys") from e
        try:
            return jwt.decode(token, key=key.key, algorithms=[header["alg"]], audience=self.settings.oidc_audience,
                              issuer=self.settings.oidc_issuer, options={"require": ["exp", "iat", "iss", "sub"]},
                              leeway=30)
        except jwt.ExpiredSignatureError as e:
            raise Problem(401, "Unauthorized", "token expired") from e
        except jwt.PyJWTError as e:
            raise Problem(401, "Unauthorized", "invalid token") from e


def bearer_token(request: Request) -> str:
    auth = request.headers.get("authorization", "")
    scheme, _, token = auth.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise Problem(401, "Unauthorized", "missing bearer token", headers={"WWW-Authenticate": "Bearer"})
    return token.strip()


def edge_fingerprint(request: Request, settings: Settings) -> str:
    token = request.headers.get("x-edge-gateway-token", "")
    if not settings.edge_gateway_token or not hmac.compare_digest(token, settings.edge_gateway_token):
        raise Problem(401, "Unauthorized", "edge requests must come through the mTLS gateway")
    fp = request.headers.get(settings.edge_fingerprint_header, "").replace(":", "").lower()
    if len(fp) != 64 or any(c not in "0123456789abcdef" for c in fp):
        raise Problem(401, "Unauthorized", "missing client certificate fingerprint")
    return fp


def user_actor(row: dict[str, Any], claims: dict[str, Any]) -> Actor:
    if not row["active"]:
        raise Problem(403, "Forbidden", "account is deactivated")
    return Actor("USER", row["user_id"], frozenset(row["permissions"]), tuple(row["roles"]), tuple(row["site_ids"]),
                 claims.get("email"), claims.get("name") or claims.get("preferred_username"))
