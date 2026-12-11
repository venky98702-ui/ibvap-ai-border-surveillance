"""API configuration from environment variables. Secrets are read here and never logged."""
from __future__ import annotations

import os
from dataclasses import dataclass, field


def _list(name: str, default: str = "") -> list[str]:
    return [x.strip() for x in os.environ.get(name, default).split(",") if x.strip()]


@dataclass(frozen=True)
class Settings:
    env: str = field(default_factory=lambda: os.environ.get("IBVAP_ENV", "development"))
    database_url: str = field(default_factory=lambda: os.environ.get("DATABASE_URL", ""))
    # OIDC (Keycloak). Issuer must match the token's iss exactly.
    oidc_issuer: str = field(default_factory=lambda: os.environ.get("OIDC_ISSUER", ""))
    oidc_audience: str = field(default_factory=lambda: os.environ.get("OIDC_AUDIENCE", "ibvap-api"))
    oidc_jwks_url: str = field(default_factory=lambda: os.environ.get("OIDC_JWKS_URL", ""))
    cors_origins: list[str] = field(default_factory=lambda: _list("CORS_ORIGINS"))
    # Edge gateway: terminates mTLS and forwards the client-certificate fingerprint.
    edge_gateway_token: str = field(default_factory=lambda: os.environ.get("EDGE_GATEWAY_TOKEN", ""))
    edge_fingerprint_header: str = field(default_factory=lambda: os.environ.get("EDGE_FINGERPRINT_HEADER", "x-client-cert-sha256"))
    # Object storage
    storage_backend: str = field(default_factory=lambda: os.environ.get("STORAGE_BACKEND", "fs"))
    storage_fs_root: str = field(default_factory=lambda: os.environ.get("STORAGE_FS_ROOT", "./.data/objects"))
    storage_signing_key: str = field(default_factory=lambda: os.environ.get("STORAGE_SIGNING_KEY", ""))
    evidence_bucket: str = field(default_factory=lambda: os.environ.get("EVIDENCE_BUCKET", "ibvap-evidence"))
    s3_endpoint: str = field(default_factory=lambda: os.environ.get("S3_ENDPOINT", ""))
    s3_region: str = field(default_factory=lambda: os.environ.get("S3_REGION", "us-east-1"))
    public_base_url: str = field(default_factory=lambda: os.environ.get("PUBLIC_BASE_URL", "http://127.0.0.1:8000"))
    # Video relay (MediaMTX) as seen by browsers.
    whep_base_url: str = field(default_factory=lambda: os.environ.get("MEDIAMTX_WHEP_BASE", ""))
    hls_base_url: str = field(default_factory=lambda: os.environ.get("MEDIAMTX_HLS_BASE", ""))
    rate_limit_per_minute: int = field(default_factory=lambda: int(os.environ.get("RATE_LIMIT_PER_MINUTE", "600")))
    log_level: str = field(default_factory=lambda: os.environ.get("LOG_LEVEL", "INFO"))

    def validate(self) -> None:
        missing = [n for n, v in [("DATABASE_URL", self.database_url), ("OIDC_ISSUER", self.oidc_issuer),
                                  ("STORAGE_SIGNING_KEY", self.storage_signing_key)] if not v]
        if missing:
            raise RuntimeError(f"missing required configuration: {', '.join(missing)}")
        if self.env == "production":
            if not self.oidc_issuer.startswith("https://"):
                raise RuntimeError("OIDC_ISSUER must be https in production")
            if "*" in self.cors_origins:
                raise RuntimeError("wildcard CORS is not allowed in production")
            if len(self.storage_signing_key) < 32:
                raise RuntimeError("STORAGE_SIGNING_KEY must be at least 32 characters")
            if not self.edge_gateway_token or len(self.edge_gateway_token) < 32:
                raise RuntimeError("EDGE_GATEWAY_TOKEN must be set (>= 32 characters) in production")

    @property
    def jwks_url(self) -> str:
        return self.oidc_jwks_url or f"{self.oidc_issuer.rstrip('/')}/protocol/openid-connect/certs"
