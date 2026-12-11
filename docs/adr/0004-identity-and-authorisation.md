# ADR 0004 — Keycloak authenticates; the database authorises

Status: **Accepted** (Phase 5A, 25 Nov 2026)

## Decision
### Operators
1. **Keycloak** (realm `ibvap`) authenticates operators. It handles password policy, MFA and session management. The API accepts only access tokens for its audience, verified against Keycloak's JWKS.
2. **Roles and permissions live in PostgreSQL**:
   - tables: `roles`, `permissions`, `role_permissions`, `user_roles`, `user_site_scopes`;
   - the four roles are ADMIN, COMMANDER, OPERATOR and ANALYST;
   - the generated matrix is in [roles-and-permissions.md](../architecture/roles-and-permissions.md).

   Keycloak realm roles are **not** used for authorisation, so assignments stay audited in `audit_log`.
3. **Login resolution:** `ibvap.resolve_login(issuer, subject, email, name)` links a verified identity to a `users` row and returns its roles, permissions and sites.
   - Unknown identities are created **with no roles**.
   - Inactive users hold no permissions.
4. **A client never supplies its role.** The frontend's current hard-coded `role: "OPERATOR"` (`src/hooks/useAuth.tsx`) is replaced in Phase 5G by `GET /v1/me`.

### Request context
For every request the API opens a transaction, `SET LOCAL ROLE ibvap_app`, and sets these transaction-local settings:

| Setting | Value |
|---|---|
| `ibvap.actor_type` | `USER` / `EDGE` / `SYSTEM` |
| `ibvap.actor_id` | The user's id, or the edge node's id |
| `ibvap.request_id` | Correlation id from the HTTP request |
| `ibvap.ip` | Client address |
| `ibvap.user_agent` | Client user agent |

### Three layers of enforcement
| Layer | What it enforces |
|---|---|
| API | Checks the operation's `x-permission` before touching the database |
| RLS policies on `ibvap_app` | Site scoping for reads; permission for writes; edge scope (an edge node may only write for cameras with `edge_node_id` = itself) |
| Triggers | Per-transition permissions, immutable fields, note authorship, no self-grant of roles |

### Privileges
- History and audit rows are written only by `SECURITY DEFINER` triggers and functions owned by the migration owner.
- The app role cannot insert, update or delete them directly, and has no `DELETE` on business tables.

### Edge nodes
Edge nodes authenticate with **mutual TLS**. The certificate's SHA-256 fingerprint must match a non-revoked `edge_nodes` row, and the API then sets `actor_type = EDGE` and `actor_id = edge_nodes.id`.

## Threat model note
RLS is **defence in depth against API bugs**: a missing `WHERE`, or the wrong site. It does not defend against a fully compromised API, because the API sets the request context. Isolating API credentials, using short-lived database credentials and the audit log mitigate that.

## Consequences
- Every authorisation rule is testable in SQL. `db/tests` covers role scoping, cross-site isolation, the edge camera scope, self-grant prevention and direct-write prevention.
- Changing a role's permissions is a migration: reviewed, versioned and audited.
