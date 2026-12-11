param(
  [string]$InstallDir = "$env:USERPROFILE\FiscoTotal-Docker",
  [switch]$PurgeData
)

$ErrorActionPreference = "Stop"

if (Test-Path (Join-Path $InstallDir "docker-compose.yml")) {
  Push-Location $InstallDir
  try {
    if ($PurgeData) {
      Write-Host "==> Removendo containers, rede e volumes de dados..." -ForegroundColor Yellow
      docker compose down -v --remove-orphans
    } else {
      Write-Host "==> Removendo containers (volumes do banco preservados)..." -ForegroundColor Yellow
      docker compose down --remove-orphans
    }
  } finally {
    Pop-Location
  }
  if ($PurgeData) {
    Remove-Item -Path $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
  }
} else {
  Write-Host "Removendo containers fiscototal diretamente..." -ForegroundColor Yellow
  docker rm -f fiscototal-app fiscototal-postgres 2>$null
  if ($PurgeData) {
    docker volume rm fiscototal_pgdata fiscototal-docker_fiscototal_pgdata 2>$null
  }
}

Write-Host "FiscoTotal removido do Docker no Windows." -ForegroundColor Green
