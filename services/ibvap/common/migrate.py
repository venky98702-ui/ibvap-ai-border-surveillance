"""Python migration runner. Same rules and bookkeeping as db/scripts/migrate.mjs:
one transaction per migration, SHA-256 checksums recorded in ibvap_meta.schema_migrations,
refuse to run if an applied migration file changed. Both runners are interchangeable.

    python -m ibvap.common.migrate up|down [--to NNNN] [--seed-demo]
Uses DATABASE_MIGRATOR_URL (schema owner)."""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import os
import re
from dataclasses import dataclass
from pathlib import Path

import asyncpg

ROOT = Path(__file__).resolve().parents[3]
MIGRATIONS_DIR = ROOT / "db" / "migrations"
SEED_FILE = ROOT / "db" / "seed" / "demo_seed.sql"

META = """
create schema if not exists ibvap_meta;
create table if not exists ibvap_meta.schema_migrations (
  version text primary key, name text not null, checksum char(64) not null,
  applied_at timestamptz not null default now());"""


@dataclass(frozen=True)
class Migration:
    version: str
    name: str
    file: str
    up: str
    down: str
    checksum: str


def load_migrations(directory: Path = MIGRATIONS_DIR) -> list[Migration]:
    out = []
    for f in sorted(directory.iterdir()):
        if not re.fullmatch(r"\d{4}_[a-z0-9_]+\.sql", f.name) or f.name.endswith(".down.sql"):
            continue
        up = f.read_text("utf-8")
        down_file = f.with_name(f.name.replace(".sql", ".down.sql"))
        if not down_file.exists():
            raise RuntimeError(f"migration {f.name} has no rollback file {down_file.name}")
        version, name = f.stem.split("_", 1)
        out.append(Migration(version, name, f.name, up, down_file.read_text("utf-8"),
                             hashlib.sha256(up.encode("utf-8")).hexdigest()))
    if len({m.version for m in out}) != len(out):
        raise RuntimeError("duplicate migration version")
    return out


async def _applied(conn: asyncpg.Connection) -> dict[str, str]:
    await conn.execute(META)
    rows = await conn.fetch("select version, checksum from ibvap_meta.schema_migrations order by version")
    return {r["version"]: r["checksum"].strip() for r in rows}


async def migrate_up(conn: asyncpg.Connection, to: str | None = None) -> list[str]:
    migrations = load_migrations()
    done = await _applied(conn)
    for version, checksum in done.items():
        m = next((x for x in migrations if x.version == version), None)
        if m is None:
            raise RuntimeError(f"database has migration {version} missing from the repository")
        if m.checksum != checksum:
            raise RuntimeError(f"migration {m.file} was edited after it was applied (checksum mismatch)")
    ran = []
    for m in migrations:
        if m.version in done:
            continue
        if to and m.version > to:
            break
        async with conn.transaction():
            await conn.execute(m.up)
            await conn.execute("insert into ibvap_meta.schema_migrations (version, name, checksum) values ($1, $2, $3)",
                               m.version, m.name, m.checksum)
        ran.append(m.version)
    return ran


async def migrate_down(conn: asyncpg.Connection, to: str = "0000") -> list[str]:
    done = await _applied(conn)
    ran = []
    for m in reversed(load_migrations()):
        if m.version not in done or m.version <= to:
            continue
        async with conn.transaction():
            await conn.execute(m.down)
            await conn.execute("delete from ibvap_meta.schema_migrations where version = $1", m.version)
        ran.append(m.version)
    return ran


async def current_version(conn: asyncpg.Connection) -> str | None:
    return await conn.fetchval("select max(version) from ibvap_meta.schema_migrations")


def latest_version() -> str:
    return load_migrations()[-1].version


async def seed_demo(conn: asyncpg.Connection) -> None:
    if await conn.fetchval("select 1 from ibvap.system_events where code = 'DEMO_SEED_LOADED' limit 1"):
        raise RuntimeError("demo seed already loaded")
    async with conn.transaction():
        await conn.execute(SEED_FILE.read_text("utf-8"))


async def _main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("action", choices=["up", "down", "status"])
    p.add_argument("--to")
    p.add_argument("--seed-demo", action="store_true", help="load db/seed/demo_seed.sql (development/demo only)")
    a = p.parse_args()
    conn = await asyncpg.connect(os.environ["DATABASE_MIGRATOR_URL"])
    try:
        if a.action == "up":
            print("applied:", await migrate_up(conn, a.to))
            if a.seed_demo:
                if os.environ.get("IBVAP_ENV") == "production":
                    raise SystemExit("refusing to load demo seed with IBVAP_ENV=production")
                await seed_demo(conn)
                print("demo seed loaded")
        elif a.action == "down":
            if os.environ.get("IBVAP_ENV") == "production":
                raise SystemExit("refusing to roll back in production: forward-fix only (db/README.md)")
            print("rolled back:", await migrate_down(conn, a.to or "0000"))
        else:
            print("database:", await current_version(conn), "repository:", latest_version())
    finally:
        await conn.close()


if __name__ == "__main__":
    asyncio.run(_main())
