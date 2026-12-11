-- Rollback 0006_evidence_audit_retention. Development/staging only.
-- WARNING: drops the audit log. Never run against an environment holding real data;
-- production follows the forward-fix policy in db/README.md.
do $$
declare
  t text;
begin
  foreach t in array array[
    'sites', 'users', 'user_roles', 'user_site_scopes', 'edge_nodes', 'cameras', 'zones',
    'alerts', 'alert_deliveries', 'incidents', 'incident_alerts', 'incident_notes'] loop
    execute format('drop trigger if exists %I on ibvap.%I', t || '_audit', t);
  end loop;
end
$$;
drop table if exists ibvap.notification_subscriptions;
drop table if exists ibvap.outbox;
drop table if exists ibvap.api_idempotency_keys;
drop table if exists ibvap.edge_event_receipts;
drop function if exists ibvap.audit(text, text, text, jsonb);
drop function if exists ibvap.verify_audit_chain();
drop function if exists ibvap.audit_row_hash(ibvap.audit_log);  -- takes the table's row type
drop table if exists ibvap.audit_log;           -- drops its triggers
drop function if exists ibvap.audit_log_chain();
drop function if exists ibvap.purge_evidence(uuid, timestamptz);
drop function if exists ibvap.evidence_due_for_retention(timestamptz);
drop table if exists ibvap.retention_policies;
drop function if exists ibvap.retention_policies_guard();
drop table if exists ibvap.legal_holds;
drop function if exists ibvap.legal_holds_guard();
drop function if exists ibvap.is_under_legal_hold(uuid);
drop function if exists ibvap.record_custody(uuid, text, jsonb);
drop table if exists ibvap.evidence_custody_events;
drop table if exists ibvap.evidence;
drop function if exists ibvap.evidence_before_delete();
drop function if exists ibvap.evidence_before_update();
drop function if exists ibvap.evidence_before_insert();
-- Last: tables above still had triggers using it.
drop function if exists ibvap.audit_row_change();
