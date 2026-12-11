#!/usr/bin/env bash
set -euo pipefail

# FiscoTotal - Remoção / Desinstalação Linux com Docker
# Use --purge-data para apagar também os volumes do banco PostgreSQL e a pasta de configuração.

APP_DIR="${APP_DIR:-/opt/fiscototal-docker}"
PURGE_DATA=false

for arg in "$@"; do
  if [[ "$arg" == "--purge-data" ]]; then
    PURGE_DATA=true
  fi
done

if [[ -f "${APP_DIR}/docker-compose.yml" ]]; then
  cd "${APP_DIR}"
  if [[ "${PURGE_DATA}" == "true" ]]; then
    echo "==> Removendo containers, rede e volumes de dados..."
    docker compose down -v --remove-orphans
    rm -rf "${APP_DIR}"
  else
    echo "==> Removendo containers (volumes do PostgreSQL preservados)..."
    docker compose down --remove-orphans
  fi
else
  echo "Removendo containers fiscototal diretamente (se existirem)..."
  docker rm -f fiscototal-app fiscototal-postgres 2>/dev/null || true
  if [[ "${PURGE_DATA}" == "true" ]]; then
    docker volume rm fiscototal_pgdata fiscototal-docker_fiscototal_pgdata 2>/dev/null || true
  fi
fi

echo "FiscoTotal removido do Docker."
