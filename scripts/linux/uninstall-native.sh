#!/usr/bin/env bash
set -euo pipefail

# FiscoTotal - Remoção / Desinstalação Linux Puro (Sem Docker)
# Use --purge-db para remover também o banco de dados PostgreSQL.

APP_DIR="${APP_DIR:-/opt/fiscototal}"
PURGE_DB=false

for arg in "$@"; do
  if [[ "$arg" == "--purge-db" ]]; then
    PURGE_DB=true
  fi
done

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Execute este script como root (ex.: sudo bash uninstall-native.sh [--purge-db])."
  exit 1
fi

echo "==> [1/3] Parando e removendo serviço systemd..."
systemctl disable --now fiscototal 2>/dev/null || true
rm -f /etc/systemd/system/fiscototal.service
systemctl daemon-reload

if [[ "${PURGE_DB}" == "true" ]]; then
  echo "==> [2/3] Removendo banco e usuário PostgreSQL (fiscototal)..."
  su - postgres -c "psql -c \"DROP DATABASE IF EXISTS fiscototal;\"" || true
  su - postgres -c "psql -c \"DROP USER IF EXISTS fiscototal;\"" || true
else
  echo "==> [2/3] Banco PostgreSQL preservado (passe --purge-db para apagar os dados)."
fi

echo "==> [3/3] Removendo diretório ${APP_DIR} e usuário de sistema..."
rm -rf "${APP_DIR}"
userdel fiscototal 2>/dev/null || true

echo "FiscoTotal removido do sistema."
