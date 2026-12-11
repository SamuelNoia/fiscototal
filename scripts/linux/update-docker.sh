#!/usr/bin/env bash
set -euo pipefail

# FiscoTotal - Atualização Linux com Docker

APP_DIR="${APP_DIR:-/opt/fiscototal-docker}"

if [[ ! -f "${APP_DIR}/docker-compose.yml" ]]; then
  echo "Arquivo ${APP_DIR}/docker-compose.yml não encontrado."
  exit 1
fi

cd "${APP_DIR}"

echo "==> [1/4] Fazendo backup preventivo do PostgreSQL..."
BACKUP_FILE="/tmp/fiscototal_docker_backup_$(date +%F_%H%M%S).sql"
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > "${BACKUP_FILE}" || true
echo "Backup salvo em: ${BACKUP_FILE}"

echo "==> [2/4] Baixando nova imagem do GHCR..."
docker compose pull app

echo "==> [3/4] Recriando container da aplicação..."
docker compose up -d --remove-orphans

echo "==> [4/4] Removendo imagens antigas não utilizadas..."
docker image prune -f

docker compose ps
echo "FiscoTotal atualizado com sucesso!"
