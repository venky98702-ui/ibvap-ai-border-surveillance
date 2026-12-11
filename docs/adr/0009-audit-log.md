# ADR 0009 — Append-only, hash-chained audit log

Status: **Accepted** (Phase 5A, 25 Nov 2026)

## Decision
- **Automatic row audit.** `ibvap.audit_log` receives a before/after record of every insert, update or delete on these tables:
  - identity: users, roles, site scopes;
  - infrastructure: sites, edge nodes, cameras, zones;
  - workflow: alerts, deliveries, incidents, incident links, notes;
  - evidence: evidence, legal holds, retention policies.

  The `audit_row_change()` trigger writes them, so no code path can skip it.
- **Semantic entries.** Actions that change no row, such as opening a video session or issuing a download URL, are recorded through `ibvap.audit(action, entity_type, entity_id, detail)`.
- **Attribution.** Actor type, actor id, request id and IP come from the request context (ADR 0004).
- **Append-only.**
  - Triggers reject UPDATE, DELETE and TRUNCATE for every role, including the owner (`IB003`).
  - The app role has SELECT only.
  - Rows are written only by `SECURITY DEFINER` code.
- **Tamper evidence: a hash chain.**
  - Each row stores `prev_hash` and `row_hash`.
  - `row_hash` = SHA-256 over the previous hash, chain position, timestamp, actor, action, entity, before/after, request id and IP.
  - `ibvap.verify_audit_chain()` recomputes the chain and reports the first broken position. The tests simulate a superuser edit and confirm it is detected.
- **Ordering.** `chain_seq` is assigned under a transaction-scoped advisory lock, so the chain stays gap-free and ordered even when identity values are allocated out of commit order.

## Trade-offs
- **Throughput.** The advisory lock serialises audit writes until each transaction commits. That is acceptable for operator-scale write rates (tens per second). If it ever becomes a bottleneck, chain per partition or per day and anchor the daily heads.
- **Limits of the chain.** It detects modification by anyone who did not also recompute every later hash. A superuser could rewrite the whole chain. Mitigation (Phase 5G): periodically export the chain head to an external, write-once location (object-lock bucket or a separate log system) so a rewrite becomes detectable.

## Consequences
- Every important operator action is reconstructable: who, what, before, after, when, from where.
- The audit log is never deleted by the application. `retention_policies.AUDIT` is forced to `ARCHIVE`.
