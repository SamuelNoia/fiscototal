param(
  [string]$InstallDir = "$env:USERPROFILE\FiscoTotal-Docker",
  [int]$Port = 3000
)

$ErrorActionPreference = "Stop"

function New-HexSecret([int]$Bytes = 24) {
  $buf = New-Object byte[] $Bytes
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($buf)
  return ([System.BitConverter]::ToString($buf) -replace '-', '').ToLower()
}

Write-Host "==> [1/4] Verificando Docker Desktop..." -ForegroundColor Cyan
docker info --format "{{.ServerVersion}}" | Out-Null
if ($LASTEXITCODE -ne 0) {
  Write-Error "Docker Desktop não está em execução. Inicie o Docker Desktop no Windows e execute novamente."
}

if (-not (Test-Path $InstallDir)) {
  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
}

$ComposePath = Join-Path $InstallDir "docker-compose.yml"
$StackUrl = "https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/deploy/portainer-zimaos-stack.yml"

Write-Host "==> [2/4] Baixando stack YAML oficial em $ComposePath..." -ForegroundColor Cyan
Invoke-WebRequest -Uri $StackUrl -OutFile $ComposePath -UseBasicParsing

$EnvPath = Join-Path $InstallDir ".env"
if (-not (Test-Path $EnvPath)) {
  $pgPass = New-HexSecret 16
  $sessSecret = New-HexSecret 32
  $certKey = New-HexSecret 32
  @"
PORT=$Port
PGUSER=fiscototal
PGPASSWORD=$pgPass
PGDATABASE=fiscototal
SESSION_SECRET=$sessSecret
CERT_ENCRYPTION_KEY=$certKey
SEFAZ_AUTO_SYNC_MINUTES=120
"@ | Set-Content -Path $EnvPath -Encoding UTF8
}

Write-Host "==> [3/4] Baixando imagem ghcr.io/samuelnoia/fiscototal:latest..." -ForegroundColor Cyan
Push-Location $InstallDir
try {
  docker compose pull
  if ($LASTEXITCODE -ne 0) { throw "Falha ao baixar imagens Docker." }

  Write-Host "==> [4/4] Iniciando containers..." -ForegroundColor Cyan
  docker compose up -d
  if ($LASTEXITCODE -ne 0) { throw "Falha ao subir containers." }
} finally {
  Pop-Location
}

Write-Host "============================================================" -ForegroundColor Green
Write-Host "FiscoTotal instalado no Windows com Docker!" -ForegroundColor Green
Write-Host "Acesse: http://localhost:$Port" -ForegroundColor Green
Write-Host "============================================================" -ForegroundColor Green
