#!/usr/bin/env bash
set -euo pipefail

# FiscoTotal - Instalador Linux com Docker e Docker Compose

APP_DIR="${APP_DIR:-/opt/fiscototal-docker}"
COMPOSE_URL="${COMPOSE_URL:-https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/deploy/portainer-zimaos-stack.yml}"
APP_PORT="${PORT:-3303}"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Execute este script como root (ex.: sudo bash install-docker.sh)."
  exit 1
fi

echo "==> [1/4] Verificando Docker e Docker Compose..."
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
  systemctl enable --now docker
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose v2 não encontrado. Atualize o Docker Engine."
  exit 1
fi

echo "==> [2/4] Preparando diretório ${APP_DIR}..."
mkdir -p "${APP_DIR}"
curl -fsSL "${COMPOSE_URL}" -o "${APP_DIR}/docker-compose.yml"

if [[ ! -f "${APP_DIR}/.env" ]]; then
  PG_PASS="$(openssl rand -hex 16 2>/dev/null || date +%s%N | sha256sum | head -c 24)"
  SESSION_SECRET="$(openssl rand -hex 32 2>/dev/null || date +%s%N | sha256sum | head -c 48)"
  CERT_KEY="$(openssl rand -hex 32 2>/dev/null || date +%s%N | sha256sum | head -c 48)"
  cat > "${APP_DIR}/.env" <<EOF
PORT=${APP_PORT}
PGUSER=fiscototal
PGPASSWORD=${PG_PASS}
PGDATABASE=fiscototal
SESSION_SECRET=${SESSION_SECRET}
CERT_ENCRYPTION_KEY=${CERT_KEY}
SEFAZ_AUTO_SYNC_MINUTES=120
EOF
  chmod 600 "${APP_DIR}/.env"
fi

echo "==> [3/4] Baixando imagem ghcr.io/samuelnoia/fiscototal:latest..."
cd "${APP_DIR}"
docker compose pull

echo "==> [4/4] Subindo containers (FiscoTotal + PostgreSQL)..."
docker compose up -d

echo "============================================================"
echo "FiscoTotal rodando em Docker!"
echo "Acesse: http://$(hostname -I | awk '{print $1}'):${APP_PORT}"
echo "============================================================"
