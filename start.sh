#!/usr/bin/env bash
set -euo pipefail

echo "=========================================================="
echo "  IBVAP — Intelligent Border Video Analytics Platform     "
echo "=========================================================="

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    if [ ! -f .env ]; then
        echo "Missing .env. Copy .env.example to .env and set unique secret values first."
        exit 1
    fi

    echo "Docker daemon detected. Starting full production stack with Docker Compose..."
    docker compose up -d --build
    echo ""
    echo "Stack deployed successfully!"
    echo "  - Console UI:       http://localhost:8443 (or http://localhost)"
    echo "  - API Docs:         http://localhost:8000/docs"
    echo "  - Keycloak Auth:    http://localhost:8080 (admin credentials are in .env)"
    echo "  - MediaMTX:         http://localhost:8889 (WHEP) / 8888 (HLS)"
    echo "  - SeaweedFS S3:     http://localhost:8333"
    echo ""
    echo "Demo users have no preset passwords. Set unique passwords for them in Keycloak before sign-in."
else
    echo "Docker is not available or cannot run in this environment."
    echo "Starting frontend dev server..."
    if command -v pnpm >/dev/null 2>&1; then
        pnpm dev --port 8443
    elif command -v npm >/dev/null 2>&1; then
        npm run dev -- --port 8443
    else
        node ./node_modules/vite/bin/vite.js --port 8443
    fi
fi
