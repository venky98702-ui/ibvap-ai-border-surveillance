// Phase 5A migration tests. Run: pnpm db:test
// Every scenario runs on PostgreSQL 16 (target) and 19 (forward compatibility).
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { ENGINES, DEMO, freshDb, as, user, edge, SYSTEM, rejectsWith, one, addEdgeCamera, EDGE_NODE, EDGE_CAMERA } from "./helpers.mjs";
import { loadMigrations, migrateUp, migrateDown, seedDemo } from "../scripts/migrate.mjs";
import { DEMO_CAMERAS, DEMO_ALERTS, DEMO_INCIDENTS, DEMO_EVIDENCE, DEMO_ZONES } from "../../src/services/demoData.ts";

for (const engine of ENGINES) {
  describe(engine.label, () => {
    // ------------------------------------------------------------------
    describe("migrations", () => {
      it("apply in order, record checksums, and are a no-op when re-run", async () => {
        const db = engine.create();
        const ran = await migrateUp(db);
        const files = await loadMigrations();
        assert.deepEqual(ran, files.map(m => m.version));
        const rows = (await db.query("select version, checksum from ibvap_meta.schema_migrations order by version")).rows;
        assert.deepEqual(rows.map(r => [r.version, r.checksum.trim()]), files.map(m => [m.version, m.checksum]));
        assert.deepEqual(await migrateUp(db), []);
      });

      it("refuse to run when an applied migration was edited", async () => {
        const db = engine.create();
        await migrateUp(db);
        const edited = (await loadMigrations()).map(m => (m.version === "0003" ? { ...m, checksum: "0".repeat(64) } : m));
        await assert.rejects(migrateUp(db, { migrations: edited }), /edited after it was applied/);
      });

      it("roll back fully and partially, then re-apply cleanly", async () => {
        const db = engine.create();
        await migrateUp(db);
        await seedDemo(db);
        const all = (await loadMigrations()).map(m => m.version);
        const above = all.filter(v => v > "0004");
        assert.deepEqual(await migrateDown(db, { to: "0004" }), [...above].reverse());
        assert.equal((await one(db, "select to_regclass('ibvap.alerts') as t")).t, null);
        assert.equal((await one(db, "select count(*)::int as n from ibvap.cameras")).n, 6, "data below the rollback point survives");
        assert.deepEqual(await migrateUp(db), above);
        await migrateDown(db);
        assert.equal((await one(db, "select to_regnamespace('ibvap') as s")).s, null);
        assert.equal((await migrateUp(db)).length, all.length);
      });

      it("every migration has a rollback file", async () => {
        for (const m of await loadMigrations()) assert.ok(m.down.trim().length > 0, m.file);
      });
    });

    // ------------------------------------------------------------------
    describe("demo seed", () => {
      let db;
      before(async () => { db = await freshDb(engine); });

      it("matches the frontend demo data", async () => {
        const cams = (await db.query("select code, status from ibvap.cameras order by code")).rows;
        assert.deepEqual(cams.map(c => c.code), DEMO_CAMERAS.map(c => c.camera_id));
        assert.deepEqual(cams.map(c => c.status), DEMO_CAMERAS.map(c => c.status), "status derived from health events");
        const alerts = (await db.query("select title, severity, status from ibvap.alerts order by occurred_at desc")).rows;
        assert.deepEqual(alerts.map(a => [a.title, a.severity, a.status]), DEMO_ALERTS.map(a => [a.title, a.severity, a.status]));
        const incidents = (await db.query("select code, status, risk_level from ibvap.incidents order by code desc")).rows;
        assert.deepEqual(incidents.map(i => [i.code, i.status, i.risk_level]), DEMO_INCIDENTS.map(i => [i.incident_code, i.status, i.risk_level]));
        assert.equal((await one(db, "select count(*)::int n from ibvap.evidence")).n, DEMO_EVIDENCE.length);
        assert.equal((await one(db, "select count(*)::int n from ibvap.zones")).n, DEMO_ZONES.length);
      });

      it("is labelled demo throughout and never live", async () => {
        const r = await one(db, `select
          (select count(*) from ibvap.cameras where mode <> 'DEMO')::int live_cams,
          (select count(*) from ibvap.alerts where source <> 'DEMO')::int a,
          (select count(*) from ibvap.incidents where source <> 'DEMO')::int i,
          (select count(*) from ibvap.tracks where source <> 'DEMO' or model_name <> 'demo-scenario')::int t,
          (select count(*) from ibvap.evidence where verification_status <> 'PENDING')::int verified`);
        assert.deepEqual(r, { live_cams: 0, a: 0, i: 0, t: 0, verified: 0 });
      });

      it("reached final states through the workflow (history exists)", async () => {
        const h = (await db.query(`select to_status from ibvap.incident_status_history h join ibvap.incidents i on i.id = h.incident_id
                                    where i.code = 'INC-2026-0001' order by h.id`)).rows.map(r => r.to_status);
        assert.deepEqual(h, ["NEW", "ACKNOWLEDGED", "INVESTIGATING", "RESOLVED"]);
      });

      it("refuses to load twice", async () => {
        await assert.rejects(seedDemo(db), /already loaded/);
      });

      it("excludes identity matching from AI reasons", async () => {
        const r = await one(db, "select count(*)::int n from ibvap.incidents where ai_reasons::text ilike '%identity%'");
        assert.equal(r.n, 0);
      });
    });

    // ------------------------------------------------------------------
    describe("roles and permissions", () => {
      let db;
      before(async () => { db = await freshDb(engine); });

      it("seeds exactly the four roles", async () => {
        const roles = (await db.query("select code from ibvap.roles order by rank")).rows.map(r => r.code);
        assert.deepEqual(roles, ["ADMIN", "COMMANDER", "OPERATOR", "ANALYST"]);
      });

      it("ADMIN holds every permission; ANALYST holds no operational write", async () => {
        const total = (await one(db, "select count(*)::int n from ibvap.permissions")).n;
        const admin = (await one(db, "select count(*)::int n from ibvap.role_permissions where role_code='ADMIN'")).n;
        assert.equal(admin, total);
        const writes = (await db.query(`select permission_code from ibvap.role_permissions where role_code='ANALYST'
          and permission_code !~ '\\.(read|all|download)$'`)).rows;
        assert.deepEqual(writes, []);
      });

      it("has_permission follows the actor's roles, not anything the client says", async () => {
        const check = (id, p) => as(db, user(id), tx => tx.query("select ibvap.has_permission($1) ok", [p])).then(r => r.rows[0].ok);
        assert.equal(await check(DEMO.operator, "alerts.ack"), true);
        assert.equal(await check(DEMO.operator, "incidents.resolve"), false);
        assert.equal(await check(DEMO.analyst, "alerts.ack"), false);
        assert.equal(await check(DEMO.commander, "zones.write"), true);
        assert.equal(await check(DEMO.commander, "users.manage"), false);
        // An edge node holds no user permissions at all.
        const e = await as(db, edge(DEMO.cam01), tx => tx.query("select ibvap.has_permission('alerts.read') ok"));
        assert.equal(e.rows[0].ok, false);
      });

      it("deactivating a user removes all permissions", async () => {
        await db.query("update ibvap.users set active = false where id = $1", [DEMO.operator]);
        const r = await as(db, user(DEMO.operator), tx => tx.query("select ibvap.has_permission('alerts.read') ok"));
        assert.equal(r.rows[0].ok, false);
        await db.query("update ibvap.users set active = true where id = $1", [DEMO.operator]);
      });

      it("resolve_login provisions unknown identities with no roles", async () => {
        const r = await as(db, { type: "SYSTEM" }, tx => tx.query(
          "select * from ibvap.resolve_login('https://kc.example.invalid/realms/ibvap', 'new-subject', 'new@ibvap.test', 'New Person')"), { commit: true });
        assert.deepEqual(r.rows[0].roles, []);
        assert.deepEqual(r.rows[0].permissions, []);
      });

      it("nobody can grant themselves a role, and operators cannot grant roles", async () => {
        await rejectsWith(as(db, user(DEMO.admin), tx => tx.query(
          "insert into ibvap.user_roles (user_id, role_code) values ($1, 'COMMANDER')", [DEMO.admin])), "IB403", "self-grant");
        await rejectsWith(as(db, user(DEMO.operator), tx => tx.query(
          "insert into ibvap.user_roles (user_id, role_code) values ($1, 'ADMIN')", [DEMO.analyst])), "IB403", "operator grant");
        await as(db, user(DEMO.admin), tx => tx.query(
          "insert into ibvap.user_roles (user_id, role_code) values ($1, 'OPERATOR')", [DEMO.analyst]));
      });
    });

    // ------------------------------------------------------------------
    describe("row-level security", () => {
      let db;
      before(async () => { db = await freshDb(engine); await addEdgeCamera(db); });

      it("scopes reads to the actor's sites", async () => {
        const op = await as(db, user(DEMO.operator), tx => tx.query("select code from ibvap.cameras order by code"));
        assert.deepEqual(op.rows.map(r => r.code), ["CAM-01", "CAM-02", "CAM-03", "CAM-04", "CAM-05", "CAM-50"], "operator: no F-00");
        const an = await as(db, user(DEMO.analyst), tx => tx.query("select count(*)::int n from ibvap.cameras"));
        assert.equal(an.rows[0].n, 7, "analyst has sites.all");
        const ed = await as(db, edge(EDGE_NODE), tx => tx.query("select code from ibvap.cameras"));
        assert.deepEqual(ed.rows.map(r => r.code), ["CAM-50"], "an edge node sees only its own cameras");
      });

      it("hides alerts from sites the operator is not assigned to", async () => {
        await as(db, SYSTEM, tx => tx.query(`insert into ibvap.alerts (idempotency_key, source, site_id, camera_id, rule, severity, title, occurred_at)
          values ('test:f00-alert', 'SYSTEM', $1, $2, 'CAMERA_FAULT', 'HIGH', 'Reserve camera fault', now())`, [DEMO.siteF00, DEMO.cam06]), { commit: true });
        const op = await as(db, user(DEMO.operator), tx => tx.query("select count(*)::int n from ibvap.alerts where idempotency_key = 'test:f00-alert'"));
        assert.equal(op.rows[0].n, 0);
        const cmd = await as(db, user(DEMO.admin), tx => tx.query("select count(*)::int n from ibvap.alerts where idempotency_key = 'test:f00-alert'"));
        assert.equal(cmd.rows[0].n, 1);
      });

      it("blocks writes without permission", async () => {
        await rejectsWith(as(db, user(DEMO.operator), tx => tx.query(
          `insert into ibvap.zones (camera_id, name, type, polygon, risk_weight) values ($1, 'OP ZONE', 'WARNING', '[{"x":0,"y":0},{"x":1,"y":0},{"x":1,"y":1}]', 3)`,
          [DEMO.cam01])), "42501", "operator cannot create zones");
        await as(db, user(DEMO.commander), tx => tx.query(
          `insert into ibvap.zones (camera_id, name, type, polygon, risk_weight) values ($1, 'CMD ZONE', 'WARNING', '[{"x":0,"y":0},{"x":1,"y":0},{"x":1,"y":1}]', 3)`,
          [DEMO.cam01]));
      });

      it("only edge/system actors write detection data, and an edge only for its own cameras", async () => {
        const insertHealth = (actor, cam) => as(db, actor, tx => tx.query(
          "insert into ibvap.camera_health_events (camera_id, status, occurred_at) values ($1, 'DEGRADED', now())", [cam]));
        await rejectsWith(insertHealth(user(DEMO.admin), EDGE_CAMERA), "42501", "even an admin cannot fabricate health events");
        await insertHealth(edge(EDGE_NODE), EDGE_CAMERA);
        await rejectsWith(insertHealth(edge(EDGE_NODE), DEMO.cam01), "42501", "edge cannot write for a camera it does not own");
        await rejectsWith(insertHealth(edge("00000000-0000-4000-8000-0000000eeeee"), EDGE_CAMERA), "42501", "unknown edge identity");
        await rejectsWith(as(db, user(DEMO.operator), tx => tx.query(
          `insert into ibvap.tracks (camera_id, edge_track_id, object_class, max_confidence, model_name, model_version, source, first_seen_at, last_seen_at)
           values ($1, 'P-999', 'person', 0.9, 'x', 'x', 'EDGE', now(), now())`, [DEMO.cam01])), "42501", "operators cannot fabricate detections");
      });

      it("the app role cannot touch history or audit directly", async () => {
        await rejectsWith(as(db, user(DEMO.admin), tx => tx.query("update ibvap.audit_log set action = 'x.y' where chain_seq = 1")), "42501");
        await rejectsWith(as(db, user(DEMO.admin), tx => tx.query("delete from ibvap.audit_log")), "42501");
        await rejectsWith(as(db, user(DEMO.admin), tx => tx.query(
          "insert into ibvap.alert_status_history (alert_id, to_status, to_severity, to_escalation, actor_type) values ($1, 'RESOLVED', 'LOW', 0, 'USER')",
          [DEMO.alertA1])), "42501");
      });
    });

    // ------------------------------------------------------------------
    describe("alert workflow", () => {
      let db;
      before(async () => { db = await freshDb(engine); });
      const transition = (actor, id, to, v, note) =>
        as(db, actor, tx => tx.query("select status, version from ibvap.transition_alert($1, $2, $3, $4)", [id, to, v, note]), { commit: true });

      it("records every transition with actor and note", async () => {
        await transition(user(DEMO.operator), DEMO.alertA1, "ACKNOWLEDGED", 1, "seen on CAM-01");
        await transition(user(DEMO.operator), DEMO.alertA1, "INVESTIGATING", 2, "patrol dispatched");
        const h = (await db.query("select from_status, to_status, actor_id, note from ibvap.alert_status_history where alert_id = $1 order by id", [DEMO.alertA1])).rows;
        assert.deepEqual(h.map(r => [r.from_status, r.to_status]), [[null, "ACTIVE"], ["ACTIVE", "ACKNOWLEDGED"], ["ACKNOWLEDGED", "INVESTIGATING"]]);
        assert.equal(h[1].actor_id, DEMO.operator);
        assert.equal(h[2].note, "patrol dispatched");
        const a = await one(db, "select acknowledged_by, acknowledged_at is not null as stamped from ibvap.alerts where id = $1", [DEMO.alertA1]);
        assert.deepEqual(a, { acknowledged_by: DEMO.operator, stamped: true });
      });

      it("rejects illegal moves; reopening needs alerts.escalate", async () => {
        await transition(user(DEMO.operator), DEMO.alertA1, "RESOLVED", 3);
        await rejectsWith(transition(user(DEMO.operator), DEMO.alertA1, "ACKNOWLEDGED", 4), "IB001", "RESOLVED -> ACKNOWLEDGED");
        await rejectsWith(transition(user(DEMO.analyst), DEMO.alertA1, "ACTIVE", 4), "IB403", "analyst cannot reopen");
        const r = await transition(user(DEMO.operator), DEMO.alertA1, "ACTIVE", 4, "new movement");
        assert.equal(r.rows[0].status, "ACTIVE");
        const a = await one(db, "select resolved_at, resolved_by from ibvap.alerts where id = $1", [DEMO.alertA1]);
        assert.deepEqual(a, { resolved_at: null, resolved_by: null }, "reopen clears the resolution stamp");
      });

      it("rejects stale versions (optimistic concurrency)", async () => {
        await rejectsWith(transition(user(DEMO.operator), DEMO.alertA2, "ACKNOWLEDGED", 99), "IB409");
      });

      it("enforces the permission of each transition", async () => {
        await rejectsWith(transition(user(DEMO.analyst), DEMO.alertA2, "ACKNOWLEDGED", 1), "IB403");
        // An edge node cannot even see operator-facing alerts, so the update finds nothing.
        await rejectsWith(transition(edge("00000000-0000-4000-8000-0000000ed9e1"), DEMO.alertA2, "ACKNOWLEDGED", 1), "P0002");
        assert.equal((await one(db, "select status from ibvap.alerts where id = $1", [DEMO.alertA2])).status, "ACTIVE");
      });

      it("keeps detection facts immutable", async () => {
        await rejectsWith(as(db, SYSTEM, tx => tx.query("update ibvap.alerts set occurred_at = now() - interval '1 day' where id = $1", [DEMO.alertA2])), "IB002");
      });

      it("records escalation of severity", async () => {
        await as(db, user(DEMO.operator), tx => tx.query("select ibvap.escalate_alert($1, 'CRITICAL', 1, 'vehicle accelerating')", [DEMO.alertA4]), { commit: true });
        const h = await one(db, "select from_severity, to_severity, to_escalation from ibvap.alert_status_history where alert_id = $1 order by id desc limit 1", [DEMO.alertA4]);
        assert.deepEqual(h, { from_severity: "HIGH", to_severity: "CRITICAL", to_escalation: 1 });
      });
    });

    // ------------------------------------------------------------------
    describe("incident workflow", () => {
      let db;
      before(async () => { db = await freshDb(engine); });

      it("generates the next code after the seeded ones", async () => {
        const codes = [];
        for (let i = 0; i < 3; i++) {
          const r = await as(db, user(DEMO.operator), tx => tx.query(
            "insert into ibvap.incidents (source, site_id, risk_level, risk_score, threat_type) values ('OPERATOR', $1, 'HIGH', 70, 'Manual report') returning code",
            [DEMO.siteA04]), { commit: true });
          codes.push(r.rows[0].code);
        }
        const y = new Date().getUTCFullYear();
        assert.deepEqual(codes, y === 2026 ? ["INC-2026-0004", "INC-2026-0005", "INC-2026-0006"] : [`INC-${y}-0001`, `INC-${y}-0002`, `INC-${y}-0003`]);
      });

      it("opens incidents only as NEW", async () => {
        await rejectsWith(as(db, user(DEMO.operator), tx => tx.query(
          "insert into ibvap.incidents (source, site_id, status, risk_level, risk_score, threat_type) values ('OPERATOR', $1, 'RESOLVED', 'LOW', 1, 'x')",
          [DEMO.siteA04])), "IB422");
      });

      it("requires a commander to resolve, with a resolution", async () => {
        const go = (actor, to, v, resolution) => as(db, actor, tx => tx.query(
          "select status from ibvap.transition_incident($1, $2, $3, null, $4)", [DEMO.incident2, to, v, resolution]), { commit: true });
        await rejectsWith(go(user(DEMO.operator), "RESOLVED", 3, "done"), "IB403", "operators cannot resolve incidents");
        await rejectsWith(go(user(DEMO.commander), "RESOLVED", 3, null), "23514", "resolution required");
        await go(user(DEMO.commander), "RESOLVED", 3, "Intruder detained by patrol 3.");
        await go(user(DEMO.commander), "INVESTIGATING", 4);
        const r = await one(db, "select status, resolution, resolved_at from ibvap.incidents where id = $1", [DEMO.incident2]);
        assert.deepEqual(r, { status: "INVESTIGATING", resolution: null, resolved_at: null }, "reopen clears the resolution");
      });

      it("stamps note authors from the actor and keeps notes append-only", async () => {
        await as(db, user(DEMO.operator), tx => tx.query(
          "insert into ibvap.incident_notes (incident_id, author_id, author_type, body) values ($1, $2, 'USER', 'forged author attempt')",
          [DEMO.incident3, DEMO.admin]), { commit: true });
        const n = await one(db, "select author_id from ibvap.incident_notes where body = 'forged author attempt'");
        assert.equal(n.author_id, DEMO.operator);
        await rejectsWith(as(db, user(DEMO.admin), tx => tx.query("update ibvap.incident_notes set body = 'edited'")), "42501");
        await rejectsWith(db.query("delete from ibvap.incident_notes"), "IB003", "even the owner cannot delete notes");
      });

      it("rejects linking an alert to an incident on another site", async () => {
        await rejectsWith(as(db, SYSTEM, tx => tx.query("insert into ibvap.incident_alerts (incident_id, alert_id) values ($1, $2)",
          [DEMO.incident3, DEMO.alertA4])), "IB422");
      });
    });

    // ------------------------------------------------------------------
    describe("idempotency", () => {
      let db;
      before(async () => { db = await freshDb(engine); await addEdgeCamera(db); });
      const raise = (tx, key, cam = EDGE_CAMERA) => tx.query(`insert into ibvap.alerts (idempotency_key, source, site_id, camera_id, rule, severity, title, occurred_at)
        values ($1, 'EDGE', $2, $3, 'RESTRICTED_ZONE', 'CRITICAL', 'Edge alert', now()) on conflict (idempotency_key) do nothing returning id`, [key, DEMO.siteA04, cam]);

      it("a replayed edge alert is accepted once", async () => {
        const e = edge(EDGE_NODE);
        const first = await as(db, e, tx => raise(tx, "node-1:4b1c0f6e-0000-4000-8000-000000000001"), { commit: true });
        const replay = await as(db, e, tx => raise(tx, "node-1:4b1c0f6e-0000-4000-8000-000000000001"), { commit: true });
        assert.equal(first.rows.length, 1);
        assert.equal(replay.rows.length, 0);
        assert.equal((await one(db, "select count(*)::int n from ibvap.alerts where idempotency_key like 'node-1:%'")).n, 1);
        await rejectsWith(as(db, e, tx => raise(tx, "node-1:4b1c0f6e-0000-4000-8000-000000000002", DEMO.cam01)), "42501",
          "an edge cannot raise alerts for a camera it does not own");
      });

      it("rejects duplicate keys, deliveries and edge receipts", async () => {
        await rejectsWith(db.query(`insert into ibvap.alerts (idempotency_key, source, site_id, rule, severity, title, occurred_at)
          values ('demo:alert:a1', 'SYSTEM', $1, 'CAMERA_FAULT', 'LOW', 'dup', now())`, [DEMO.siteA04]), "23505");
        await db.query(`insert into ibvap.alert_deliveries (alert_id, channel, recipient, idempotency_key) values ($1, 'CONSOLE', 'sector-a04', 'k-del-0001')`, [DEMO.alertA1]);
        await rejectsWith(db.query(`insert into ibvap.alert_deliveries (alert_id, channel, recipient, idempotency_key) values ($1, 'CONSOLE', 'sector-a04', 'k-del-0002')`, [DEMO.alertA1]), "23505");
        const receipt = "insert into ibvap.edge_event_receipts (edge_node_id, event_id, kind) values ('00000000-0000-4000-8000-0000000ed9e1', '4b1c0f6e-0000-4000-8000-0000000000aa', 'alert.raise')";
        await db.query(receipt);
        await rejectsWith(db.query(receipt), "23505");
      });
    });

    // ------------------------------------------------------------------
    describe("audit log", () => {
      let db;
      before(async () => { db = await freshDb(engine); });

      it("records operator actions with actor, before and after", async () => {
        await as(db, user(DEMO.operator), tx => tx.query("select ibvap.transition_alert($1, 'ACKNOWLEDGED', 1, 'ack')", [DEMO.alertA2]), { commit: true });
        const a = await one(db, `select actor_type, actor_id, before->>'status' b, after->>'status' a, request_id, host(ip) ip
                                   from ibvap.audit_log where action = 'alerts.update' and entity_id = $1 order by chain_seq desc limit 1`, [DEMO.alertA2]);
        assert.deepEqual(a, { actor_type: "USER", actor_id: DEMO.operator, b: "ACTIVE", a: "ACKNOWLEDGED", request_id: "test", ip: "10.0.0.7" });
      });

      it("accepts semantic entries through ibvap.audit()", async () => {
        await as(db, user(DEMO.analyst), tx => tx.query("select ibvap.audit('evidence.download_url_issued', 'evidence', $1, '{\"ttl\":60}')", [DEMO.evidence3]), { commit: true });
        assert.equal((await one(db, "select count(*)::int n from ibvap.audit_log where action = 'evidence.download_url_issued'")).n, 1);
      });

      it("is append-only even for the owner", async () => {
        await rejectsWith(db.query("update ibvap.audit_log set action = 'x.y'"), "IB003");
        await rejectsWith(db.query("delete from ibvap.audit_log"), "IB003");
        await rejectsWith(db.query("truncate ibvap.audit_log"), "IB003");
      });

      it("verifies the hash chain and detects tampering", async () => {
        const ok = await one(db, "select * from ibvap.verify_audit_chain()");
        assert.equal(ok.ok, true);
        assert.ok(Number(ok.rows_checked) > 60);
        // Simulate a superuser bypassing the append-only trigger.
        await db.exec("alter table ibvap.audit_log disable trigger audit_log_append_only");
        await db.exec("update ibvap.audit_log set after = jsonb_set(after, '{status}', '\"RESOLVED\"') where chain_seq = 10");
        await db.exec("alter table ibvap.audit_log enable trigger audit_log_append_only");
        const bad = await one(db, "select * from ibvap.verify_audit_chain()");
        assert.equal(bad.ok, false);
        assert.equal(Number(bad.first_bad_seq), 10);
      });
    });

    // ------------------------------------------------------------------
    describe("evidence, legal hold and retention", () => {
      let db;
      before(async () => { db = await freshDb(engine); });

      it("keeps integrity fields immutable", async () => {
        await rejectsWith(db.query("update ibvap.evidence set sha256 = repeat('f', 64) where id = $1", [DEMO.evidence3]), "IB002");
        await rejectsWith(db.query("update ibvap.evidence set storage_key = 'other' where id = $1", [DEMO.evidence3]), "IB002");
      });

      it("records custody with the actor from the context", async () => {
        await as(db, user(DEMO.commander), tx => tx.query("select ibvap.record_custody($1, 'DOWNLOAD_URL_ISSUED', '{\"ttl\":60}')", [DEMO.evidence3]), { commit: true });
        const c = await one(db, "select actor_id, host(ip) ip from ibvap.evidence_custody_events where action = 'DOWNLOAD_URL_ISSUED'");
        assert.deepEqual(c, { actor_id: DEMO.commander, ip: "10.0.0.7" });
        await rejectsWith(as(db, user(DEMO.operator), tx => tx.query("select ibvap.record_custody($1, 'DOWNLOAD_URL_ISSUED')", [DEMO.evidence3])), "IB403");
      });

      it("legal holds block deletion and retention, and releases are final", async () => {
        await rejectsWith(as(db, user(DEMO.operator), tx => tx.query(
          "insert into ibvap.legal_holds (incident_id, reason, authority_ref) values ($1, 'case', 'CASE-1')", [DEMO.incident3])), "IB403");
        await as(db, user(DEMO.commander), tx => tx.query(
          "insert into ibvap.legal_holds (incident_id, reason, authority_ref) values ($1, 'Prosecution pending', 'CASE-2026-114')", [DEMO.incident3]), { commit: true });
        const purge = (actor, id) => as(db, actor, tx => tx.query("select ibvap.purge_evidence($1, now() + interval '20 years')", [id]), { commit: true });
        await rejectsWith(purge(SYSTEM, DEMO.evidence3), "IB004", "held evidence cannot be purged");
        const due = id => as(db, SYSTEM, tx => tx.query("select evidence_id from ibvap.evidence_due_for_retention(now() + interval '20 years') where evidence_id = $1", [id]));
        assert.equal((await due(DEMO.evidence3)).rows.length, 0, "held evidence is never due");
        assert.equal((await due(DEMO.evidence1)).rows.length, 1, "unheld evidence becomes due");
        await as(db, user(DEMO.commander), tx => tx.query(
          "update ibvap.legal_holds set release_reason = 'Case closed' where incident_id = $1", [DEMO.incident3]), { commit: true });
        assert.equal((await due(DEMO.evidence3)).rows.length, 1);
        await rejectsWith(as(db, user(DEMO.commander), tx => tx.query(
          "update ibvap.legal_holds set release_reason = 'changed' where incident_id = $1", [DEMO.incident3])), "IB002");
        // Once released and due, the retention job may purge: the row and its custody trail remain.
        await rejectsWith(purge(user(DEMO.admin), DEMO.evidence3), "IB403", "only the retention job purges");
        await rejectsWith(as(db, SYSTEM, tx => tx.query("select ibvap.purge_evidence($1)", [DEMO.evidence3])), "IB422", "not due yet");
        await purge(SYSTEM, DEMO.evidence3);
        const e = await one(db, "select purged_at is not null as purged, sha256 from ibvap.evidence where id = $1", [DEMO.evidence3]);
        assert.equal(e.purged, true);
        assert.match(e.sha256, /^[0-9a-f]{64}$/, "hash survives the purge");
        const c = await one(db, "select count(*)::int n from ibvap.evidence_custody_events where evidence_id = $1 and action = 'RETENTION_DELETED'", [DEMO.evidence3]);
        assert.equal(c.n, 1);
        await rejectsWith(db.query("update ibvap.evidence set purged_at = null where id = $1", [DEMO.evidence3]), "IB002", "no un-purging");
      });

      it("only the retention job deletes evidence", async () => {
        // The API role has no DELETE grant at all...
        await rejectsWith(as(db, user(DEMO.admin), tx => tx.query("delete from ibvap.evidence where id = $1", [DEMO.evidence1])), "42501");
        // ...and even a privileged connection acting for a user is refused by the trigger.
        await rejectsWith(db.transaction(async tx => {
          await tx.query("select set_config('ibvap.actor_type', 'USER', true), set_config('ibvap.actor_id', $1, true)", [DEMO.admin]);
          await tx.query("delete from ibvap.evidence where id = $1", [DEMO.evidence1]);
        }), "IB403");
        assert.equal((await one(db, "select count(*)::int n from ibvap.evidence where id = $1", [DEMO.evidence1])).n, 1);
      });

      it("ships every retention value as PROVISIONAL and demands approval details", async () => {
        const r = await one(db, "select count(*)::int total, count(*) filter (where approval_status = 'PROVISIONAL')::int prov from ibvap.retention_policies");
        assert.equal(r.total, 10);
        assert.equal(r.prov, 10);
        await rejectsWith(db.query("update ibvap.retention_policies set approval_status = 'APPROVED' where data_class = 'ALERT'"), "23514");
        await rejectsWith(db.query("update ibvap.retention_policies set action = 'DELETE' where data_class = 'AUDIT'"), "23514", "audit never deleted");
        await db.query(`update ibvap.retention_policies set approval_status = 'APPROVED', approved_by = 'Authority X', approval_reference = 'ORDER-7', approved_at = now() where data_class = 'ALERT'`);
        await db.query("update ibvap.retention_policies set retain_days = 3650 where data_class = 'ALERT'");
        assert.equal((await one(db, "select approval_status from ibvap.retention_policies where data_class = 'ALERT'")).approval_status, "PROVISIONAL",
          "changing an approved value makes it provisional again");
        const op = await as(db, user(DEMO.operator), tx => tx.query("update ibvap.retention_policies set retain_days = 1 where data_class = 'CAMERA_HEALTH'"));
        assert.equal(op.affectedRows ?? op.rows.length, 0, "operators cannot change retention");
      });
    });

    // ------------------------------------------------------------------
    describe("cameras, zones and detection", () => {
      let db;
      before(async () => { db = await freshDb(engine); });
      const cam = (extra) => db.query(`insert into ibvap.cameras (code, site_id, name, type, mode, stream_kind, stream_secret_ref, edge_node_id)
        values ($1, $2, 'T', 'RGB', $3, $4, $5, $6)`, [extra.code, DEMO.siteA04, extra.mode, extra.kind, extra.secret ?? null, extra.edge ?? null]);

      it("never lets prerecorded media back a LIVE camera", async () => {
        await rejectsWith(cam({ code: "CAM-90", mode: "LIVE", kind: "FILE" }), "23514");
      });

      it("rejects stream credentials and unassigned live streams", async () => {
        await db.query(`insert into ibvap.edge_nodes (id, site_id, name, cert_fingerprint) values ('00000000-0000-4000-8000-0000000ed9e2', $1, 'edge-x', repeat('b', 64))`, [DEMO.siteA04]);
        await rejectsWith(cam({ code: "CAM-91", mode: "LIVE", kind: "RTSP", secret: "rtsp://admin:pw@10.0.0.5/stream", edge: "00000000-0000-4000-8000-0000000ed9e2" }), "23514");
        await rejectsWith(cam({ code: "CAM-92", mode: "LIVE", kind: "RTSP", secret: "cams/a04/cam92" }), "23514");
        await cam({ code: "CAM-93", mode: "LIVE", kind: "RTSP", secret: "cams/a04/cam93", edge: "00000000-0000-4000-8000-0000000ed9e2" });
      });

      it("derives camera status from health events and ignores late ones", async () => {
        await db.query("insert into ibvap.camera_health_events (camera_id, status, occurred_at) values ($1, 'OFFLINE', now())", [DEMO.cam01]);
        await db.query("insert into ibvap.camera_health_events (camera_id, status, occurred_at) values ($1, 'ONLINE', now() - interval '1 hour')", [DEMO.cam01]);
        assert.equal((await one(db, "select status from ibvap.cameras where id = $1", [DEMO.cam01])).status, "OFFLINE");
      });

      it("validates zone polygons and versions every edit", async () => {
        await rejectsWith(db.query(`insert into ibvap.zones (camera_id, name, type, polygon, risk_weight) values ($1, 'BAD', 'SAFE', '[{"x":0,"y":0},{"x":2,"y":0},{"x":1,"y":1}]', 1)`, [DEMO.cam01]), "23514");
        await rejectsWith(db.query(`insert into ibvap.zones (camera_id, name, type, polygon, risk_weight) values ($1, 'BAD2', 'SAFE', '[{"x":"a","y":0},{"x":1,"y":0},{"x":1,"y":1}]', 1)`, [DEMO.cam01]), "23514");
        await db.query("update ibvap.zones set loiter_seconds = 30 where id = $1", [DEMO.zoneRestricted]);
        const v = (await db.query("select version from ibvap.zone_versions where zone_id = $1 order by version", [DEMO.zoneRestricted])).rows.map(r => r.version);
        assert.deepEqual(v, [1, 2]);
        await rejectsWith(db.query("insert into ibvap.zone_events (track_id, zone_id, zone_version, kind, occurred_at) values ($1, $2, 99, 'ENTER', now())", [DEMO.trackP021, DEMO.zoneRestricted]), "23503");
      });

      it("creates monthly partitions and routes rows into them", async () => {
        const n = await one(db, "select ibvap.ensure_monthly_partitions('ibvap.track_observations', date '2027-01-01', 3) n");
        assert.equal(n.n, 3);
        await db.query(`insert into ibvap.track_observations (track_id, observed_at, bbox, confidence) values ($1, '2027-02-10T00:00:00Z', '{"x":0.1,"y":0.1,"w":0.1,"h":0.1}', 0.9)`, [DEMO.trackP021]);
        const p = await one(db, "select tableoid::regclass::text t from ibvap.track_observations where observed_at = '2027-02-10T00:00:00Z'");
        assert.equal(p.t, "ibvap.track_observations_y2027m02");
      });
    });

    // ------------------------------------------------------------------
    describe("scope guard: no biometric identification", () => {
      it("has no face, biometric or identity-matching columns or classes", async () => {
        const db = await freshDb(engine, { seed: false });
        const cols = (await db.query(`select table_name || '.' || column_name c from information_schema.columns
          where table_schema = 'ibvap' and column_name ~* '(face|biometric|embedding|recogni|identity_match|watchlist|person_name)'`)).rows;
        assert.deepEqual(cols, []);
        await rejectsWith(db.exec(`insert into ibvap.sites (code, name, sector) values ('S-1', 's', 's');
          insert into ibvap.cameras (code, site_id, name, type, mode, stream_kind) select 'CAM-77', id, 'c', 'RGB', 'DEMO', 'NONE' from ibvap.sites;
          insert into ibvap.tracks (camera_id, edge_track_id, object_class, max_confidence, model_name, model_version, source, first_seen_at, last_seen_at)
          select id, 'F-1', 'face', 0.9, 'm', 'v', 'EDGE', now(), now() from ibvap.cameras`), "23514");
      });
    });
  });
}
