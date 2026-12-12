# Guia Completo de Instalação, Atualização e Remoção — FiscoTotal

Este documento reúne os scripts oficiais e o arquivo YAML pronto para implantar, atualizar e remover o **FiscoTotal** em qualquer ambiente.

---

## 1. Linux Puro (Sem Docker — Ubuntu/Debian/RHEL + systemd)

Instala Node.js 22, PostgreSQL, OpenSSL, configura banco/usuário, arquivo `.env` seguro e cria o serviço `fiscototal.service`.

### Instalar
```bash
curl -fsSL https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/linux/install-native.sh | sudo bash
```

### Atualizar
*(Realiza backup automático do PostgreSQL em `/tmp`, baixa a nova versão via Git e reinicia o serviço.)*
```bash
curl -fsSL https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/linux/update-native.sh | sudo bash
```

### Deletar / Desinstalar
- **Preservando os dados do PostgreSQL:**
```bash
curl -fsSL https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/linux/uninstall-native.sh | sudo bash
```
- **Removendo tudo (incluindo banco de dados e usuário PostgreSQL):**
```bash
curl -fsSL https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/linux/uninstall-native.sh | sudo bash -s -- --purge-db
```

---

## 2. Linux com Docker

Instala Docker (caso não esteja presente), baixa o stack oficial usando a imagem `ghcr.io/samuelnoia/fiscototal:latest`, gera `.env` com segredos aleatórios e sobe os containers.

### Instalar
```bash
curl -fsSL https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/linux/install-docker.sh | sudo bash
```

### Atualizar
*(Realiza backup do PostgreSQL em `/tmp`, baixa a imagem mais recente do GHCR e recria o container.)*
```bash
curl -fsSL https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/linux/update-docker.sh | sudo bash
```

### Deletar / Desinstalar
- **Parar e remover apenas os containers (mantendo os dados do banco):**
```bash
curl -fsSL https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/linux/uninstall-docker.sh | sudo bash
```
- **Remover tudo (containers + volume PostgreSQL `fiscototal_pgdata` + pasta `/opt/fiscototal-docker`):**
```bash
curl -fsSL https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/linux/uninstall-docker.sh | sudo bash -s -- --purge-data
```

---

## 3. ZimaOS / CasaOS / Portainer (Arquivo YAML Universal)

Arquivo oficial pronto para importação direta:
- [`deploy/portainer-zimaos-stack.yml`](../deploy/portainer-zimaos-stack.yml)
- URL direta (Raw): `https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/deploy/portainer-zimaos-stack.yml`

### Instalar (ZimaOS / CasaOS)
1. No painel do **ZimaOS / CasaOS**, abra **App Store → Import** (ou **Custom Install → Import Docker Compose**).
2. Cole o conteúdo de [`deploy/portainer-zimaos-stack.yml`](../deploy/portainer-zimaos-stack.yml) (ou faça upload do arquivo).
3. Ajuste as variáveis `PGPASSWORD`, `SESSION_SECRET` e `CERT_ENCRYPTION_KEY` se desejar e confirme que ambos os serviços (`app` e `postgres`) estão na rede `fiscototal_net` (não em `bridge`) antes de clicar em **Install / Submit**.
4. Acesse pela porta **`3303`**.

### Instalar (Portainer)
1. Acesse **Portainer → Stacks → + Add stack**.
2. Nomeie como `fiscototal`.
3. Escolha **Web editor** (colando o conteúdo de `deploy/portainer-zimaos-stack.yml`) ou **Repository** apontando para `https://github.com/SamuelNoia/fiscototal` e Compose path `deploy/portainer-zimaos-stack.yml`.
4. Clique em **Deploy the stack**.

### Atualizar (ZimaOS / Portainer)
- **No ZimaOS / CasaOS**: abra o menu do app **FiscoTotal → Check for Updates / Update** (puxa automaticamente a nova imagem `ghcr.io/samuelnoia/fiscototal:latest`).
- **No Portainer**: entre em **Stacks → fiscototal → Editor → Update the stack**, marcando **Re-pull image and redeploy**.

### Deletar / Remover (ZimaOS / Portainer)
- **No ZimaOS / CasaOS**: clique nos três pontinhos do app **FiscoTotal → Uninstall** (marque para remover dados apenas se quiser apagar o banco PostgreSQL).
- **No Portainer**: acesse **Stacks → fiscototal → Delete this stack**. Para apagar também os dados do banco, vá em **Volumes**, selecione `fiscototal_fiscototal_pgdata` (ou `fiscototal_pgdata`) e clique em **Remove**.

---

## 4. Windows com Docker (PowerShell)

Pré-requisito: **Docker Desktop** instalado e em execução no Windows.

### Instalar
```powershell
irm https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/windows/install-docker.ps1 | iex
```
*(Ou clonando o repositório e executando `.\scripts\windows\install-docker.ps1`.)*

### Atualizar
```powershell
irm https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/windows/update-docker.ps1 | iex
```
*(Ou `.\scripts\windows\update-docker.ps1` na pasta do projeto.)*

### Deletar / Desinstalar
- **Preservando o banco PostgreSQL:**
```powershell
irm https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/windows/uninstall-docker.ps1 | iex
```
- **Removendo tudo (containers + volumes de dados do banco):**
```powershell
.\scripts\windows\uninstall-docker.ps1 -PurgeData
```
