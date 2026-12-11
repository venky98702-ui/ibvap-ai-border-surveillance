// Shared helpers for the PGlite migration tests.
import assert from "node:assert/strict";
import { PGlite as PGlite16 } from "@electric-sql/pglite";
import { PGlite as PGlite19 } from "pglite-pg19";
import { migrateUp, seedDemo } from "../scripts/migrate.mjs";

/** Target engine first (PostgreSQL 16, as approved), then a forward-compatibility check. */
export const ENGINES = [
  { label: "PostgreSQL 16", create: () => new PGlite16() },
  { label: "PostgreSQL 19 (forward compatibility)", create: () => new PGlite19() },
];

export const DEMO = {
  admin: "00000000-0000-4000-8000-000000000a01",
  commander: "00000000-0000-4000-8000-000000000c01",
  operator: "00000000-0000-4000-8000-000000000001",
  analyst: "00000000-0000-4000-8000-000000000e01",
  siteA04: "00000000-0000-4000-8000-00000000a004",
  siteF00: "00000000-0000-4000-8000-00000000f000",
  cam01: "00000000-0000-4000-8000-0000000ca001",
  cam06: "00000000-0000-4000-8000-0000000ca006",
  alertA1: "00000000-0000-4000-8000-0000000a1e01",
  alertA2: "00000000-0000-4000-8000-0000000a1e02",
  alertA4: "00000000-0000-4000-8000-0000000a1e04",
  incident3: "00000000-0000-4000-8000-0000000c1d03",
  incident2: "00000000-0000-4000-8000-0000000c1d02",
  evidence3: "00000000-0000-4000-8000-0000000e1d03",
  evidence1: "00000000-0000-4000-8000-0000000e1d01",
  zoneRestricted: "00000000-0000-4000-8000-0000000020e3",
  trackP021: "00000000-0000-4000-8000-00000000f021",
};

/** A fresh database with all migrations and the demo seed. */
export async function freshDb(engine, { seed = true } = {}) {
  const db = engine.create();
  await migrateUp(db);
  if (seed) await seedDemo(db);
  return db;
}

/**
 * Run `fn` as the API would: SET ROLE ibvap_app plus request context, inside a
 * transaction that is rolled back afterwards unless commit = true.
 */
export async function as(db, actor, fn, { commit = false, role = "ibvap_app" } = {}) {
  const ROLLBACK = Symbol("rollback");
  let result;
  try {
    await db.transaction(async tx => {
      await tx.exec(`set local role ${role}`);
      await tx.query(
        `select set_config('ibvap.actor_type', $1, true), set_config('ibvap.actor_id', $2, true),
                set_config('ibvap.request_id', 'test', true), set_config('ibvap.ip', '10.0.0.7', true)`,
        [actor.type, actor.id ?? ""]
      );
      result = await fn(tx);
      if (!commit) throw ROLLBACK;
    });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  }
  return result;
}

export const user = id => ({ type: "USER", id });
export const edge = id => ({ type: "EDGE", id });
export const SYSTEM = { type: "SYSTEM" };

/** Assert a promise rejects with the given SQLSTATE. */
export async function rejectsWith(promise, code, message) {
  await assert.rejects(promise, err => {
    assert.equal(err.code, code, `${message ?? ""} expected SQLSTATE ${code}, got ${err.code}: ${err.message}`);
    return true;
  });
}

export async function one(db, sql, params) {
  const r = await db.query(sql, params);
  return r.rows[0];
}

export const EDGE_NODE = "00000000-0000-4000-8000-0000000ed9e1";
export const EDGE_CAMERA = "00000000-0000-4000-8000-0000000ca050";

/** A LIVE RTSP camera assigned to a test edge node (as an administrator would register it). */
export async function addEdgeCamera(db) {
  await db.query(`insert into ibvap.edge_nodes (id, site_id, name, cert_fingerprint) values ($1, $2, 'edge-a04-test', repeat('a', 64))`,
    [EDGE_NODE, DEMO.siteA04]);
  await db.query(`insert into ibvap.cameras (id, code, site_id, edge_node_id, name, type, mode, stream_kind, stream_secret_ref)
    values ($1, 'CAM-50', $2, $3, 'TEST LIVE CAMERA', 'RGB', 'LIVE', 'RTSP', 'cams/a04/cam50')`, [EDGE_CAMERA, DEMO.siteA04, EDGE_NODE]);
}
