// Migration runner for IBVAP SQL migrations.
//
// Works with any client exposing PGlite's interface: exec(sql) and
// transaction(async tx => ...). Phase 5B adds a node-postgres / psql adapter for
// real PostgreSQL 16; the SQL files are the single source of truth either way.
//
// Rules (db/README.md):
//  * Files are db/migrations/NNNN_name.sql with a matching NNNN_name.down.sql.
//  * Each migration runs in its own transaction together with its bookkeeping row.
//  * An applied migration must never be edited: a checksum mismatch stops the run.

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
export const SEED_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "seed", "demo_seed.sql");

const META = `
create schema if not exists ibvap_meta;
create table if not exists ibvap_meta.schema_migrations (
  version    text primary key,
  name       text not null,
  checksum   char(64) not null,
  applied_at timestamptz not null default now()
);`;

const sha256 = text => createHash("sha256").update(text).digest("hex");

export async function loadMigrations(dir = MIGRATIONS_DIR) {
  const files = (await readdir(dir)).filter(f => /^\d{4}_[a-z0-9_]+\.sql$/.test(f) && !f.endsWith(".down.sql")).sort();
  const migrations = [];
  for (const file of files) {
    const [version, ...rest] = file.replace(/\.sql$/, "").split("_");
    const up = await readFile(join(dir, file), "utf8");
    const downFile = file.replace(/\.sql$/, ".down.sql");
    let down;
    try {
      down = await readFile(join(dir, downFile), "utf8");
    } catch {
      throw new Error(`migration ${file} has no rollback file ${downFile}`);
    }
    migrations.push({ version, name: rest.join("_"), file, up, down, checksum: sha256(up) });
  }
  const versions = migrations.map(m => m.version);
  if (new Set(versions).size !== versions.length) throw new Error("duplicate migration version");
  return migrations;
}

async function applied(db) {
  await db.exec(META);
  const res = await db.query("select version, checksum from ibvap_meta.schema_migrations order by version");
  return new Map(res.rows.map(r => [r.version, r.checksum.trim()]));
}

/** Apply pending migrations up to and including `to` (default: all). Returns versions applied. */
export async function migrateUp(db, { to, migrations } = {}) {
  migrations ??= await loadMigrations();
  const done = await applied(db);
  for (const [version, checksum] of done) {
    const m = migrations.find(x => x.version === version);
    if (!m) throw new Error(`database has migration ${version} that is missing from the repository`);
    if (m.checksum !== checksum) throw new Error(`migration ${m.file} was edited after it was applied (checksum mismatch)`);
  }
  const ran = [];
  for (const m of migrations) {
    if (done.has(m.version)) continue;
    if (to && m.version > to) break;
    await db.transaction(async tx => {
      await tx.exec(m.up);
      await tx.query("insert into ibvap_meta.schema_migrations (version, name, checksum) values ($1, $2, $3)", [m.version, m.name, m.checksum]);
    });
    ran.push(m.version);
  }
  return ran;
}

/** Roll back applied migrations newer than `to` (default: everything). Development/staging only. */
export async function migrateDown(db, { to = "0000", migrations } = {}) {
  migrations ??= await loadMigrations();
  const done = await applied(db);
  const ran = [];
  for (const m of [...migrations].reverse()) {
    if (!done.has(m.version) || m.version <= to) continue;
    await db.transaction(async tx => {
      await tx.exec(m.down);
      await tx.query("delete from ibvap_meta.schema_migrations where version = $1", [m.version]);
    });
    ran.push(m.version);
  }
  return ran;
}

/** Load the demo seed once. Refuses if it is already present. */
export async function seedDemo(db) {
  const already = await db.query(
    "select 1 from ibvap.system_events where code = 'DEMO_SEED_LOADED' limit 1"
  );
  if (already.rows.length) throw new Error("demo seed already loaded");
  const sql = await readFile(SEED_FILE, "utf8");
  await db.transaction(async tx => tx.exec(sql));
}
