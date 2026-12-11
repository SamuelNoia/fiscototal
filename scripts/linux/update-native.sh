#!/usr/bin/env bash
set -euo pipefail

# FiscoTotal - Atualização Linux Puro (Sem Docker)

APP_DIR="${APP_DIR:-/opt/fiscototal}"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Execute este script como root (ex.: sudo bash update-native.sh)."
  exit 1
fi

if [[ ! -d "${APP_DIR}/.git" ]]; then
  echo "Diretório ${APP_DIR} não encontrado."
  exit 1
fi

echo "==> [1/4] Realizando backup preventivo do banco PostgreSQL..."
set -a
source "${APP_DIR}/.env"
set +a
BACKUP_FILE="/tmp/fiscototal_backup_$(date +%F_%H%M%S).sql"
PGPASSWORD="${PGPASSWORD}" pg_dump -h "${PGHOST:-127.0.0.1}" -U "${PGUSER:-fiscototal}" "${PGDATABASE:-fiscototal}" > "${BACKUP_FILE}" || true
echo "Backup salvo em: ${BACKUP_FILE}"

echo "==> [2/4] Atualizando código-fonte via Git..."
git -C "${APP_DIR}" fetch origin
git -C "${APP_DIR}" pull --ff-only origin main

echo "==> [3/4] Atualizando dependência 'pg'..."
cd "${APP_DIR}"
npm install --omit=dev --no-audit --no-fund
chown -R fiscototal:fiscototal "${APP_DIR}"

echo "==> [4/4] Reiniciando serviço fiscototal..."
systemctl restart fiscototal
systemctl status fiscototal --no-pager -n 10

echo "FiscoTotal atualizado com sucesso!"
