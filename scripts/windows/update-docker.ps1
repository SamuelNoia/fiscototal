param(
  [string]$InstallDir = "$env:USERPROFILE\FiscoTotal-Docker"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path (Join-Path $InstallDir "docker-compose.yml"))) {
  Write-Error "Instalação não encontrada em $InstallDir. Informe -InstallDir com o caminho correto."
}

Push-Location $InstallDir
try {
  Write-Host "==> [1/4] Realizando backup preventivo do PostgreSQL..." -ForegroundColor Cyan
  $backupFile = Join-Path $env:TEMP ("fiscototal_backup_" + (Get-Date -Format "yyyy-MM-dd_HHmmss") + ".sql")
  docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' | Out-File -FilePath $backupFile -Encoding UTF8
  Write-Host "Backup salvo em: $backupFile" -ForegroundColor Gray

  Write-Host "==> [2/4] Baixando atualização da imagem..." -ForegroundColor Cyan
  docker compose pull app
  if ($LASTEXITCODE -ne 0) { throw "Falha ao baixar nova imagem." }

  Write-Host "==> [3/4] Recriando container..." -ForegroundColor Cyan
  docker compose up -d --remove-orphans
  if ($LASTEXITCODE -ne 0) { throw "Falha ao atualizar container." }

  Write-Host "==> [4/4] Limpando imagens antigas..." -ForegroundColor Cyan
  docker image prune -f | Out-Null
  docker compose ps
} finally {
  Pop-Location
}

Write-Host "FiscoTotal atualizado no Windows com sucesso!" -ForegroundColor Green
