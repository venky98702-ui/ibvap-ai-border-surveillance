"""Test harness: real PostgreSQL 16 (pgserver), real uvicorn, RS256 tokens, contract validation.

* Migrations run as a NON-superuser schema owner (ibvap_owner), as in production.
* The API connects as ibvap_api (LOGIN, member of ibvap_app): RLS applies to every request.
* Every HTTP response is validated against contracts/openapi.yaml.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import socket
import tempfile
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import urlparse, urlunparse

import asyncpg
import httpx
import jwt
import pgserver
import pytest
import uvicorn
from cryptography.hazmat.primitives.asymmetric import rsa
from openapi_core import OpenAPI
from openapi_core.testing import MockRequest, MockResponse

from ibvap.common.migrate import migrate_up, seed_demo

ROOT = Path(__file__).resolve().parents[2]
ISSUER = "https://keycloak.demo.invalid/realms/ibvap"   # matches db/seed/demo_seed.sql
AUDIENCE = "ibvap-api"
GATEWAY_TOKEN = "test-gateway-token-0123456789abcdef0123456789"
EDGE_FP = "a" * 64
SPEC_SERVER = "https://ibvap-api.example.invalid"

DEMO = {
    "admin": "00000000-0000-4000-8000-000000000a01", "commander": "00000000-0000-4000-8000-000000000c01",
    "operator": "00000000-0000-4000-8000-000000000001", "analyst": "00000000-0000-4000-8000-000000000e01",
    "siteA04": "00000000-0000-4000-8000-00000000a004", "siteF00": "00000000-0000-4000-8000-00000000f000",
    "cam01": "00000000-0000-4000-8000-0000000ca001", "cam06": "00000000-0000-4000-8000-0000000ca006",
    "alertA1": "00000000-0000-4000-8000-0000000a1e01", "alertA2": "00000000-0000-4000-8000-0000000a1e02",
    "alertA4": "00000000-0000-4000-8000-0000000a1e04", "zoneRestricted": "00000000-0000-4000-8000-0000000020e3",
    "edgeNode": "00000000-0000-4000-8000-0000000ed9e1", "edgeCam": "00000000-0000-4000-8000-0000000ca050",
}


def _with_user(uri: str, user: str, password: str, db: str) -> str:
    u = urlparse(uri)
    return urlunparse(u._replace(netloc=f"{user}:{password}@{u.hostname or ''}" + (f":{u.port}" if u.port else ""), path=f"/{db}"))


@pytest.fixture(scope="session")
def pg():
    data = tempfile.mkdtemp(prefix="ibvap-pg-")
    srv = pgserver.get_server(data, cleanup_mode="stop")
    srv.psql("create role ibvap_owner login createrole password 'owner-pw';")
    srv.psql("create database ibvap owner ibvap_owner;")
    base = srv.get_uri()
    owner = _with_user(base, "ibvap_owner", "owner-pw", "ibvap")

    async def setup():
        conn = await asyncpg.connect(owner)
        await migrate_up(conn)
        await seed_demo(conn)
        # A LIVE camera on a registered edge node for ingest tests.
        await conn.execute("""select set_config('ibvap.actor_type','SYSTEM',false);
          insert into ibvap.edge_nodes (id, site_id, name, cert_fingerprint) values ($1, $2, 'edge-a04-test', $3)""".replace("$1", f"'{DEMO['edgeNode']}'")
                           .replace("$2", f"'{DEMO['siteA04']}'").replace("$3", f"'{EDGE_FP}'"))
        await conn.execute(f"""insert into ibvap.cameras (id, code, site_id, edge_node_id, name, type, mode, stream_kind, stream_secret_ref, nominal_fps)
          values ('{DEMO['edgeCam']}', 'CAM-50', '{DEMO['siteA04']}', '{DEMO['edgeNode']}', 'TEST LIVE', 'RGB', 'LIVE', 'RTSP', 'cams/a04/cam50', 25)""")
        await conn.execute(f"""insert into ibvap.zones (id, camera_id, name, type, polygon, risk_weight, loiter_seconds)
          values ('00000000-0000-4000-8000-0000000020f1', '{DEMO['edgeCam']}', 'CAM50 RESTRICTED', 'RESTRICTED',
          '[{{"x":0.6,"y":0}},{{"x":1,"y":0}},{{"x":1,"y":1}},{{"x":0.6,"y":1}}]', 8, 10)""")
        await conn.close()
    asyncio.run(setup())
    srv.psql("create role ibvap_api login password 'api-pw' in role ibvap_app;")
    yield {"server": srv, "owner": owner, "api": _with_user(base, "ibvap_api", "api-pw", "ibvap"), "data": data}
    srv.cleanup()


@pytest.fixture(scope="session")
def keypair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
    jwk.update({"kid": "test-key", "use": "sig", "alg": "RS256"})
    return key, jwk


def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


@pytest.fixture(scope="session")
def server(pg, keypair, tmp_path_factory):
    """Real uvicorn running the API, plus a tiny JWKS endpoint (same process, separate port)."""
    key, jwk = keypair
    jwks_port, api_port = _free_port(), _free_port()
    from fastapi import FastAPI
    jwks_app = FastAPI()
    jwks_app.get("/certs")(lambda: {"keys": [jwk]})
    storage = tmp_path_factory.mktemp("objects")
    os.environ.update({
        "IBVAP_ENV": "test", "IBVAP_NO_AUTOAPP": "1", "DATABASE_URL": pg["api"], "OIDC_ISSUER": ISSUER, "OIDC_AUDIENCE": AUDIENCE,
        "OIDC_JWKS_URL": f"http://127.0.0.1:{jwks_port}/certs", "STORAGE_BACKEND": "fs", "STORAGE_FS_ROOT": str(storage),
        "STORAGE_SIGNING_KEY": "test-signing-key-0123456789abcdef0123456789", "PUBLIC_BASE_URL": f"http://127.0.0.1:{api_port}",
        "EDGE_GATEWAY_TOKEN": GATEWAY_TOKEN, "CORS_ORIGINS": "http://127.0.0.1:8443", "MEDIAMTX_WHEP_BASE": "http://127.0.0.1:8889",
        "ALERT_WEBHOOK_TARGETS": "", "RATE_LIMIT_PER_MINUTE": "100000", "LOG_LEVEL": "WARNING",
    })
    from ibvap.api.main import create_app
    app = create_app()
    servers = [uvicorn.Server(uvicorn.Config(jwks_app, port=jwks_port, log_level="warning")),
               uvicorn.Server(uvicorn.Config(app, port=api_port, log_level="warning"))]
    threads = [threading.Thread(target=s.run, daemon=True) for s in servers]
    for t in threads:
        t.start()
    for s in servers:
        for _ in range(200):
            if s.started:
                break
            time.sleep(0.05)
    for _ in range(100):
        if httpx.get(f"http://127.0.0.1:{api_port}/readyz").status_code == 200:
            break
        time.sleep(0.1)
    yield {"base": f"http://127.0.0.1:{api_port}", "app": app, "storage": storage}
    for s in servers:
        s.should_exit = True


@pytest.fixture(scope="session")
def token(keypair):
    key, _ = keypair

    def make(subject: str, **over) -> str:
        now = int(time.time())
        claims = {"iss": ISSUER, "aud": AUDIENCE, "sub": subject, "iat": now, "exp": now + 600,
                  "email": f"{subject}@ibvap.demo", "name": subject.replace("-", " ").title()}
        claims.update(over)
        return jwt.encode(claims, key, algorithm="RS256", headers={"kid": "test-key"})
    return make


@pytest.fixture(scope="session")
def spec():
    from openapi_core import Config
    import json as _json
    cfg = Config(extra_media_type_deserializers={"application/problem+json": _json.loads})
    return OpenAPI.from_file_path(str(ROOT / "contracts" / "openapi.yaml"), config=cfg)


class ContractClient:
    """httpx client that validates every response against the OpenAPI contract."""

    def __init__(self, base: str, spec, auth: str | None = None, headers: dict | None = None):
        self.base, self.spec = base, spec
        self.headers = {"authorization": f"Bearer {auth}"} if auth else {}
        self.headers.update(headers or {})
        self.client = httpx.AsyncClient(base_url=base, timeout=30)
        self.validated = 0

    async def request(self, method: str, path: str, validate: bool = True, **kw) -> httpx.Response:
        headers = {**self.headers, **kw.pop("headers", {})}
        r = await self.client.request(method, path, headers=headers, **kw)
        if validate:
            self.check(method, path, r)
        return r

    def check(self, method: str, path: str, r: httpx.Response) -> None:
        url = httpx.URL(path)
        req = MockRequest(SPEC_SERVER, method.lower(), url.path, args=dict(url.params),
                          headers={k: v for k, v in r.request.headers.items()})
        ct = r.headers.get("content-type", "application/json").split(";")[0]
        data = r.content if r.content else b""
        resp = MockResponse(data, status_code=r.status_code, content_type=ct, headers=dict(r.headers))
        self.spec.validate_response(req, resp)
        self.validated += 1

    async def get(self, path, **kw): return await self.request("GET", path, **kw)
    async def post(self, path, **kw): return await self.request("POST", path, **kw)
    async def put(self, path, **kw): return await self.request("PUT", path, **kw)
    async def patch(self, path, **kw): return await self.request("PATCH", path, **kw)

    async def close(self):
        await self.client.aclose()


@pytest.fixture
async def as_role(server, spec, token):
    clients = []

    def make(role: str | None = None, subject: str | None = None, **claims) -> ContractClient:
        sub = subject or f"demo-{role}"
        c = ContractClient(server["base"], spec, token(sub, **claims))
        clients.append(c)
        return c
    yield make
    for c in clients:
        await c.close()


@pytest.fixture
async def edge_client(server, spec):
    c = ContractClient(server["base"], spec, headers={"x-edge-gateway-token": GATEWAY_TOKEN, "x-client-cert-sha256": EDGE_FP})
    yield c
    await c.close()


def etag(r: httpx.Response) -> str:
    return r.headers["etag"]


def new_key() -> str:
    return uuid.uuid4().hex


def sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()
