# IBVAP Production Deployment Guide

This guide details the deployment of the Intelligent Border Video Analytics Platform (IBVAP).

---

## 1. Quick Start (Single Command)

To run the complete platform with Docker Compose:

```bash
cp .env.example .env
# Fill every required self-hosted secret in .env with a unique random value.
./start.sh
```

Or directly via Docker Compose:

```bash
cp .env.example .env
# Fill every required self-hosted secret in .env with a unique random value.
docker compose up -d --build
```

Generate secret values with a secure random generator (for example, `openssl rand -hex 32`).
Use distinct values for each variable. Never commit `.env` or paste secret values into source files.

---

## 2. Platform Architecture & Service Ports

| Service | Container | Internal Port | Host Port | Purpose |
|---|---|---|---|---|
| **Gateway** | `ibvap-gateway` | 80, 8444 | **8443**, **8444** | Nginx reverse proxy, static SPA hosting, mTLS termination |
| **Console UI** | `ibvap-frontend` | 80 | — | React 19 + Vite 8 SPA |
| **API Backend** | `ibvap-api` | 8000 | 8000 | FastAPI REST & SSE backend |
| **Worker** | `ibvap-worker` | — | — | Outbox processor, retention enforcer, heartbeat monitor |
| **Edge Node** | `ibvap-edge` | — | — | Video stream capture, detector, ByteTrack, local SQLite outbox |
| **Keycloak** | `ibvap-keycloak` | 8080 | 8080 | Identity Provider (OIDC / OAuth2) |
| **PostgreSQL 16** | `ibvap-postgres` | 5432 | 5432 | Relational database (RLS, audit hash chain) |
| **SeaweedFS** | `ibvap-seaweedfs` | 8333, 9333 | 8333 | S3-compatible evidence object storage |
| **MediaMTX** | `ibvap-mediamtx` | 8554, 8888, 8889 | 8554, 8889 | RTSP to WHEP/WebRTC streaming server |

---

## 3. Accessing the Platform

- **Operator Console:** [http://localhost:8443](http://localhost:8443)
- **API Documentation (Swagger UI):** [http://localhost:8000/docs](http://localhost:8000/docs)
- **Keycloak Admin Console:** [http://localhost:8080](http://localhost:8080) (use the admin password set in `.env`)
- **SeaweedFS Master:** [http://localhost:9333](http://localhost:9333)

### Demo User Accounts

The realm import creates demo users without passwords. Sign in to the Keycloak Admin Console
using the admin password from `.env`, then set a unique password for each demo user before
using the console. Do not reuse the Keycloak admin password for a demo account.

---

## 4. Edge Node Deployment & Mutual TLS (mTLS)

Edge nodes connect to the platform through the mTLS gateway on port `8444`:

1. The gateway terminates mTLS and validates client certificates against `deploy/nginx/certs/edge-ca.crt`.
2. The gateway sets the header `X-Client-Cert-Sha256` containing the certificate's SHA-256 fingerprint.
3. The API checks the certificate fingerprint in `ibvap.edge_nodes` and scopes all operations strictly to the sending edge node and its assigned cameras.

To start an edge node manually:

```bash
export IBVAP_EDGE_API="https://edge-gw.example.com:8444"
export IBVAP_EDGE_NODE_ID="00000000-0000-4000-8000-0000000ed9e1"
export IBVAP_EDGE_CERT="/etc/ibvap/edge.crt"
export IBVAP_EDGE_KEY="/etc/ibvap/edge.key"
export IBVAP_EDGE_CA="/etc/ibvap/ca.crt"
export IBVAP_EDGE_DATA="/var/lib/ibvap-edge"
export IBVAP_CAMERA_SECRETS_FILE="/etc/ibvap/camera-secrets.json" # chmod 600

python -m ibvap.edge
```

---

## 5. Backup & Disaster Recovery

### Creating a Backup

Set `PGPASSWORD` to the database user's password through your secret manager or shell
environment before running the backup script. The script has no built-in password.

The backup script exports an atomic PostgreSQL dump, verifies the tamper-evident cryptographic hash chain of the audit log, and generates a SHA-256 checksum:

```bash
./deploy/scripts/backup.sh
```

### Restoring a Backup

Set `PGPASSWORD` to the database user's password through your secret manager or shell
environment before running the restore script.

```bash
./deploy/scripts/restore.sh /var/backups/ibvap/ibvap_db_YYYYMMDD_HHMMSS.sql.gz
```

---

## 6. Security & Hardening Checklist

- [x] **No biometric identification:** Compliant with ADR 0007 (no facial recognition, biometric matching, or watchlist classes).
- [x] **Keycloak OIDC authentication:** JWT tokens verified against JWKS endpoint.
- [x] **Database Row-Level Security (RLS):** All queries enforced through PostgreSQL RLS policies.
- [x] **Tamper-evident audit trail:** Cryptographic SHA-256 hash chain prevents record modification.
- [x] **Optimistic locking:** `If-Match` headers protect against concurrent overwrites on alerts and zones.
- [x] **Idempotency keys:** Duplicate prevention on alerts, incidents, and edge uploads.
