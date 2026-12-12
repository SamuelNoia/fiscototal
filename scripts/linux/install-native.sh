#!/usr/bin/env bash
set -euo pipefail

# FiscoTotal - Instalador Linux Puro (Sem Docker)
# Suporta Debian/Ubuntu (apt) e RHEL/Rocky/Alma/Fedora (dnf/yum)

APP_DIR="${APP_DIR:-/opt/fiscototal}"
REPO_URL="${REPO_URL:-https://github.com/SamuelNoia/fiscototal.git}"
APP_PORT="${PORT:-3303}"
PG_USER="${PGUSER:-fiscototal}"
PG_DB="${PGDATABASE:-fiscototal}"
PG_PASS="${PGPASSWORD:-$(openssl rand -hex 16 2>/dev/null || date +%s%N | sha256sum | head -c 24)}"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Execute este script como root (ex.: sudo bash install-native.sh)."
  exit 1
fi

echo "==> [1/6] Instalando dependências do sistema (git, curl, openssl, postgresql, nodejs 22)..."
if command -v apt-get >/dev/null 2>&1; then
  apt-get update -y
  apt-get install -y curl git ca-certificates gnupg openssl postgresql postgresql-contrib
  if ! command -v node >/dev/null 2>&1 || [[ "$(node -v | sed 's/v//' | cut -d. -f1)" -lt 20 ]]; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    apt-get install -y nodejs
  fi
elif command -v dnf >/dev/null 2>&1; then
  dnf install -y curl git ca-certificates openssl postgresql-server postgresql-contrib
  postgresql-setup --initdb || true
  if ! command -v node >/dev/null 2>&1 || [[ "$(node -v | sed 's/v//' | cut -d. -f1)" -lt 20 ]]; then
    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
    dnf install -y nodejs
  fi
else
  echo "Gerenciador de pacotes não suportado automaticamente. Instale Node.js >=20, PostgreSQL 14+, Git e OpenSSL."
  exit 1
fi

systemctl enable --now postgresql

echo "==> [2/6] Configurando usuário e banco PostgreSQL (${PG_DB})..."
su - postgres -c "psql -tc \"SELECT 1 FROM pg_roles WHERE rolname='${PG_USER}'\" | grep -q 1 || psql -c \"CREATE USER ${PG_USER} WITH PASSWORD '${PG_PASS}';\""
su - postgres -c "psql -tc \"SELECT 1 FROM pg_database WHERE datname='${PG_DB}'\" | grep -q 1 || psql -c \"CREATE DATABASE ${PG_DB} OWNER ${PG_USER};\""

echo "==> [3/6] Baixando FiscoTotal em ${APP_DIR}..."
if [[ -d "${APP_DIR}/.git" ]]; then
  git -C "${APP_DIR}" pull --ff-only
else
  rm -rf "${APP_DIR}"
  git clone "${REPO_URL}" "${APP_DIR}"
fi

echo "==> [4/6] Instalando dependência oficial 'pg'..."
cd "${APP_DIR}"
npm install --omit=dev --no-audit --no-fund

if [[ ! -f "${APP_DIR}/.env" ]]; then
  SESSION_SECRET="$(openssl rand -hex 32)"
  CERT_KEY="$(openssl rand -hex 32)"
  cat > "${APP_DIR}/.env" <<EOF
PORT=${APP_PORT}
NODE_ENV=production
DATABASE_URL=postgres://${PG_USER}:${PG_PASS}@127.0.0.1:5432/${PG_DB}
PGHOST=127.0.0.1
PGPORT=5432
PGUSER=${PG_USER}
PGPASSWORD=${PG_PASS}
PGDATABASE=${PG_DB}
SESSION_SECRET=${SESSION_SECRET}
CERT_ENCRYPTION_KEY=${CERT_KEY}
SEFAZ_AUTO_SYNC_MINUTES=120
EOF
  chmod 600 "${APP_DIR}/.env"
fi

echo "==> [5/6] Criando usuário de serviço e systemd (fiscototal.service)..."
id -u fiscototal >/dev/null 2>&1 || useradd --system --home "${APP_DIR}" --shell /usr/sbin/nologin fiscototal
chown -R fiscototal:fiscototal "${APP_DIR}"

cat > /etc/systemd/system/fiscototal.service <<EOF
[Unit]
Description=FiscoTotal - Auditoria e Captura NF-e
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
User=fiscototal
Group=fiscototal
WorkingDirectory=${APP_DIR}
EnvironmentFile=${APP_DIR}/.env
ExecStart=/usr/bin/node --openssl-legacy-provider ${APP_DIR}/src/server.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

echo "==> [6/6] Iniciando serviço FiscoTotal..."
systemctl daemon-reload
systemctl enable --now fiscototal

echo "============================================================"
echo "FiscoTotal instalado no Linux (sem Docker) com sucesso!"
echo "Acesse: http://$(hostname -I | awk '{print $1}'):${APP_PORT}"
echo "Credenciais iniciais: admin@fiscototal.com.br / Admin@123"
echo "                      contador@fiscototal.com.br / Contador@123"
echo "============================================================"
