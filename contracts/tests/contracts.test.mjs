// Contract tests. Run: pnpm contracts:test
// The OpenAPI document, the edge event schema, the database and the existing
// frontend transport must agree. Any drift fails here.
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { Validator } from "@seriousme/openapi-schema-validator";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { PGlite } from "@electric-sql/pglite";
import { migrateUp } from "../../db/scripts/migrate.mjs";

const root = new URL("../../", import.meta.url);
const read = p => readFile(new URL(p, root), "utf8");

/** Special x-permission values that are not database permissions. */
const PSEUDO_PERMISSIONS = new Set(["authenticated", "public", "edge.node", "internal-network", "signed-url"]);
/** Permissions enforced only as data scope, not as an endpoint gate. */
const SCOPE_ONLY = new Set(["sites.all"]);
const METHODS = ["get", "put", "post", "patch", "delete"];

let spec, db;
const operations = () =>
  Object.entries(spec.paths).flatMap(([path, item]) =>
    METHODS.filter(m => item[m]).map(m => ({ path, method: m, op: item[m] })));

/** Values listed in a column's CHECK (col in ('A', 'B')) constraint. */
async function checkValues(table, column) {
  const r = await db.query(
    `select pg_get_constraintdef(c.oid) def from pg_constraint c
     join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'ibvap' and t.relname = $1 and c.contype = 'c'`, [table]);
  for (const { def } of r.rows) {
    const m = def.match(new RegExp(`\\(?${column}\\)? = ANY \\(\\(?ARRAY\\[(.*?)\\]`, "s"));
    if (m) return [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]).sort();
  }
  throw new Error(`no CHECK list for ${table}.${column}`);
}
const sorted = a => [...a].sort();

before(async () => {
  spec = parseYaml(await read("contracts/openapi.yaml"));
  db = new PGlite();
  await migrateUp(db);
});

describe("OpenAPI document", () => {
  it("is a valid OpenAPI 3.1 document", async () => {
    const result = await new Validator().validate(spec);
    assert.equal(result.valid, true, JSON.stringify(result.errors, null, 2)?.slice(0, 3000));
  });

  it("has only resolvable internal $refs", () => {
    const bad = [];
    const resolve = ref => ref.slice(2).split("/").reduce((o, k) => o?.[k.replace(/~1/g, "/").replace(/~0/g, "~")], spec);
    (function walk(node, at) {
      if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${at}/${i}`));
      if (node && typeof node === "object") {
        if (typeof node.$ref === "string") {
          if (!node.$ref.startsWith("#/") || resolve(node.$ref) === undefined) bad.push(`${at}: ${node.$ref}`);
        }
        for (const [k, v] of Object.entries(node)) walk(v, `${at}/${k}`);
      }
    })(spec, "#");
    assert.deepEqual(bad, []);
  });

  it("has unique operationIds", () => {
    const ids = operations().map(o => o.op.operationId);
    assert.ok(ids.every(Boolean), "every operation has an operationId");
    assert.equal(new Set(ids).size, ids.length);
  });

  it("names a permission for every operation, and every permission exists in the database", async () => {
    const dbPerms = new Set((await db.query("select code from ibvap.permissions")).rows.map(r => r.code));
    const missing = operations().filter(o => !o.op["x-permission"]).map(o => `${o.method.toUpperCase()} ${o.path}`);
    assert.deepEqual(missing, [], "operations without x-permission");
    const unknown = operations().map(o => o.op["x-permission"]).filter(p => !dbPerms.has(p) && !PSEUDO_PERMISSIONS.has(p));
    assert.deepEqual([...new Set(unknown)], [], "x-permission codes not in ibvap.permissions");
    const used = new Set(operations().map(o => o.op["x-permission"]));
    // incidents.resolve is enforced inside transitionIncident (documented in x-permission-note).
    used.add("incidents.resolve");
    const unused = [...dbPerms].filter(p => !used.has(p) && !SCOPE_ONLY.has(p));
    assert.deepEqual(unused, [], "database permissions no endpoint uses");
  });

  it("uses the right authentication per surface", () => {
    for (const { path, method, op } of operations()) {
      const where = `${method.toUpperCase()} ${path}`;
      if (path.startsWith("/v1/edge/")) {
        assert.deepEqual(op.security, [{ edgeMtls: [] }], `${where} must use mTLS`);
      } else if (["public", "internal-network", "signed-url"].includes(op["x-permission"])) {
        assert.deepEqual(op.security, [], `${where} is unauthenticated`);
      } else {
        assert.equal(op.security, undefined, `${where} inherits Keycloak bearer auth`);
        assert.ok(op.responses["401"], `${where} documents 401`);
      }
    }
  });

  it("requires If-Match on every versioned update", () => {
    const needing = operations().filter(o => o.method === "patch" || /\/(acknowledge|investigate|resolve|reopen|escalate|transition|release)$/.test(o.path));
    const lacking = needing.filter(o => !(o.op.parameters ?? []).some(p => p.$ref === "#/components/parameters/IfMatch"))
      .map(o => `${o.method.toUpperCase()} ${o.path}`);
    assert.deepEqual(lacking, []);
  });

  it("keeps the broadcast contract identical to the frontend transport", async () => {
    const ts = await read("src/services/alertBroadcast.ts");
    const fields = name => {
      const body = ts.match(new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`))[1];
      return [...body.matchAll(/^\s*(\w+)(\?)?:/gm)].map(m => ({ name: m[1], optional: !!m[2] }));
    };
    for (const name of ["BroadcastRequest", "BroadcastReceipt"]) {
      const schema = spec.components.schemas[name];
      const tsFields = fields(name);
      assert.deepEqual(sorted(Object.keys(schema.properties)), sorted(tsFields.map(f => f.name)), `${name} properties`);
      assert.deepEqual(sorted(schema.required), sorted(tsFields.filter(f => !f.optional).map(f => f.name)), `${name} required`);
    }
    const op = spec.paths["/v1/alerts/{alertId}/broadcasts"].post;
    assert.ok(op.responses["201"] && op.responses["409"], "201 delivered and 409 replay, as the client expects");
  });

  it("matches database enums exactly", async () => {
    const S = spec.components.schemas;
    const pairs = [
      ["AlertStatus", "alerts", "status"],
      ["IncidentStatus", "incidents", "status"],
      ["RiskLevel", "incidents", "risk_level"],
      ["Source", "alerts", "source"],
      ["AlertRule", "alerts", "rule"],
      ["CameraMode", "cameras", "mode"],
      ["CameraStatus", "cameras", "status"],
      ["CameraType", "cameras", "type"],
      ["ObjectClass", "tracks", "object_class"],
      ["TrackStatus", "tracks", "status"],
      ["ZoneType", "zones", "type"],
      ["EvidenceReviewStatus", "evidence", "review_status"],
      ["VerificationStatus", "evidence", "verification_status"],
      ["RetentionDataClass", "retention_policies", "data_class"],
      ["RoleCode", "roles", "code"],
    ];
    for (const [schema, table, column] of pairs) {
      assert.deepEqual(sorted(S[schema].enum), await checkValues(table, column), `${schema} vs ${table}.${column}`);
    }
    const severities = (await db.query("select code from ibvap.severities")).rows.map(r => r.code);
    assert.deepEqual(sorted(S.Severity.enum), sorted(severities));
    assert.deepEqual(sorted(S.CustodyEvent.properties.action.enum), await checkValues("evidence_custody_events", "action"));
  });

  it("exposes no biometric or identity fields", () => {
    const text = JSON.stringify(spec.components.schemas);
    assert.doesNotMatch(text, /"(face\w*|biometric\w*|embedding\w*|identity\w*|watchlist\w*)"\s*:/i);
  });
});

describe("edge event schema", () => {
  let validate, schema;
  before(async () => {
    schema = JSON.parse(await read("contracts/edge-events.schema.json"));
    const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, strictTypes: false });
    addFormats(ajv);
    validate = ajv.compile(schema);
  });

  it("accepts its documented examples", () => {
    for (const ex of schema.examples) assert.ok(validate(ex), JSON.stringify(validate.errors));
  });

  const base = () => structuredClone(schema.examples[0]);

  it("rejects extra fields (no smuggled face crops or identities)", () => {
    const b = base();
    b.events[1].track.faceCrop = "base64...";
    assert.equal(validate(b), false);
    const c = base();
    c.events[3].identity = "Somebody";
    assert.equal(validate(c), false);
  });

  it("rejects a 'face' object class and out-of-frame boxes", () => {
    const b = base();
    b.events[1].track.objectClass = "face";
    assert.equal(validate(b), false);
    const c = base();
    c.events[1].observation.bbox.x = 1.4;
    assert.equal(validate(c), false);
  });

  it("requires dwell time for LOITER and an event id on every event", () => {
    const b = base();
    b.events[2].zoneEventKind = "LOITER";
    delete b.events[2].dwellSeconds;
    assert.equal(validate(b), false);
    const c = base();
    delete c.events[0].eventId;
    assert.equal(validate(c), false);
  });

  it("matches database enums (edge cannot raise MANUAL alerts)", async () => {
    const d = schema.$defs;
    assert.deepEqual(sorted(d.trackUpsert.properties.track.properties.objectClass.enum), await checkValues("tracks", "object_class"));
    assert.deepEqual(sorted(d.zoneEvent.properties.zoneEventKind.enum), await checkValues("zone_events", "kind"));
    assert.deepEqual(sorted(d.cameraHealth.properties.status.enum), await checkValues("camera_health_events", "status"));
    const rules = await checkValues("alerts", "rule");
    assert.deepEqual(sorted(d.alertRaise.properties.rule.enum), rules.filter(r => r !== "MANUAL"));
    const kinds = schema.$defs.event.oneOf.map(r => d[r.$ref.split("/").pop()].properties.kind.const);
    assert.deepEqual(sorted(kinds), await checkValues("edge_event_receipts", "kind"));
  });
});
